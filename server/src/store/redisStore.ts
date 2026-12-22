import Redis from 'ioredis';
import { CONFIG } from '../config';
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

const USER_SAFETY_TTL_SEC = 180;
const CELL_SET_SAFETY_TTL_SEC = 86_400;
const SESSION_AUX_TTL_SEC = 3_600;
const REPORT_TTL_SEC = 1_800;
const DM_SAFETY_TTL_SEC = 7_200;

function serializeUser(user: UserSession): Record<string, string> {
  return {
    socketId: user.socketId,
    username: user.username,
    physicalCell: user.physicalCell ?? '',
    activeCell: user.activeCell ?? '',
    isEdgeLocked: user.isEdgeLocked ? '1' : '0',
    pendingPhysicalCell: user.pendingPhysicalCell ?? '',
    pendingCellCount: String(user.pendingCellCount),
    lastSeenAt: String(user.lastSeenAt),
  };
}

function deserializeUser(raw: Record<string, string> | null | undefined): UserSession | null {
  if (!raw || !raw.socketId) return null;
  return {
    socketId: raw.socketId,
    username: raw.username ?? 'Anonymous',
    physicalCell: raw.physicalCell ? raw.physicalCell : null,
    activeCell: raw.activeCell ? raw.activeCell : null,
    isEdgeLocked: raw.isEdgeLocked === '1',
    pendingPhysicalCell: raw.pendingPhysicalCell ? raw.pendingPhysicalCell : null,
    pendingCellCount: Number(raw.pendingCellCount) || 0,
    lastSeenAt: Number(raw.lastSeenAt) || 0,
  };
}

function parseJson<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export interface RedisStoreOptions {
  keyPrefix?: string;
}

export class RedisStore implements IProximityStore {
  public readonly client: Redis;
  private readonly prefix: string;

  constructor(redisUrl: string, options?: RedisStoreOptions) {
    this.prefix = options?.keyPrefix ?? 'prox:';
    const isTls = redisUrl.startsWith('rediss://');

    this.client = new Redis(redisUrl, {
      tls: isTls ? {} : undefined,
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
      retryStrategy: (times) => Math.min(times * 250, 5_000),
    });

    this.client.on('error', (err) => {
      console.error('[redis] client error:', err.message);
    });
  }

  private k(suffix: string): string {
    return `${this.prefix}${suffix}`;
  }

  private userKey(socketId: string): string {
    return this.k(`user:${socketId}`);
  }

  private activeUsersKey(): string {
    return this.k('active_users');
  }

  private cellActiveKey(cellId: string): string {
    return this.k(`cell:${cellId}:active`);
  }

  private cellPhysicalKey(cellId: string): string {
    return this.k(`cell:${cellId}:physical`);
  }

  private cellMsgsKey(cellId: string): string {
    return this.k(`cell:${cellId}:msgs`);
  }

  private rateLimitKey(key: string): string {
    return this.k(`rl:${key}`);
  }

  private reportKey(cellId: string, targetSessionId: string): string {
    return this.k(`reports:${cellId}:${targetSessionId}`);
  }

  private userReportsIndexKey(socketId: string): string {
    return this.k(`user_reports:${socketId}`);
  }

  private zoneMuteKey(cellId: string, targetSessionId: string): string {
    return this.k(`mute:zone:${cellId}:${targetSessionId}`);
  }

  private userMutesIndexKey(socketId: string): string {
    return this.k(`user_mutes:${socketId}`);
  }

  private mutedUsersKey(ownerSessionId: string): string {
    return this.k(`mute:user:${ownerSessionId}`);
  }

  private mutedByKey(targetSessionId: string): string {
    return this.k(`muted_by:${targetSessionId}`);
  }

  private waveOutKey(fromSessionId: string): string {
    return this.k(`wave:out:${fromSessionId}`);
  }

  private waveInKey(toSessionId: string): string {
    return this.k(`wave:in:${toSessionId}`);
  }

  private waveIgnoredKey(ignorerSessionId: string): string {
    return this.k(`wave:ignored:${ignorerSessionId}`);
  }

  private waveIgnoredByKey(fromSessionId: string): string {
    return this.k(`wave:ignored_by:${fromSessionId}`);
  }

  private dmKey(dmId: string): string {
    return this.k(`dm:${dmId}`);
  }

  private dmMsgsKey(dmId: string): string {
    return this.k(`dm:${dmId}:msgs`);
  }

  private activeDmKey(socketId: string): string {
    return this.k(`dm:active:${socketId}`);
  }

  getStatus(): string {
    return this.client.status;
  }

  async close(): Promise<void> {
    try {
      await this.client.quit();
    } catch {
      this.client.disconnect();
    }
  }

  async upsertUser(user: UserSession): Promise<void> {
    const existing = await this.getUser(user.socketId);
    const pipe = this.client.pipeline();

    if (existing) {
      if (existing.physicalCell && existing.physicalCell !== user.physicalCell) {
        pipe.srem(this.cellPhysicalKey(existing.physicalCell), user.socketId);
      }
      if (existing.activeCell && existing.activeCell !== user.activeCell) {
        pipe.srem(this.cellActiveKey(existing.activeCell), user.socketId);
      }
    }

    const uKey = this.userKey(user.socketId);
    pipe.hset(uKey, serializeUser(user));
    pipe.expire(uKey, USER_SAFETY_TTL_SEC);
    pipe.zadd(this.activeUsersKey(), user.lastSeenAt, user.socketId);

    if (user.physicalCell) {
      const pKey = this.cellPhysicalKey(user.physicalCell);
      pipe.sadd(pKey, user.socketId);
      pipe.expire(pKey, CELL_SET_SAFETY_TTL_SEC);
    }
    if (user.activeCell) {
      const aKey = this.cellActiveKey(user.activeCell);
      pipe.sadd(aKey, user.socketId);
      pipe.expire(aKey, CELL_SET_SAFETY_TTL_SEC);
    }

    await pipe.exec();
  }

  async getUser(socketId: string): Promise<UserSession | null> {
    const raw = await this.client.hgetall(this.userKey(socketId));
    return deserializeUser(raw);
  }

  async touchUser(socketId: string, now: number): Promise<UserSession | null> {
    const user = await this.getUser(socketId);
    if (!user) return null;

    const uKey = this.userKey(socketId);
    const pipe = this.client.pipeline();
    pipe.hset(uKey, 'lastSeenAt', String(now));
    pipe.expire(uKey, USER_SAFETY_TTL_SEC);
    pipe.zadd(this.activeUsersKey(), now, socketId);
    await pipe.exec();

    return { ...user, lastSeenAt: now };
  }

  async removeUser(socketId: string): Promise<UserSession | null> {
    const readPipe = this.client.pipeline();
    readPipe.hgetall(this.userKey(socketId));
    readPipe.smembers(this.mutedByKey(socketId));
    readPipe.smembers(this.mutedUsersKey(socketId));
    readPipe.smembers(this.waveOutKey(socketId));
    readPipe.smembers(this.waveInKey(socketId));
    readPipe.smembers(this.waveIgnoredByKey(socketId));
    readPipe.smembers(this.waveIgnoredKey(socketId));
    readPipe.smembers(this.userReportsIndexKey(socketId));
    readPipe.smembers(this.userMutesIndexKey(socketId));
    const results = await readPipe.exec();

    const user = deserializeUser(results?.[0]?.[1] as Record<string, string> | undefined);
    const mutedBy = (results?.[1]?.[1] as string[] | undefined) ?? [];
    const mutedTargets = (results?.[2]?.[1] as string[] | undefined) ?? [];
    const wavesOut = (results?.[3]?.[1] as string[] | undefined) ?? [];
    const wavesIn = (results?.[4]?.[1] as string[] | undefined) ?? [];
    const ignoredBy = (results?.[5]?.[1] as string[] | undefined) ?? [];
    const ignoredFrom = (results?.[6]?.[1] as string[] | undefined) ?? [];
    const reportKeys = (results?.[7]?.[1] as string[] | undefined) ?? [];
    const muteKeys = (results?.[8]?.[1] as string[] | undefined) ?? [];

    const delPipe = this.client.pipeline();
    delPipe.del(this.userKey(socketId));
    delPipe.zrem(this.activeUsersKey(), socketId);
    delPipe.del(this.rateLimitKey(`chat:${socketId}`));
    delPipe.del(this.rateLimitKey(`dm:${socketId}`));
    delPipe.del(this.rateLimitKey(socketId));

    if (user?.physicalCell) {
      delPipe.srem(this.cellPhysicalKey(user.physicalCell), socketId);
    }
    if (user?.activeCell) {
      delPipe.srem(this.cellActiveKey(user.activeCell), socketId);
    }

    for (const owner of mutedBy) {
      delPipe.srem(this.mutedUsersKey(owner), socketId);
    }
    for (const target of mutedTargets) {
      delPipe.srem(this.mutedByKey(target), socketId);
    }
    delPipe.del(this.mutedByKey(socketId));
    delPipe.del(this.mutedUsersKey(socketId));

    for (const to of wavesOut) {
      delPipe.srem(this.waveInKey(to), socketId);
    }
    for (const from of wavesIn) {
      delPipe.srem(this.waveOutKey(from), socketId);
    }
    delPipe.del(this.waveOutKey(socketId));
    delPipe.del(this.waveInKey(socketId));

    for (const ignorer of ignoredBy) {
      delPipe.srem(this.waveIgnoredKey(ignorer), socketId);
    }
    for (const from of ignoredFrom) {
      delPipe.srem(this.waveIgnoredByKey(from), socketId);
    }
    delPipe.del(this.waveIgnoredByKey(socketId));
    delPipe.del(this.waveIgnoredKey(socketId));

    for (const rKey of reportKeys) {
      if (rKey.endsWith(`:${socketId}`)) {
        delPipe.del(rKey);
      } else {
        delPipe.srem(rKey, socketId);
      }
    }
    delPipe.del(this.userReportsIndexKey(socketId));

    for (const mKey of muteKeys) {
      delPipe.del(mKey);
    }
    delPipe.del(this.userMutesIndexKey(socketId));

    await delPipe.exec();
    return user;
  }

  async getExpiredUsers(cutoffTimestamp: number): Promise<UserSession[]> {
    const expiredIds = await this.client.zrangebyscore(
      this.activeUsersKey(),
      '-inf',
      cutoffTimestamp
    );
    if (expiredIds.length === 0) return [];

    const readPipe = this.client.pipeline();
    for (const id of expiredIds) {
      readPipe.hgetall(this.userKey(id));
    }
    const results = await readPipe.exec();

    const expired: UserSession[] = [];
    const orphanedIds: string[] = [];

    for (let i = 0; i < expiredIds.length; i++) {
      const user = deserializeUser(results?.[i]?.[1] as Record<string, string> | undefined);
      if (user) {
        if (user.lastSeenAt < cutoffTimestamp) {
          expired.push(user);
        }
      } else {
        orphanedIds.push(expiredIds[i]);
      }
    }

    if (orphanedIds.length > 0) {
      await this.client.zrem(this.activeUsersKey(), ...orphanedIds);
    }

    return expired;
  }

  async setUserPhysicalCell(
    socketId: string,
    cellId: string,
    now: number
  ): Promise<PhysicalCellUpdate | null> {
    const user = await this.getUser(socketId);
    if (!user) return null;

    const previousPhysicalCell = user.physicalCell;
    const pipe = this.client.pipeline();

    if (previousPhysicalCell && previousPhysicalCell !== cellId) {
      pipe.srem(this.cellPhysicalKey(previousPhysicalCell), socketId);
    }

    const pKey = this.cellPhysicalKey(cellId);
    pipe.sadd(pKey, socketId);
    pipe.expire(pKey, CELL_SET_SAFETY_TTL_SEC);

    const uKey = this.userKey(socketId);
    pipe.hset(uKey, {
      physicalCell: cellId,
      pendingPhysicalCell: '',
      pendingCellCount: '0',
      lastSeenAt: String(now),
    });
    pipe.expire(uKey, USER_SAFETY_TTL_SEC);
    pipe.zadd(this.activeUsersKey(), now, socketId);

    await pipe.exec();

    return {
      user: {
        ...user,
        physicalCell: cellId,
        pendingPhysicalCell: null,
        pendingCellCount: 0,
        lastSeenAt: now,
      },
      previousPhysicalCell,
    };
  }

  async setPendingPhysicalCell(
    socketId: string,
    pendingPhysicalCell: string | null,
    pendingCellCount: number,
    now: number
  ): Promise<UserSession | null> {
    const user = await this.getUser(socketId);
    if (!user) return null;

    const uKey = this.userKey(socketId);
    const pipe = this.client.pipeline();
    pipe.hset(uKey, {
      pendingPhysicalCell: pendingPhysicalCell ?? '',
      pendingCellCount: String(pendingCellCount),
      lastSeenAt: String(now),
    });
    pipe.expire(uKey, USER_SAFETY_TTL_SEC);
    pipe.zadd(this.activeUsersKey(), now, socketId);
    await pipe.exec();

    return {
      ...user,
      pendingPhysicalCell,
      pendingCellCount,
      lastSeenAt: now,
    };
  }

  async setUserActiveCell(
    socketId: string,
    cellId: string,
    isEdgeLocked: boolean,
    now: number
  ): Promise<ActiveCellUpdate | null> {
    const user = await this.getUser(socketId);
    if (!user) return null;

    const previousActiveCell = user.activeCell;
    const pipe = this.client.pipeline();

    if (previousActiveCell && previousActiveCell !== cellId) {
      pipe.srem(this.cellActiveKey(previousActiveCell), socketId);
    }

    const aKey = this.cellActiveKey(cellId);
    pipe.sadd(aKey, socketId);
    pipe.expire(aKey, CELL_SET_SAFETY_TTL_SEC);

    const uKey = this.userKey(socketId);
    pipe.hset(uKey, {
      activeCell: cellId,
      isEdgeLocked: isEdgeLocked ? '1' : '0',
      lastSeenAt: String(now),
    });
    pipe.expire(uKey, USER_SAFETY_TTL_SEC);
    pipe.zadd(this.activeUsersKey(), now, socketId);

    await pipe.exec();

    return {
      user: {
        ...user,
        activeCell: cellId,
        isEdgeLocked,
        lastSeenAt: now,
      },
      previousActiveCell,
    };
  }

  async setUserCells(
    socketId: string,
    physicalCell: string,
    activeCell: string,
    isEdgeLocked: boolean,
    now: number,
    knownUser?: UserSession
  ): Promise<CombinedCellUpdate | null> {
    const user = knownUser ?? (await this.getUser(socketId));
    if (!user) return null;

    const previousPhysicalCell = user.physicalCell;
    const previousActiveCell = user.activeCell;
    const pipe = this.client.pipeline();

    if (previousPhysicalCell && previousPhysicalCell !== physicalCell) {
      pipe.srem(this.cellPhysicalKey(previousPhysicalCell), socketId);
    }
    if (previousActiveCell && previousActiveCell !== activeCell) {
      pipe.srem(this.cellActiveKey(previousActiveCell), socketId);
    }

    const pKey = this.cellPhysicalKey(physicalCell);
    pipe.sadd(pKey, socketId);
    pipe.expire(pKey, CELL_SET_SAFETY_TTL_SEC);

    const aKey = this.cellActiveKey(activeCell);
    pipe.sadd(aKey, socketId);
    pipe.expire(aKey, CELL_SET_SAFETY_TTL_SEC);

    const uKey = this.userKey(socketId);
    pipe.hset(uKey, {
      physicalCell,
      activeCell,
      isEdgeLocked: isEdgeLocked ? '1' : '0',
      pendingPhysicalCell: '',
      pendingCellCount: '0',
      lastSeenAt: String(now),
    });
    pipe.expire(uKey, USER_SAFETY_TTL_SEC);
    pipe.zadd(this.activeUsersKey(), now, socketId);

    await pipe.exec();

    return {
      user: {
        ...user,
        physicalCell,
        activeCell,
        isEdgeLocked,
        pendingPhysicalCell: null,
        pendingCellCount: 0,
        lastSeenAt: now,
      },
      previousPhysicalCell,
      previousActiveCell,
    };
  }

  async getCellCount(cellId: string): Promise<number> {
    return this.client.scard(this.cellActiveKey(cellId));
  }

  async getCellCounts(cellIds: string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (cellIds.length === 0) return counts;

    const pipe = this.client.pipeline();
    for (const cellId of cellIds) {
      pipe.scard(this.cellActiveKey(cellId));
    }
    const results = await pipe.exec();

    for (let i = 0; i < cellIds.length; i++) {
      counts.set(cellIds[i], Number(results?.[i]?.[1]) || 0);
    }
    return counts;
  }

  async getUsersWithPhysicalCellIn(cellIds: string[]): Promise<UserSession[]> {
    if (cellIds.length === 0) return [];

    const memberPipe = this.client.pipeline();
    for (const cellId of cellIds) {
      memberPipe.smembers(this.cellPhysicalKey(cellId));
    }
    const memberResults = await memberPipe.exec();

    const uniqueIds = new Set<string>();
    for (let i = 0; i < cellIds.length; i++) {
      const members = (memberResults?.[i]?.[1] as string[] | undefined) ?? [];
      for (const id of members) {
        uniqueIds.add(id);
      }
    }

    if (uniqueIds.size === 0) return [];

    const userPipe = this.client.pipeline();
    for (const id of uniqueIds) {
      userPipe.hgetall(this.userKey(id));
    }
    const userResults = await userPipe.exec();

    const users: UserSession[] = [];
    for (const res of userResults ?? []) {
      const user = deserializeUser(res?.[1] as Record<string, string> | undefined);
      if (user) {
        users.push(user);
      }
    }
    return users;
  }

  async addMessage(message: ChatMessage, maxMessages: number, ttlMs: number): Promise<void> {
    const key = this.cellMsgsKey(message.cellId);
    const pipe = this.client.pipeline();
    pipe.rpush(key, JSON.stringify(message));
    pipe.ltrim(key, -maxMessages, -1);
    pipe.pexpire(key, ttlMs);
    await pipe.exec();
  }

  async getRecentMessages(
    cellId: string,
    limit: number,
    now: number,
    ttlMs: number
  ): Promise<ChatMessage[]> {
    const key = this.cellMsgsKey(cellId);
    const windowSize = Math.max(limit, CONFIG.MAX_MESSAGES_PER_CELL);
    const rawItems = await this.client.lrange(key, -windowSize, -1);
    if (rawItems.length === 0) return [];

    // Filter against createdAt on read so active rooms never serve messages older than 2h.
    const cutoff = now - ttlMs;
    const fresh: ChatMessage[] = [];
    for (const raw of rawItems) {
      const parsed = parseJson<ChatMessage>(raw);
      if (parsed && parsed.createdAt >= cutoff) {
        fresh.push(parsed);
      }
    }

    return fresh.slice(Math.max(0, fresh.length - limit));
  }

  async pruneExpiredMessages(_now: number, _ttlMs: number): Promise<number> {
    // Native Redis PEXPIRE handles list cleanup automatically (0 commands).
    return 0;
  }

  async tryConsumeRateLimit(
    key: string,
    now: number,
    cooldownMs: number
  ): Promise<RateLimitResult> {
    const rlKey = this.rateLimitKey(key);
    const result = await this.client.set(rlKey, String(now), 'PX', cooldownMs, 'NX');
    if (result === 'OK') {
      return { allowed: true };
    }

    const pttl = await this.client.pttl(rlKey);
    return {
      allowed: false,
      retryAfterMs: Math.max(1, pttl > 0 ? pttl : cooldownMs),
    };
  }

  async clearRateLimit(key: string): Promise<void> {
    await this.client.del(this.rateLimitKey(key));
  }

  // --- Safety & moderation ---

  async addReport(
    cellId: string,
    targetSessionId: string,
    reporterSessionId: string
  ): Promise<ReportResult> {
    const rKey = this.reportKey(cellId, targetSessionId);
    const targetIdx = this.userReportsIndexKey(targetSessionId);
    const reporterIdx = this.userReportsIndexKey(reporterSessionId);

    const pipe = this.client.pipeline();
    pipe.sadd(rKey, reporterSessionId);
    pipe.scard(rKey);
    pipe.expire(rKey, REPORT_TTL_SEC);
    pipe.sadd(targetIdx, rKey);
    pipe.expire(targetIdx, REPORT_TTL_SEC);
    pipe.sadd(reporterIdx, rKey);
    pipe.expire(reporterIdx, REPORT_TTL_SEC);
    const results = await pipe.exec();

    const added = Number(results?.[0]?.[1]) || 0;
    const count = Number(results?.[1]?.[1]) || 0;
    return { count, alreadyReported: added === 0 };
  }

  async hasReportedBetween(
    cellId: string,
    sessionA: string,
    sessionB: string
  ): Promise<boolean> {
    const pipe = this.client.pipeline();
    pipe.sismember(this.reportKey(cellId, sessionB), sessionA);
    pipe.sismember(this.reportKey(cellId, sessionA), sessionB);
    const results = await pipe.exec();
    return Boolean(results?.[0]?.[1]) || Boolean(results?.[1]?.[1]);
  }

  async setZoneMute(cellId: string, targetSessionId: string, mutedUntil: number): Promise<void> {
    const ttlMs = Math.max(1, mutedUntil - Date.now());
    const mKey = this.zoneMuteKey(cellId, targetSessionId);
    const idxKey = this.userMutesIndexKey(targetSessionId);

    const pipe = this.client.pipeline();
    pipe.set(mKey, String(mutedUntil), 'PX', ttlMs);
    pipe.sadd(idxKey, mKey);
    pipe.pexpire(idxKey, ttlMs);
    await pipe.exec();
  }

  async getZoneMute(
    cellId: string,
    targetSessionId: string,
    now: number
  ): Promise<ZoneMuteStatus | null> {
    const raw = await this.client.get(this.zoneMuteKey(cellId, targetSessionId));
    if (!raw) return null;

    const mutedUntil = Number(raw);
    const remainingMs = mutedUntil - now;
    if (!Number.isFinite(mutedUntil) || remainingMs <= 0) {
      return null;
    }

    return { mutedUntil, remainingMs };
  }

  async setUserMuted(
    ownerSessionId: string,
    targetSessionId: string,
    muted: boolean
  ): Promise<void> {
    const outKey = this.mutedUsersKey(ownerSessionId);
    const inKey = this.mutedByKey(targetSessionId);
    const pipe = this.client.pipeline();

    if (muted) {
      pipe.sadd(outKey, targetSessionId);
      pipe.expire(outKey, SESSION_AUX_TTL_SEC);
      pipe.sadd(inKey, ownerSessionId);
      pipe.expire(inKey, SESSION_AUX_TTL_SEC);
    } else {
      pipe.srem(outKey, targetSessionId);
      pipe.srem(inKey, ownerSessionId);
    }

    await pipe.exec();
  }

  async isMutedBetween(sessionA: string, sessionB: string): Promise<boolean> {
    const pipe = this.client.pipeline();
    pipe.sismember(this.mutedUsersKey(sessionA), sessionB);
    pipe.sismember(this.mutedUsersKey(sessionB), sessionA);
    const results = await pipe.exec();
    return Boolean(results?.[0]?.[1]) || Boolean(results?.[1]?.[1]);
  }

  // --- Mutual Wave & ephemeral 1-on-1 DM ---

  async addPendingWave(fromSessionId: string, toSessionId: string): Promise<void> {
    const outKey = this.waveOutKey(fromSessionId);
    const inKey = this.waveInKey(toSessionId);
    const pipe = this.client.pipeline();
    pipe.sadd(outKey, toSessionId);
    pipe.expire(outKey, SESSION_AUX_TTL_SEC);
    pipe.sadd(inKey, fromSessionId);
    pipe.expire(inKey, SESSION_AUX_TTL_SEC);
    await pipe.exec();
  }

  async hasPendingWave(fromSessionId: string, toSessionId: string): Promise<boolean> {
    const exists = await this.client.sismember(this.waveOutKey(fromSessionId), toSessionId);
    return exists === 1;
  }

  async removePendingWave(fromSessionId: string, toSessionId: string): Promise<void> {
    const pipe = this.client.pipeline();
    pipe.srem(this.waveOutKey(fromSessionId), toSessionId);
    pipe.srem(this.waveInKey(toSessionId), fromSessionId);
    await pipe.exec();
  }

  async clearPendingWavesForUser(sessionId: string): Promise<void> {
    const readPipe = this.client.pipeline();
    readPipe.smembers(this.waveOutKey(sessionId));
    readPipe.smembers(this.waveInKey(sessionId));
    const results = await readPipe.exec();

    const outTargets = (results?.[0]?.[1] as string[] | undefined) ?? [];
    const inSenders = (results?.[1]?.[1] as string[] | undefined) ?? [];

    const delPipe = this.client.pipeline();
    for (const to of outTargets) {
      delPipe.srem(this.waveInKey(to), sessionId);
    }
    for (const from of inSenders) {
      delPipe.srem(this.waveOutKey(from), sessionId);
    }
    delPipe.del(this.waveOutKey(sessionId));
    delPipe.del(this.waveInKey(sessionId));
    await delPipe.exec();
  }

  async ignoreWaveFrom(ignorerSessionId: string, fromSessionId: string): Promise<void> {
    const ignoredKey = this.waveIgnoredKey(ignorerSessionId);
    const byKey = this.waveIgnoredByKey(fromSessionId);
    const pipe = this.client.pipeline();
    pipe.sadd(ignoredKey, fromSessionId);
    pipe.expire(ignoredKey, SESSION_AUX_TTL_SEC);
    pipe.sadd(byKey, ignorerSessionId);
    pipe.expire(byKey, SESSION_AUX_TTL_SEC);
    await pipe.exec();
  }

  async hasIgnoredWave(ignorerSessionId: string, fromSessionId: string): Promise<boolean> {
    const exists = await this.client.sismember(
      this.waveIgnoredKey(ignorerSessionId),
      fromSessionId
    );
    return exists === 1;
  }

  async createDmSession(dmSession: DmSession): Promise<void> {
    const dKey = this.dmKey(dmSession.dmId);
    const mKey = this.dmMsgsKey(dmSession.dmId);
    const [p0, p1] = dmSession.participantIds;

    const pipe = this.client.pipeline();
    pipe.hset(dKey, {
      dmId: dmSession.dmId,
      p0,
      p1,
      createdAt: String(dmSession.createdAt),
    });
    pipe.expire(dKey, DM_SAFETY_TTL_SEC);
    pipe.del(mKey);
    pipe.set(this.activeDmKey(p0), dmSession.dmId, 'EX', DM_SAFETY_TTL_SEC);
    pipe.set(this.activeDmKey(p1), dmSession.dmId, 'EX', DM_SAFETY_TTL_SEC);

    if (dmSession.messages.length > 0) {
      pipe.rpush(mKey, ...dmSession.messages.map((m) => JSON.stringify(m)));
      pipe.expire(mKey, DM_SAFETY_TTL_SEC);
    }

    await pipe.exec();
  }

  async getDmSession(dmId: string): Promise<DmSession | null> {
    const pipe = this.client.pipeline();
    pipe.hgetall(this.dmKey(dmId));
    pipe.lrange(this.dmMsgsKey(dmId), 0, -1);
    const results = await pipe.exec();

    const meta = results?.[0]?.[1] as Record<string, string> | undefined;
    if (!meta || !meta.dmId || !meta.p0 || !meta.p1) {
      return null;
    }

    const rawMsgs = (results?.[1]?.[1] as string[] | undefined) ?? [];
    const messages: DmMessage[] = [];
    for (const raw of rawMsgs) {
      const parsed = parseJson<DmMessage>(raw);
      if (parsed) messages.push(parsed);
    }

    return {
      dmId: meta.dmId,
      participantIds: [meta.p0, meta.p1],
      messages,
      createdAt: Number(meta.createdAt) || 0,
    };
  }

  async getActiveDmForUser(sessionId: string): Promise<DmSession | null> {
    const dmId = await this.client.get(this.activeDmKey(sessionId));
    if (!dmId) return null;
    return this.getDmSession(dmId);
  }

  async addDmMessage(dmId: string, message: DmMessage, maxMessages: number): Promise<boolean> {
    const exists = await this.client.exists(this.dmKey(dmId));
    if (exists !== 1) return false;

    const mKey = this.dmMsgsKey(dmId);
    const pipe = this.client.pipeline();
    pipe.rpush(mKey, JSON.stringify(message));
    pipe.ltrim(mKey, -maxMessages, -1);
    pipe.expire(mKey, DM_SAFETY_TTL_SEC);
    pipe.expire(this.dmKey(dmId), DM_SAFETY_TTL_SEC);
    await pipe.exec();
    return true;
  }

  async deleteDmSession(dmId: string): Promise<DmSession | null> {
    const session = await this.getDmSession(dmId);
    if (!session) return null;

    const [p0, p1] = session.participantIds;
    const pipe = this.client.pipeline();
    pipe.del(this.dmKey(dmId));
    pipe.del(this.dmMsgsKey(dmId));
    pipe.del(this.activeDmKey(p0));
    pipe.del(this.activeDmKey(p1));
    await pipe.exec();

    return session;
  }

  async pruneExpiredModerationState(_now: number): Promise<void> {
    // Native Redis EXPIRE / PEXPIRE handles zone mutes and report TTLs automatically.
  }
}
