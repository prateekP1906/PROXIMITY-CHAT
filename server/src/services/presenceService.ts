import { randomUUID } from 'node:crypto';
import { CONFIG } from '../config';
import { coordsToCell, isCellInNeighborhood, isValidCoords } from '../geo/h3Service';
import { IProximityStore } from '../store/types';
import {
  ChatMessage,
  ChatSendResult,
  DmMessage,
  DmSendResult,
  DmSession,
  LocationUpdatePayload,
  LocationUpdateResult,
  ModerationMuteResult,
  ModerationReportResult,
  RoomShiftResult,
  UserJoinResult,
  UserSession,
  WaveIgnoreResult,
  WaveSendResult,
} from '../types';
import { censorText } from './moderationService';

export interface LocationServiceOutcome {
  result: LocationUpdateResult;
  user?: UserSession;
  previousActiveCell?: string | null;
  changedActiveCells: string[];
  physicalCellChanged: boolean;
}

export interface RoomShiftServiceOutcome {
  result: RoomShiftResult;
  previousActiveCell?: string | null;
  changedActiveCells: string[];
  username?: string;
}

export interface EndedDmNotice {
  dmId: string;
  participantIds: [string, string];
  peerSessionId: string;
  byUsername: string;
  reason: 'left' | 'disconnected';
}

export interface TypingClearNotice {
  cellId: string;
  sessionId: string;
  username: string;
}

export interface DisconnectOutcome {
  removedUser: UserSession | null;
  changedActiveCells: string[];
  endedDm: EndedDmNotice | null;
  typingClear: TypingClearNotice | null;
}

export interface SweepOutcome {
  expiredUsers: UserSession[];
  prunedMessages: number;
  changedActiveCells: string[];
  endedDms: EndedDmNotice[];
  typingClears: TypingClearNotice[];
}

export interface WaveServiceOutcome {
  result: WaveSendResult;
  notifyIncoming?: {
    targetSocketId: string;
    fromSessionId: string;
    fromUsername: string;
  };
  matched?: {
    dmSession: DmSession;
    sender: UserSession;
    target: UserSession;
  };
}

function sanitizeUsername(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, CONFIG.MAX_USERNAME_LENGTH);
  return cleaned.length > 0 ? cleaned : null;
}

function msToMinutes(ms: number): number {
  return Math.max(1, Math.ceil(ms / 60_000));
}

export class PresenceService {
  constructor(private readonly store: IProximityStore) {}

  async join(socketId: string, rawUsername: string, now = Date.now()): Promise<UserJoinResult> {
    const username = sanitizeUsername(rawUsername);
    if (!username) {
      return { ok: false, error: 'Username is required' };
    }

    const existing = await this.store.getUser(socketId);
    const session: UserSession = existing
      ? { ...existing, username, lastSeenAt: now }
      : {
          socketId,
          username,
          physicalCell: null,
          activeCell: null,
          isEdgeLocked: false,
          pendingPhysicalCell: null,
          pendingCellCount: 0,
          lastSeenAt: now,
        };

    await this.store.upsertUser(session);
    return { ok: true, socketId, username };
  }

  async heartbeat(socketId: string, now = Date.now()): Promise<boolean> {
    const user = await this.store.touchUser(socketId, now);
    return user !== null;
  }

  async getActiveUser(socketId: string): Promise<UserSession | null> {
    return this.store.getUser(socketId);
  }

  async updateLocation(
    socketId: string,
    payload: LocationUpdatePayload,
    now = Date.now()
  ): Promise<LocationServiceOutcome> {
    const existing = await this.store.getUser(socketId);
    if (!existing) {
      return {
        result: { ok: false, error: 'Join session first' },
        changedActiveCells: [],
        physicalCellChanged: false,
      };
    }

    if (!payload || !isValidCoords(payload.lat, payload.lng, payload.accuracy)) {
      return {
        result: { ok: false, error: 'Invalid coordinates' },
        changedActiveCells: [],
        physicalCellChanged: false,
      };
    }

    const source = payload.source === 'sim' ? 'sim' : 'gps';

    // 1. GPS spike filter (>35m ignored when user already has an active cell).
    if (
      existing.physicalCell !== null &&
      existing.activeCell !== null &&
      payload.accuracy > CONFIG.MAX_GPS_ACCURACY_METERS
    ) {
      await this.store.touchUser(socketId, now);
      return {
        result: {
          ok: true,
          ignoredAsSpike: true,
          pendingHysteresis: false,
          roomChanged: false,
          snappedBack: false,
          currentCell: existing.activeCell,
          physicalCell: existing.physicalCell,
          isEdgeLocked: existing.isEdgeLocked,
        },
        user: { ...existing, lastSeenAt: now },
        previousActiveCell: existing.activeCell,
        changedActiveCells: [],
        physicalCellChanged: false,
      };
    }

    const candidateCell = coordsToCell(payload.lat, payload.lng);

    // 2. Indoor GPS hysteresis (real GPS requires N consecutive readings in the same new cell).
    if (source === 'gps' && existing.physicalCell !== null && existing.activeCell !== null) {
      if (candidateCell === existing.physicalCell) {
        if (existing.pendingPhysicalCell !== null || existing.pendingCellCount !== 0) {
          await this.store.setPendingPhysicalCell(socketId, null, 0, now);
        } else {
          await this.store.touchUser(socketId, now);
        }
        return {
          result: {
            ok: true,
            ignoredAsSpike: false,
            pendingHysteresis: false,
            roomChanged: false,
            snappedBack: false,
            currentCell: existing.activeCell,
            physicalCell: existing.physicalCell,
            isEdgeLocked: existing.isEdgeLocked,
          },
          user: {
            ...existing,
            pendingPhysicalCell: null,
            pendingCellCount: 0,
            lastSeenAt: now,
          },
          previousActiveCell: existing.activeCell,
          changedActiveCells: [],
          physicalCellChanged: false,
        };
      }

      const nextCount =
        existing.pendingPhysicalCell === candidateCell ? existing.pendingCellCount + 1 : 1;

      if (nextCount < CONFIG.HYSTERESIS_READINGS) {
        const updated = await this.store.setPendingPhysicalCell(
          socketId,
          candidateCell,
          nextCount,
          now
        );
        return {
          result: {
            ok: true,
            ignoredAsSpike: false,
            pendingHysteresis: true,
            pendingReadings: nextCount,
            requiredReadings: CONFIG.HYSTERESIS_READINGS,
            roomChanged: false,
            snappedBack: false,
            currentCell: existing.activeCell,
            physicalCell: existing.physicalCell,
            isEdgeLocked: existing.isEdgeLocked,
          },
          user: updated ?? existing,
          previousActiveCell: existing.activeCell,
          changedActiveCells: [],
          physicalCellChanged: false,
        };
      }
    }

    // Commit physical + active cell state in one atomic pipeline round-trip.
    const previousPhysicalCell = existing.physicalCell;
    const previousActiveCell = existing.activeCell;
    const physicalCellChanged = previousPhysicalCell !== candidateCell;

    let targetActiveCell = candidateCell;
    let nextEdgeLocked = false;
    let snappedBack = false;

    if (existing.isEdgeLocked && existing.activeCell) {
      if (isCellInNeighborhood(candidateCell, existing.activeCell)) {
        targetActiveCell = existing.activeCell;
        nextEdgeLocked = true;
      } else {
        targetActiveCell = candidateCell;
        nextEdgeLocked = false;
        snappedBack = true;
      }
    }

    const combinedUpdate = await this.store.setUserCells(
      socketId,
      candidateCell,
      targetActiveCell,
      nextEdgeLocked,
      now,
      existing
    );
    if (!combinedUpdate) {
      return {
        result: { ok: false, error: 'Session disappeared' },
        changedActiveCells: [],
        physicalCellChanged: false,
      };
    }

    const roomChanged = previousActiveCell !== targetActiveCell;
    const changedActiveCells: string[] = [];
    let messages: ChatMessage[] | undefined;

    if (roomChanged) {
      if (previousActiveCell) changedActiveCells.push(previousActiveCell);
      changedActiveCells.push(targetActiveCell);

      const [, recentMessages] = await Promise.all([
        this.store.clearPendingWavesForUser(socketId),
        this.store.getRecentMessages(
          targetActiveCell,
          CONFIG.HISTORY_ON_SHIFT_LIMIT,
          now,
          CONFIG.MESSAGE_TTL_MS
        ),
      ]);
      messages = recentMessages;
    }

    return {
      result: {
        ok: true,
        ignoredAsSpike: false,
        pendingHysteresis: false,
        roomChanged,
        snappedBack,
        currentCell: targetActiveCell,
        physicalCell: candidateCell,
        isEdgeLocked: nextEdgeLocked,
        messages,
      },
      user: combinedUpdate.user,
      previousActiveCell,
      changedActiveCells,
      physicalCellChanged,
    };
  }

  async shiftRoom(
    socketId: string,
    targetCellId: string,
    now = Date.now()
  ): Promise<RoomShiftServiceOutcome> {
    const existing = await this.store.getUser(socketId);
    if (!existing) {
      return {
        result: { ok: false, error: 'Join session first' },
        changedActiveCells: [],
      };
    }

    if (!existing.physicalCell) {
      return {
        result: { ok: false, error: 'No physical location registered yet' },
        changedActiveCells: [],
      };
    }

    if (!isCellInNeighborhood(existing.physicalCell, targetCellId)) {
      return {
        result: { ok: false, error: 'Target zone is outside your immediate neighborhood' },
        changedActiveCells: [],
      };
    }

    const isEdgeLocked = targetCellId !== existing.physicalCell;
    const previousActiveCell = existing.activeCell;
    const update = await this.store.setUserCells(
      socketId,
      existing.physicalCell,
      targetCellId,
      isEdgeLocked,
      now,
      existing
    );
    if (!update) {
      return {
        result: { ok: false, error: 'Session disappeared' },
        changedActiveCells: [],
      };
    }

    const changedActiveCells: string[] = [];
    let messages: ChatMessage[];
    if (previousActiveCell !== targetCellId) {
      if (previousActiveCell) changedActiveCells.push(previousActiveCell);
      changedActiveCells.push(targetCellId);
      const [, recentMessages] = await Promise.all([
        this.store.clearPendingWavesForUser(socketId),
        this.store.getRecentMessages(
          targetCellId,
          CONFIG.HISTORY_ON_SHIFT_LIMIT,
          now,
          CONFIG.MESSAGE_TTL_MS
        ),
      ]);
      messages = recentMessages;
    } else {
      messages = await this.store.getRecentMessages(
        targetCellId,
        CONFIG.HISTORY_ON_SHIFT_LIMIT,
        now,
        CONFIG.MESSAGE_TTL_MS
      );
    }

    return {
      result: {
        ok: true,
        currentCell: targetCellId,
        physicalCell: existing.physicalCell,
        isEdgeLocked,
        messages,
      },
      previousActiveCell,
      changedActiveCells,
      username: existing.username,
    };
  }

  async sendMessage(
    socketId: string,
    rawText: string,
    now = Date.now()
  ): Promise<ChatSendResult> {
    const user = await this.store.getUser(socketId);
    if (!user) {
      return { ok: false, error: 'not_joined' };
    }
    if (!user.activeCell) {
      return { ok: false, error: 'no_room' };
    }

    const mute = await this.store.getZoneMute(user.activeCell, socketId, now);
    if (mute) {
      return {
        ok: false,
        error: 'zone_muted',
        mutedUntil: mute.mutedUntil,
        remainingMinutes: msToMinutes(mute.remainingMs),
      };
    }

    if (typeof rawText !== 'string') {
      return { ok: false, error: 'invalid_message' };
    }

    const trimmed = rawText.trim();
    if (trimmed.length === 0 || trimmed.length > CONFIG.MAX_MESSAGE_LENGTH) {
      return { ok: false, error: 'invalid_message' };
    }

    const rate = await this.store.tryConsumeRateLimit(
      `chat:${socketId}`,
      now,
      CONFIG.CHAT_RATE_LIMIT_MS
    );
    if (!rate.allowed) {
      return { ok: false, error: 'rate_limited', retryAfterMs: rate.retryAfterMs };
    }

    const text = censorText(trimmed);
    const message: ChatMessage = {
      id: randomUUID(),
      cellId: user.activeCell,
      senderId: socketId,
      username: user.username,
      text,
      createdAt: now,
    };

    await Promise.all([
      this.store.touchUser(socketId, now),
      this.store.addMessage(message, CONFIG.MAX_MESSAGES_PER_CELL, CONFIG.MESSAGE_TTL_MS),
    ]);
    return { ok: true, message };
  }

  async reportUser(
    reporterId: string,
    targetSessionId: string,
    now = Date.now()
  ): Promise<ModerationReportResult> {
    const reporter = await this.store.getUser(reporterId);
    if (!reporter || !reporter.activeCell) {
      return { ok: false, error: 'Join a zone first' };
    }
    if (!targetSessionId || reporterId === targetSessionId) {
      return { ok: false, error: 'Invalid target user' };
    }

    const target = await this.store.getUser(targetSessionId);
    if (!target || target.activeCell !== reporter.activeCell) {
      return { ok: false, error: 'User is not active in this zone' };
    }

    await this.store.touchUser(reporterId, now);
    const { count, alreadyReported } = await this.store.addReport(
      reporter.activeCell,
      targetSessionId,
      reporterId
    );

    // Clear any pending wave between the two users after a report.
    await this.store.removePendingWave(reporterId, targetSessionId);
    await this.store.removePendingWave(targetSessionId, reporterId);

    const existingMute = await this.store.getZoneMute(reporter.activeCell, targetSessionId, now);
    if (existingMute) {
      return {
        ok: true,
        reportCount: count,
        threshold: CONFIG.REPORT_MUTE_THRESHOLD,
        autoMuted: true,
        alreadyReported,
        remainingMinutes: msToMinutes(existingMute.remainingMs),
      };
    }

    if (count >= CONFIG.REPORT_MUTE_THRESHOLD) {
      const mutedUntil = now + CONFIG.REPORT_MUTE_DURATION_MS;
      await this.store.setZoneMute(reporter.activeCell, targetSessionId, mutedUntil);
      return {
        ok: true,
        reportCount: count,
        threshold: CONFIG.REPORT_MUTE_THRESHOLD,
        autoMuted: true,
        alreadyReported,
        remainingMinutes: msToMinutes(CONFIG.REPORT_MUTE_DURATION_MS),
      };
    }

    return {
      ok: true,
      reportCount: count,
      threshold: CONFIG.REPORT_MUTE_THRESHOLD,
      autoMuted: false,
      alreadyReported,
    };
  }

  async setMute(
    ownerId: string,
    targetSessionId: string,
    muted: boolean,
    now = Date.now()
  ): Promise<ModerationMuteResult> {
    const owner = await this.store.getUser(ownerId);
    if (!owner) {
      return { ok: false, error: 'Join session first' };
    }
    if (!targetSessionId || ownerId === targetSessionId) {
      return { ok: false, error: 'Invalid target user' };
    }

    await this.store.touchUser(ownerId, now);
    await this.store.setUserMuted(ownerId, targetSessionId, muted);

    if (muted) {
      await this.store.removePendingWave(targetSessionId, ownerId);
      await this.store.removePendingWave(ownerId, targetSessionId);
    }

    return { ok: true };
  }

  async sendWave(
    fromId: string,
    targetSessionId: string,
    now = Date.now()
  ): Promise<WaveServiceOutcome> {
    const sender = await this.store.getUser(fromId);
    if (!sender || !sender.activeCell) {
      return { result: { ok: false, error: 'Join a zone first' } };
    }
    if (!targetSessionId || fromId === targetSessionId) {
      return { result: { ok: false, error: 'Invalid wave target' } };
    }

    const target = await this.store.getUser(targetSessionId);
    if (!target || target.activeCell !== sender.activeCell) {
      return { result: { ok: false, error: 'User is no longer in this zone' } };
    }

    await this.store.touchUser(fromId, now);

    // Enforce max 1 active 1-on-1 DM per user.
    const senderDm = await this.store.getActiveDmForUser(fromId);
    if (senderDm) {
      return { result: { ok: false, error: 'End your current 1-on-1 chat before waving again' } };
    }
    const targetDm = await this.store.getActiveDmForUser(targetSessionId);
    if (targetDm) {
      return { result: { ok: false, error: 'That user is currently in another 1-on-1 chat' } };
    }

    // Enforce ignore/mute/report guards cleanly without exposing harassment levers.
    const ignoredByTarget = await this.store.hasIgnoredWave(targetSessionId, fromId);
    if (ignoredByTarget) {
      return { result: { ok: false, error: 'Cannot send a wave to this user right now' } };
    }

    const mutedBetween = await this.store.isMutedBetween(fromId, targetSessionId);
    const reportedBetween = await this.store.hasReportedBetween(
      sender.activeCell,
      fromId,
      targetSessionId
    );
    if (mutedBetween || reportedBetween) {
      return { result: { ok: false, error: 'Cannot send a wave to this user right now' } };
    }

    // Check mutual wave match.
    const targetAlreadyWaved = await this.store.hasPendingWave(targetSessionId, fromId);
    if (targetAlreadyWaved) {
      await this.store.clearPendingWavesForUser(fromId);
      await this.store.clearPendingWavesForUser(targetSessionId);

      const dmSession: DmSession = {
        dmId: randomUUID(),
        participantIds: [fromId, targetSessionId],
        messages: [],
        createdAt: now,
      };
      await this.store.createDmSession(dmSession);

      return {
        result: {
          ok: true,
          status: 'matched',
          dmId: dmSession.dmId,
          peerSessionId: target.socketId,
          peerUsername: target.username,
        },
        matched: {
          dmSession,
          sender,
          target,
        },
      };
    }

    const alreadySent = await this.store.hasPendingWave(fromId, targetSessionId);
    if (alreadySent) {
      return { result: { ok: true, status: 'pending' } };
    }

    await this.store.addPendingWave(fromId, targetSessionId);
    return {
      result: { ok: true, status: 'pending' },
      notifyIncoming: {
        targetSocketId: target.socketId,
        fromSessionId: sender.socketId,
        fromUsername: sender.username,
      },
    };
  }

  async ignoreWave(
    ignorerId: string,
    fromSessionId: string,
    now = Date.now()
  ): Promise<WaveIgnoreResult> {
    const user = await this.store.getUser(ignorerId);
    if (!user) {
      return { ok: false, error: 'Join session first' };
    }
    if (!fromSessionId || ignorerId === fromSessionId) {
      return { ok: false, error: 'Invalid user' };
    }

    await this.store.touchUser(ignorerId, now);
    await this.store.removePendingWave(fromSessionId, ignorerId);
    await this.store.ignoreWaveFrom(ignorerId, fromSessionId);
    return { ok: true };
  }

  async sendDmMessage(
    senderId: string,
    dmId: string,
    rawText: string,
    now = Date.now()
  ): Promise<DmSendResult> {
    const user = await this.store.getUser(senderId);
    if (!user) {
      return { ok: false, error: 'not_joined' };
    }

    const dm = await this.store.getDmSession(dmId);
    if (!dm || !dm.participantIds.includes(senderId)) {
      return { ok: false, error: 'dm_not_found' };
    }

    if (typeof rawText !== 'string') {
      return { ok: false, error: 'invalid_message' };
    }

    const trimmed = rawText.trim();
    if (trimmed.length === 0 || trimmed.length > CONFIG.MAX_MESSAGE_LENGTH) {
      return { ok: false, error: 'invalid_message' };
    }

    const rate = await this.store.tryConsumeRateLimit(
      `dm:${senderId}`,
      now,
      CONFIG.DM_RATE_LIMIT_MS
    );
    if (!rate.allowed) {
      return { ok: false, error: 'rate_limited', retryAfterMs: rate.retryAfterMs };
    }

    await this.store.touchUser(senderId, now);

    const message: DmMessage = {
      id: randomUUID(),
      dmId,
      senderId,
      username: user.username,
      text: censorText(trimmed),
      createdAt: now,
    };

    const stored = await this.store.addDmMessage(dmId, message, CONFIG.DM_MAX_MESSAGES);
    if (!stored) {
      return { ok: false, error: 'dm_not_found' };
    }

    return { ok: true, message };
  }

  async getValidatedDmForTyping(
    senderId: string,
    dmId: string
  ): Promise<{ user: UserSession; dm: DmSession } | null> {
    const user = await this.store.getUser(senderId);
    if (!user) return null;
    const dm = await this.store.getDmSession(dmId);
    if (!dm || !dm.participantIds.includes(senderId)) return null;
    return { user, dm };
  }

  async leaveDm(senderId: string, dmId: string): Promise<EndedDmNotice | null> {
    const dm = await this.store.getDmSession(dmId);
    if (!dm || !dm.participantIds.includes(senderId)) {
      return null;
    }

    const user = await this.store.getUser(senderId);
    await this.store.deleteDmSession(dmId);

    const peerSessionId =
      dm.participantIds[0] === senderId ? dm.participantIds[1] : dm.participantIds[0];

    return {
      dmId: dm.dmId,
      participantIds: dm.participantIds,
      peerSessionId,
      byUsername: user?.username ?? 'Someone',
      reason: 'left',
    };
  }

  async disconnect(socketId: string): Promise<DisconnectOutcome> {
    const activeDm = await this.store.getActiveDmForUser(socketId);
    const removedUser = await this.store.removeUser(socketId);

    let endedDm: EndedDmNotice | null = null;
    if (activeDm) {
      await this.store.deleteDmSession(activeDm.dmId);
      const peerSessionId =
        activeDm.participantIds[0] === socketId
          ? activeDm.participantIds[1]
          : activeDm.participantIds[0];
      endedDm = {
        dmId: activeDm.dmId,
        participantIds: activeDm.participantIds,
        peerSessionId,
        byUsername: removedUser?.username ?? 'Someone',
        reason: 'disconnected',
      };
    }

    const changedActiveCells: string[] = [];
    let typingClear: TypingClearNotice | null = null;
    if (removedUser?.activeCell) {
      changedActiveCells.push(removedUser.activeCell);
      typingClear = {
        cellId: removedUser.activeCell,
        sessionId: socketId,
        username: removedUser.username,
      };
    }

    return { removedUser, changedActiveCells, endedDm, typingClear };
  }

  async runSweep(now = Date.now()): Promise<SweepOutcome> {
    const cutoff = now - CONFIG.USER_TTL_MS;
    const candidates = await this.store.getExpiredUsers(cutoff);
    const expiredUsers: UserSession[] = [];
    const changedActiveCells = new Set<string>();
    const endedDms: EndedDmNotice[] = [];
    const typingClears: TypingClearNotice[] = [];

    for (const candidate of candidates) {
      const activeDm = await this.store.getActiveDmForUser(candidate.socketId);
      const removed = await this.store.removeUser(candidate.socketId);
      if (!removed) continue;

      expiredUsers.push(removed);
      if (removed.activeCell) {
        changedActiveCells.add(removed.activeCell);
        typingClears.push({
          cellId: removed.activeCell,
          sessionId: removed.socketId,
          username: removed.username,
        });
      }

      if (activeDm) {
        const deleted = await this.store.deleteDmSession(activeDm.dmId);
        if (deleted) {
          const peerSessionId =
            deleted.participantIds[0] === removed.socketId
              ? deleted.participantIds[1]
              : deleted.participantIds[0];
          endedDms.push({
            dmId: deleted.dmId,
            participantIds: deleted.participantIds,
            peerSessionId,
            byUsername: removed.username,
            reason: 'disconnected',
          });
        }
      }
    }

    const prunedMessages = await this.store.pruneExpiredMessages(now, CONFIG.MESSAGE_TTL_MS);
    await this.store.pruneExpiredModerationState(now);

    return {
      expiredUsers,
      prunedMessages,
      changedActiveCells: Array.from(changedActiveCells),
      endedDms,
      typingClears,
    };
  }
}
