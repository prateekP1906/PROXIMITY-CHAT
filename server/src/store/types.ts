import { ChatMessage, DmMessage, DmSession, UserSession } from '../types';

export interface PhysicalCellUpdate {
  user: UserSession;
  previousPhysicalCell: string | null;
}

export interface ActiveCellUpdate {
  user: UserSession;
  previousActiveCell: string | null;
}

export interface CombinedCellUpdate {
  user: UserSession;
  previousPhysicalCell: string | null;
  previousActiveCell: string | null;
}

export type RateLimitResult =
  | { allowed: true }
  | { allowed: false; retryAfterMs: number };

export interface ReportResult {
  count: number;
  alreadyReported: boolean;
}

export interface ZoneMuteStatus {
  mutedUntil: number;
  remainingMs: number;
}

/**
 * Storage contract for proximity presence, room membership, ephemeral messages,
 * moderation state, waves/DMs, and rate limits. Async signatures allow swapping
 * InMemoryStore for RedisStore without changing services or Socket.io handlers.
 */
export interface IProximityStore {
  upsertUser(user: UserSession): Promise<void>;
  getUser(socketId: string): Promise<UserSession | null>;
  touchUser(socketId: string, now: number): Promise<UserSession | null>;
  removeUser(socketId: string): Promise<UserSession | null>;
  getExpiredUsers(cutoffTimestamp: number): Promise<UserSession[]>;

  setUserPhysicalCell(
    socketId: string,
    cellId: string,
    now: number
  ): Promise<PhysicalCellUpdate | null>;

  setPendingPhysicalCell(
    socketId: string,
    pendingPhysicalCell: string | null,
    pendingCellCount: number,
    now: number
  ): Promise<UserSession | null>;

  setUserActiveCell(
    socketId: string,
    cellId: string,
    isEdgeLocked: boolean,
    now: number
  ): Promise<ActiveCellUpdate | null>;

  setUserCells(
    socketId: string,
    physicalCell: string,
    activeCell: string,
    isEdgeLocked: boolean,
    now: number,
    knownUser?: UserSession
  ): Promise<CombinedCellUpdate | null>;

  getCellCount(cellId: string): Promise<number>;
  getCellCounts(cellIds: string[]): Promise<Map<string, number>>;
  getUsersWithPhysicalCellIn(cellIds: string[]): Promise<UserSession[]>;

  addMessage(message: ChatMessage, maxMessages: number, ttlMs: number): Promise<void>;
  getRecentMessages(
    cellId: string,
    limit: number,
    now: number,
    ttlMs: number
  ): Promise<ChatMessage[]>;
  pruneExpiredMessages(now: number, ttlMs: number): Promise<number>;

  tryConsumeRateLimit(
    key: string,
    now: number,
    cooldownMs: number
  ): Promise<RateLimitResult>;
  clearRateLimit(key: string): Promise<void>;

  // Safety & moderation
  addReport(
    cellId: string,
    targetSessionId: string,
    reporterSessionId: string
  ): Promise<ReportResult>;
  hasReportedBetween(
    cellId: string,
    sessionA: string,
    sessionB: string
  ): Promise<boolean>;
  setZoneMute(cellId: string, targetSessionId: string, mutedUntil: number): Promise<void>;
  getZoneMute(
    cellId: string,
    targetSessionId: string,
    now: number
  ): Promise<ZoneMuteStatus | null>;

  setUserMuted(
    ownerSessionId: string,
    targetSessionId: string,
    muted: boolean
  ): Promise<void>;
  isMutedBetween(sessionA: string, sessionB: string): Promise<boolean>;

  // Mutual Wave & ephemeral 1-on-1 DM
  addPendingWave(fromSessionId: string, toSessionId: string): Promise<void>;
  hasPendingWave(fromSessionId: string, toSessionId: string): Promise<boolean>;
  removePendingWave(fromSessionId: string, toSessionId: string): Promise<void>;
  clearPendingWavesForUser(sessionId: string): Promise<void>;

  ignoreWaveFrom(ignorerSessionId: string, fromSessionId: string): Promise<void>;
  hasIgnoredWave(ignorerSessionId: string, fromSessionId: string): Promise<boolean>;

  createDmSession(dmSession: DmSession): Promise<void>;
  getDmSession(dmId: string): Promise<DmSession | null>;
  getActiveDmForUser(sessionId: string): Promise<DmSession | null>;
  addDmMessage(dmId: string, message: DmMessage, maxMessages: number): Promise<boolean>;
  deleteDmSession(dmId: string): Promise<DmSession | null>;

  pruneExpiredModerationState(now: number): Promise<void>;

  getStatus?(): string;
  close?(): Promise<void>;
}
