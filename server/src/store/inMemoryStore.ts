import { ChatMessage, DmMessage, DmSession, UserSession } from '../types';
import {
  ActiveCellUpdate,
  CombinedCellUpdate,
  IProximityStore,
  PhysicalCellUpdate,
  RateLimitResult,
  ReportResult,
  ZoneMuteStatus,
} from './types';

function cloneUser(user: UserSession): UserSession {
  return { ...user };
}

function cloneDmSession(session: DmSession): DmSession {
  return {
    dmId: session.dmId,
    participantIds: [session.participantIds[0], session.participantIds[1]],
    messages: session.messages.map((m) => ({ ...m })),
    createdAt: session.createdAt,
  };
}

function addToIndex(index: Map<string, Set<string>>, key: string, value: string): void {
  let set = index.get(key);
  if (!set) {
    set = new Set<string>();
    index.set(key, set);
  }
  set.add(value);
}

function removeFromIndex(index: Map<string, Set<string>>, key: string, value: string): void {
  const set = index.get(key);
  if (!set) return;
  set.delete(value);
  if (set.size === 0) {
    index.delete(key);
  }
}

function reportKey(cellId: string, targetSessionId: string): string {
  return `${cellId}:${targetSessionId}`;
}

export class InMemoryStore implements IProximityStore {
  private readonly users = new Map<string, UserSession>();
  private readonly activeCellMembers = new Map<string, Set<string>>();
  private readonly physicalCellMembers = new Map<string, Set<string>>();
  private readonly messagesByCell = new Map<string, ChatMessage[]>();
  private readonly lastSentAt = new Map<string, number>();

  // Moderation state
  private readonly zoneReports = new Map<string, Set<string>>(); // `${cellId}:${target}` -> Set<reporter>
  private readonly zoneMutes = new Map<string, number>(); // `${cellId}:${target}` -> mutedUntil
  private readonly mutedUsers = new Map<string, Set<string>>(); // owner -> Set<target>

  // Wave & ephemeral DM state
  private readonly pendingWaves = new Map<string, Set<string>>(); // from -> Set<to>
  private readonly ignoredWaves = new Map<string, Set<string>>(); // ignorer -> Set<from>
  private readonly dmSessions = new Map<string, DmSession>(); // dmId -> DmSession
  private readonly activeDmByUser = new Map<string, string>(); // sessionId -> dmId

  async upsertUser(user: UserSession): Promise<void> {
    const existing = this.users.get(user.socketId);
    if (existing) {
      if (existing.physicalCell && existing.physicalCell !== user.physicalCell) {
        removeFromIndex(this.physicalCellMembers, existing.physicalCell, user.socketId);
      }
      if (existing.activeCell && existing.activeCell !== user.activeCell) {
        removeFromIndex(this.activeCellMembers, existing.activeCell, user.socketId);
      }
    }

    const stored = cloneUser(user);
    this.users.set(stored.socketId, stored);

    if (stored.physicalCell) {
      addToIndex(this.physicalCellMembers, stored.physicalCell, stored.socketId);
    }
    if (stored.activeCell) {
      addToIndex(this.activeCellMembers, stored.activeCell, stored.socketId);
    }
  }

  async getUser(socketId: string): Promise<UserSession | null> {
    const user = this.users.get(socketId);
    return user ? cloneUser(user) : null;
  }

  async touchUser(socketId: string, now: number): Promise<UserSession | null> {
    const user = this.users.get(socketId);
    if (!user) return null;
    user.lastSeenAt = now;
    return cloneUser(user);
  }

  async removeUser(socketId: string): Promise<UserSession | null> {
    const user = this.users.get(socketId);
    if (!user) return null;

    this.users.delete(socketId);
    this.lastSentAt.delete(`chat:${socketId}`);
    this.lastSentAt.delete(`dm:${socketId}`);
    this.lastSentAt.delete(socketId);

    if (user.physicalCell) {
      removeFromIndex(this.physicalCellMembers, user.physicalCell, socketId);
    }
    if (user.activeCell) {
      removeFromIndex(this.activeCellMembers, user.activeCell, socketId);
    }

    // Clear ephemeral per-session mute/wave/ignore references.
    this.mutedUsers.delete(socketId);
    for (const [owner, targets] of this.mutedUsers.entries()) {
      targets.delete(socketId);
      if (targets.size === 0) this.mutedUsers.delete(owner);
    }

    await this.clearPendingWavesForUser(socketId);

    this.ignoredWaves.delete(socketId);
    for (const [ignorer, fromSet] of this.ignoredWaves.entries()) {
      fromSet.delete(socketId);
      if (fromSet.size === 0) this.ignoredWaves.delete(ignorer);
    }

    for (const [key, reporters] of this.zoneReports.entries()) {
      if (key.endsWith(`:${socketId}`)) {
        this.zoneReports.delete(key);
        continue;
      }
      reporters.delete(socketId);
      if (reporters.size === 0) this.zoneReports.delete(key);
    }

    for (const key of this.zoneMutes.keys()) {
      if (key.endsWith(`:${socketId}`)) {
        this.zoneMutes.delete(key);
      }
    }

    return cloneUser(user);
  }

  async getExpiredUsers(cutoffTimestamp: number): Promise<UserSession[]> {
    const expired: UserSession[] = [];
    for (const user of this.users.values()) {
      if (user.lastSeenAt < cutoffTimestamp) {
        expired.push(cloneUser(user));
      }
    }
    return expired;
  }

  async setUserPhysicalCell(
    socketId: string,
    cellId: string,
    now: number
  ): Promise<PhysicalCellUpdate | null> {
    const user = this.users.get(socketId);
    if (!user) return null;

    const previousPhysicalCell = user.physicalCell;
    if (previousPhysicalCell && previousPhysicalCell !== cellId) {
      removeFromIndex(this.physicalCellMembers, previousPhysicalCell, socketId);
    }

    user.physicalCell = cellId;
    user.pendingPhysicalCell = null;
    user.pendingCellCount = 0;
    user.lastSeenAt = now;
    addToIndex(this.physicalCellMembers, cellId, socketId);

    return { user: cloneUser(user), previousPhysicalCell };
  }

  async setPendingPhysicalCell(
    socketId: string,
    pendingPhysicalCell: string | null,
    pendingCellCount: number,
    now: number
  ): Promise<UserSession | null> {
    const user = this.users.get(socketId);
    if (!user) return null;

    user.pendingPhysicalCell = pendingPhysicalCell;
    user.pendingCellCount = pendingCellCount;
    user.lastSeenAt = now;
    return cloneUser(user);
  }

  async setUserActiveCell(
    socketId: string,
    cellId: string,
    isEdgeLocked: boolean,
    now: number
  ): Promise<ActiveCellUpdate | null> {
    const user = this.users.get(socketId);
    if (!user) return null;

    const previousActiveCell = user.activeCell;
    if (previousActiveCell && previousActiveCell !== cellId) {
      removeFromIndex(this.activeCellMembers, previousActiveCell, socketId);
    }

    user.activeCell = cellId;
    user.isEdgeLocked = isEdgeLocked;
    user.lastSeenAt = now;
    addToIndex(this.activeCellMembers, cellId, socketId);

    return { user: cloneUser(user), previousActiveCell };
  }

  async setUserCells(
    socketId: string,
    physicalCell: string,
    activeCell: string,
    isEdgeLocked: boolean,
    now: number
  ): Promise<CombinedCellUpdate | null> {
    const user = this.users.get(socketId);
    if (!user) return null;

    const previousPhysicalCell = user.physicalCell;
    const previousActiveCell = user.activeCell;

    if (previousPhysicalCell && previousPhysicalCell !== physicalCell) {
      removeFromIndex(this.physicalCellMembers, previousPhysicalCell, socketId);
    }
    if (previousActiveCell && previousActiveCell !== activeCell) {
      removeFromIndex(this.activeCellMembers, previousActiveCell, socketId);
    }

    user.physicalCell = physicalCell;
    user.activeCell = activeCell;
    user.isEdgeLocked = isEdgeLocked;
    user.pendingPhysicalCell = null;
    user.pendingCellCount = 0;
    user.lastSeenAt = now;

    addToIndex(this.physicalCellMembers, physicalCell, socketId);
    addToIndex(this.activeCellMembers, activeCell, socketId);

    return { user: cloneUser(user), previousPhysicalCell, previousActiveCell };
  }

  async getCellCount(cellId: string): Promise<number> {
    return this.activeCellMembers.get(cellId)?.size ?? 0;
  }

  async getCellCounts(cellIds: string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const cellId of cellIds) {
      counts.set(cellId, this.activeCellMembers.get(cellId)?.size ?? 0);
    }
    return counts;
  }

  async getUsersWithPhysicalCellIn(cellIds: string[]): Promise<UserSession[]> {
    const seen = new Set<string>();
    const result: UserSession[] = [];

    for (const cellId of cellIds) {
      const members = this.physicalCellMembers.get(cellId);
      if (!members) continue;
      for (const socketId of members) {
        if (seen.has(socketId)) continue;
        seen.add(socketId);
        const user = this.users.get(socketId);
        if (user) {
          result.push(cloneUser(user));
        }
      }
    }

    return result;
  }

  async addMessage(message: ChatMessage, maxMessages: number, ttlMs: number): Promise<void> {
    const cutoff = message.createdAt - ttlMs;
    const existing = this.messagesByCell.get(message.cellId) ?? [];
    const fresh = existing.filter((m) => m.createdAt >= cutoff);
    fresh.push({ ...message });

    const capped = fresh.length > maxMessages ? fresh.slice(fresh.length - maxMessages) : fresh;
    this.messagesByCell.set(message.cellId, capped);
  }

  async getRecentMessages(
    cellId: string,
    limit: number,
    now: number,
    ttlMs: number
  ): Promise<ChatMessage[]> {
    const existing = this.messagesByCell.get(cellId);
    if (!existing || existing.length === 0) return [];

    const cutoff = now - ttlMs;
    const fresh = existing.filter((m) => m.createdAt >= cutoff);

    if (fresh.length === 0) {
      this.messagesByCell.delete(cellId);
      return [];
    }

    if (fresh.length !== existing.length) {
      this.messagesByCell.set(cellId, fresh);
    }

    return fresh.slice(Math.max(0, fresh.length - limit)).map((m) => ({ ...m }));
  }

  async pruneExpiredMessages(now: number, ttlMs: number): Promise<number> {
    const cutoff = now - ttlMs;
    let removed = 0;

    for (const [cellId, messages] of this.messagesByCell.entries()) {
      const fresh = messages.filter((m) => m.createdAt >= cutoff);
      removed += messages.length - fresh.length;
      if (fresh.length === 0) {
        this.messagesByCell.delete(cellId);
      } else if (fresh.length !== messages.length) {
        this.messagesByCell.set(cellId, fresh);
      }
    }

    return removed;
  }

  async tryConsumeRateLimit(
    key: string,
    now: number,
    cooldownMs: number
  ): Promise<RateLimitResult> {
    const last = this.lastSentAt.get(key);
    if (last !== undefined) {
      const elapsed = now - last;
      if (elapsed < cooldownMs) {
        return {
          allowed: false,
          retryAfterMs: Math.ceil(cooldownMs - elapsed),
        };
      }
    }

    this.lastSentAt.set(key, now);
    return { allowed: true };
  }

  async clearRateLimit(key: string): Promise<void> {
    this.lastSentAt.delete(key);
  }

  // --- Safety & moderation ---

  async addReport(
    cellId: string,
    targetSessionId: string,
    reporterSessionId: string
  ): Promise<ReportResult> {
    const key = reportKey(cellId, targetSessionId);
    let reporters = this.zoneReports.get(key);
    if (!reporters) {
      reporters = new Set<string>();
      this.zoneReports.set(key, reporters);
    }

    const alreadyReported = reporters.has(reporterSessionId);
    reporters.add(reporterSessionId);

    return { count: reporters.size, alreadyReported };
  }

  async hasReportedBetween(
    cellId: string,
    sessionA: string,
    sessionB: string
  ): Promise<boolean> {
    const aReportedB = this.zoneReports.get(reportKey(cellId, sessionB))?.has(sessionA) ?? false;
    if (aReportedB) return true;
    return this.zoneReports.get(reportKey(cellId, sessionA))?.has(sessionB) ?? false;
  }

  async setZoneMute(cellId: string, targetSessionId: string, mutedUntil: number): Promise<void> {
    this.zoneMutes.set(reportKey(cellId, targetSessionId), mutedUntil);
  }

  async getZoneMute(
    cellId: string,
    targetSessionId: string,
    now: number
  ): Promise<ZoneMuteStatus | null> {
    const key = reportKey(cellId, targetSessionId);
    const mutedUntil = this.zoneMutes.get(key);
    if (mutedUntil === undefined) return null;

    const remainingMs = mutedUntil - now;
    if (remainingMs <= 0) {
      this.zoneMutes.delete(key);
      return null;
    }

    return { mutedUntil, remainingMs };
  }

  async setUserMuted(
    ownerSessionId: string,
    targetSessionId: string,
    muted: boolean
  ): Promise<void> {
    if (muted) {
      addToIndex(this.mutedUsers, ownerSessionId, targetSessionId);
    } else {
      removeFromIndex(this.mutedUsers, ownerSessionId, targetSessionId);
    }
  }

  async isMutedBetween(sessionA: string, sessionB: string): Promise<boolean> {
    const aMutedB = this.mutedUsers.get(sessionA)?.has(sessionB) ?? false;
    if (aMutedB) return true;
    return this.mutedUsers.get(sessionB)?.has(sessionA) ?? false;
  }

  // --- Mutual Wave & ephemeral 1-on-1 DM ---

  async addPendingWave(fromSessionId: string, toSessionId: string): Promise<void> {
    addToIndex(this.pendingWaves, fromSessionId, toSessionId);
  }

  async hasPendingWave(fromSessionId: string, toSessionId: string): Promise<boolean> {
    return this.pendingWaves.get(fromSessionId)?.has(toSessionId) ?? false;
  }

  async removePendingWave(fromSessionId: string, toSessionId: string): Promise<void> {
    removeFromIndex(this.pendingWaves, fromSessionId, toSessionId);
  }

  async clearPendingWavesForUser(sessionId: string): Promise<void> {
    this.pendingWaves.delete(sessionId);
    for (const [from, targets] of this.pendingWaves.entries()) {
      targets.delete(sessionId);
      if (targets.size === 0) this.pendingWaves.delete(from);
    }
  }

  async ignoreWaveFrom(ignorerSessionId: string, fromSessionId: string): Promise<void> {
    addToIndex(this.ignoredWaves, ignorerSessionId, fromSessionId);
  }

  async hasIgnoredWave(ignorerSessionId: string, fromSessionId: string): Promise<boolean> {
    return this.ignoredWaves.get(ignorerSessionId)?.has(fromSessionId) ?? false;
  }

  async createDmSession(dmSession: DmSession): Promise<void> {
    this.dmSessions.set(dmSession.dmId, cloneDmSession(dmSession));
    this.activeDmByUser.set(dmSession.participantIds[0], dmSession.dmId);
    this.activeDmByUser.set(dmSession.participantIds[1], dmSession.dmId);
  }

  async getDmSession(dmId: string): Promise<DmSession | null> {
    const session = this.dmSessions.get(dmId);
    return session ? cloneDmSession(session) : null;
  }

  async getActiveDmForUser(sessionId: string): Promise<DmSession | null> {
    const dmId = this.activeDmByUser.get(sessionId);
    if (!dmId) return null;
    return this.getDmSession(dmId);
  }

  async addDmMessage(dmId: string, message: DmMessage, maxMessages: number): Promise<boolean> {
    const session = this.dmSessions.get(dmId);
    if (!session) return false;

    session.messages.push({ ...message });
    if (session.messages.length > maxMessages) {
      session.messages.splice(0, session.messages.length - maxMessages);
    }
    return true;
  }

  async deleteDmSession(dmId: string): Promise<DmSession | null> {
    const session = this.dmSessions.get(dmId);
    if (!session) return null;

    this.dmSessions.delete(dmId);
    const [a, b] = session.participantIds;
    if (this.activeDmByUser.get(a) === dmId) {
      this.activeDmByUser.delete(a);
    }
    if (this.activeDmByUser.get(b) === dmId) {
      this.activeDmByUser.delete(b);
    }

    const snapshot = cloneDmSession(session);
    session.messages.length = 0; // Explicitly release message references.
    return snapshot;
  }

  async pruneExpiredModerationState(now: number): Promise<void> {
    for (const [key, mutedUntil] of this.zoneMutes.entries()) {
      if (mutedUntil <= now) {
        this.zoneMutes.delete(key);
      }
    }
  }
}
