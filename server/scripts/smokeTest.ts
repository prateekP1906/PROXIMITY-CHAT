import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { cellToLatLng, latLngToCell } from 'h3-js';
import { io as createClient, type Socket } from 'socket.io-client';
import { CONFIG } from '../src/config';
import { COMPASS_LABELS, getNeighborCompassLabels, getNeighborhood } from '../src/geo/h3Service';
import { createProximityServer } from '../src/index';
import { InMemoryStore } from '../src/store/inMemoryStore';
import type { IProximityStore } from '../src/store/types';
import type {
  ChatTypingBroadcast,
  ClientToServerEvents,
  DmEndedPayload,
  DmMessage,
  DmTypingBroadcast,
  RadarUpdatePayload,
  ServerToClientEvents,
  WaveIncomingPayload,
  WaveMatchedPayload,
} from '../src/types';

type TestSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

function connectClient(url: string): Promise<TestSocket> {
  return new Promise((resolve, reject) => {
    const socket: TestSocket = createClient(url, {
      transports: ['websocket'],
      forceNew: true,
    });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

function waitForEvent<T>(
  socket: TestSocket,
  event: keyof ServerToClientEvents,
  predicate?: (payload: T) => boolean,
  timeoutMs = 5_000,
  label?: string
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler as never);
      reject(
        new Error(`Timed out waiting for event "${String(event)}"${label ? ` (${label})` : ''}`)
      );
    }, timeoutMs);

    const handler = (payload: T) => {
      if (!predicate || predicate(payload)) {
        clearTimeout(timer);
        socket.off(event, handler as never);
        resolve(payload);
      }
    };

    socket.on(event, handler as never);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runSmokeTests(options?: {
  store?: IProximityStore;
  storeType?: 'redis' | 'memory';
  label?: string;
  eventTimeoutMs?: number;
}): Promise<void> {
  const expectedStoreType = options?.storeType ?? 'memory';
  const label = options?.label ?? expectedStoreType;
  const eventTimeoutMs = options?.eventTimeoutMs ?? 5_000;
  const wait = <T>(
    socket: TestSocket,
    event: keyof ServerToClientEvents,
    predicate?: (payload: T) => boolean,
    waitLabel?: string
  ) => waitForEvent<T>(socket, event, predicate, eventTimeoutMs, waitLabel);

  const server = createProximityServer({
    store: options?.store,
    storeType: expectedStoreType,
    sweepIntervalMs: 600_000,
  });
  await new Promise<void>((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = server.httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  const sockets: TestSocket[] = [];
  const openSocket = async (): Promise<TestSocket> => {
    const s = await connectClient(baseUrl);
    sockets.push(s);
    return s;
  };

  try {
    // 1. Health endpoint
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as {
      status: string;
      store: string;
      redisStatus: string;
      h3Resolution: number;
    };
    assert.equal(health.status, 'ok');
    assert.equal(health.store, expectedStoreType);
    assert.equal(typeof health.redisStatus, 'string');
    assert.equal(health.h3Resolution, CONFIG.H3_RESOLUTION);
    console.log(`[pass] /health endpoint (store=${health.store}, redisStatus=${health.redisStatus})`);

    // 2. H3 Resolution 10 + unique compass labels
    const baseLat = 37.7749;
    const baseLng = -122.4194;
    const baseCell = latLngToCell(baseLat, baseLng, 10);
    const neighborhood = getNeighborhood(baseCell);
    assert.equal(neighborhood.length, 7);

    const labelMap = getNeighborCompassLabels(baseCell);
    assert.equal(labelMap.size, 6);
    assert.equal(new Set(labelMap.values()).size, COMPASS_LABELS.length);
    const neighborCell = neighborhood.find((c) => c !== baseCell)!;
    const [nLat, nLng] = cellToLatLng(neighborCell);
    const farLat = baseLat + 0.05;
    const farLng = baseLng + 0.05;
    const farCell = latLngToCell(farLat, farLng, 10);
    console.log('[pass] H3 Res 10 neighborhood & unique compass labels');

    // 3. Join & same-cell radar + messaging
    const s1 = await openSocket();
    const s2 = await openSocket();

    const j1 = await s1.emitWithAck('user:join', { username: 'QuietComet42' });
    const j2 = await s2.emitWithAck('user:join', { username: 'SilverOtter07' });
    assert.equal(j1.ok, true);
    assert.equal(j2.ok, true);

    const loc1 = await s1.emitWithAck('location:update', {
      lat: baseLat,
      lng: baseLng,
      accuracy: 8,
    });
    assert.equal(loc1.ok, true);
    if (!loc1.ok) throw new Error('unexpected');
    assert.equal(loc1.currentCell, baseCell);

    const radar1Promise = wait<RadarUpdatePayload>(
      s1,
      'radar:update',
      (p) => p.currentCount === 2
    );

    const loc2 = await s2.emitWithAck('location:update', {
      lat: baseLat,
      lng: baseLng,
      accuracy: 10,
    });
    assert.equal(loc2.ok, true);

    const radar1 = await radar1Promise;
    assert.equal(radar1.currentCount, 2);
    assert.equal(radar1.activeNeighbors.length, 0);
    console.log('[pass] Join, H3 room placement, and radar headcount');

    // 4. Profanity censoring via obscenity + chat broadcast + 1.5s rate limit
    const censoredMsgPromise = wait<{ text: string; username: string }>(
      s2,
      'chat:message',
      (m) => m.username === 'QuietComet42'
    );
    const send1 = await s1.emitWithAck('chat:send', { text: 'What the fuck is up' });
    assert.equal(send1.ok, true);
    const received = await censoredMsgPromise;
    assert.equal(received.text.toLowerCase().includes('fuck'), false);
    assert.ok(received.text.includes('What the'));

    const send2 = await s1.emitWithAck('chat:send', { text: 'Too fast!' });
    assert.equal(send2.ok, false);
    if (send2.ok) throw new Error('expected rate limit');
    assert.equal(send2.error, 'rate_limited');
    assert.ok((send2.retryAfterMs ?? 0) > 0);
    console.log('[pass] Profanity censoring (obscenity), broadcast, & 1.5s rate limit');

    // 5. GPS spike rejection (>35m ignored)
    const spikeRes = await s1.emitWithAck('location:update', {
      lat: farLat,
      lng: farLng,
      accuracy: 50,
      source: 'gps',
    });
    assert.equal(spikeRes.ok, true);
    if (!spikeRes.ok) throw new Error('unexpected');
    assert.equal(spikeRes.ignoredAsSpike, true);
    assert.equal(spikeRes.physicalCell, baseCell);
    console.log('[pass] GPS spike filter (>35m ignored)');

    // 6. Indoor GPS hysteresis (3 consecutive readings required for 'gps', bounce-back resets, 'sim' bypasses)
    const h1 = await s1.emitWithAck('location:update', {
      lat: nLat,
      lng: nLng,
      accuracy: 10,
      source: 'gps',
    });
    assert.equal(h1.ok, true);
    if (!h1.ok) throw new Error('unexpected');
    assert.equal(h1.pendingHysteresis, true);
    assert.equal(h1.pendingReadings, 1);
    assert.equal(h1.physicalCell, baseCell);

    const bounce = await s1.emitWithAck('location:update', {
      lat: baseLat,
      lng: baseLng,
      accuracy: 10,
      source: 'gps',
    });
    assert.equal(bounce.ok, true);
    if (!bounce.ok) throw new Error('unexpected');
    assert.equal(bounce.pendingHysteresis, false);
    assert.equal(bounce.physicalCell, baseCell);

    const r1 = await s1.emitWithAck('location:update', {
      lat: nLat,
      lng: nLng,
      accuracy: 10,
      source: 'gps',
    });
    assert.ok(r1.ok && r1.pendingHysteresis && r1.pendingReadings === 1);

    const midSpike = await s1.emitWithAck('location:update', {
      lat: farLat,
      lng: farLng,
      accuracy: 60,
      source: 'gps',
    });
    assert.ok(midSpike.ok && midSpike.ignoredAsSpike);

    const r2 = await s1.emitWithAck('location:update', {
      lat: nLat,
      lng: nLng,
      accuracy: 10,
      source: 'gps',
    });
    assert.ok(r2.ok && r2.pendingHysteresis && r2.pendingReadings === 2);

    const r3 = await s1.emitWithAck('location:update', {
      lat: nLat,
      lng: nLng,
      accuracy: 10,
      source: 'gps',
    });
    assert.ok(r3.ok && !r3.pendingHysteresis && r3.physicalCell === neighborCell && r3.roomChanged);

    const simBack = await s1.emitWithAck('location:update', {
      lat: baseLat,
      lng: baseLng,
      accuracy: 5,
      source: 'sim',
    });
    assert.ok(simBack.ok && !simBack.pendingHysteresis && simBack.physicalCell === baseCell);
    console.log('[pass] GPS hysteresis (3 readings + bounce reset + spike preserve + sim bypass)');

    // 7. Room-scoped typing indicator + auto-clear on room:shift
    const s3 = await openSocket();
    await s3.emitWithAck('user:join', { username: 'AmberFox19' });
    await s3.emitWithAck('location:update', { lat: baseLat, lng: baseLng, accuracy: 5, source: 'sim' });
    await s2.emitWithAck('location:update', { lat: nLat, lng: nLng, accuracy: 5, source: 'sim' });

    let neighborReceivedTyping = false;
    const neighborTypingSpy = () => {
      neighborReceivedTyping = true;
    };
    s2.on('chat:typing', neighborTypingSpy);

    const typingOnPromise = wait<ChatTypingBroadcast>(
      s3,
      'chat:typing',
      (p) => p.sessionId === s1.id && p.isTyping === true
    );
    s1.emit('chat:typing', { isTyping: true });
    const typingOn = await typingOnPromise;
    assert.equal(typingOn.username, 'QuietComet42');

    await sleep(60);
    s2.off('chat:typing', neighborTypingSpy);
    assert.equal(neighborReceivedTyping, false);

    const typingClearPromise = wait<ChatTypingBroadcast>(
      s3,
      'chat:typing',
      (p) => p.sessionId === s1.id && p.isTyping === false
    );
    const shiftToNeighbor = await s1.emitWithAck('room:shift', { targetCellId: neighborCell });
    assert.equal(shiftToNeighbor.ok, true);
    await typingClearPromise;

    await s1.emitWithAck('room:shift', { targetCellId: baseCell });
    await s2.emitWithAck('location:update', { lat: baseLat, lng: baseLng, accuracy: 5, source: 'sim' });
    console.log('[pass] Room-scoped chat:typing & auto-clear on room:shift');

    // 8. Community reports & 3-unique-report auto-mute (duplicates ignored)
    const target = await openSocket();
    await target.emitWithAck('user:join', { username: 'RowdyUser88' });
    await target.emitWithAck('location:update', { lat: baseLat, lng: baseLng, accuracy: 5, source: 'sim' });

    const rep1 = await s1.emitWithAck('moderation:report', { targetSessionId: target.id! });
    assert.ok(rep1.ok && rep1.reportCount === 1 && !rep1.autoMuted && !rep1.alreadyReported);

    const rep1Dup = await s1.emitWithAck('moderation:report', { targetSessionId: target.id! });
    assert.ok(rep1Dup.ok && rep1Dup.reportCount === 1 && !rep1Dup.autoMuted && rep1Dup.alreadyReported);

    const rep2 = await s2.emitWithAck('moderation:report', { targetSessionId: target.id! });
    assert.ok(rep2.ok && rep2.reportCount === 2 && !rep2.autoMuted);

    const rep3 = await s3.emitWithAck('moderation:report', { targetSessionId: target.id! });
    assert.ok(rep3.ok && rep3.reportCount === 3 && rep3.autoMuted && (rep3.remainingMinutes ?? 0) >= 1);

    const mutedSend = await target.emitWithAck('chat:send', { text: 'Can I still talk?' });
    assert.equal(mutedSend.ok, false);
    if (mutedSend.ok) throw new Error('expected zone_muted');
    assert.equal(mutedSend.error, 'zone_muted');
    assert.ok((mutedSend.remainingMinutes ?? 0) >= 1);
    console.log('[pass] 3 unique reports trigger 15m zone auto-mute (duplicates ignored)');

    // 9. Mutual Wave, wave:ignore anti-spam, max 1 active DM, DM censoring/rate-limit, leave & disconnect wipe
    const wA = await openSocket();
    const wB = await openSocket();
    const wC = await openSocket();
    await wA.emitWithAck('user:join', { username: 'WaveAlpha01' });
    await wB.emitWithAck('user:join', { username: 'WaveBravo02' });
    await wC.emitWithAck('user:join', { username: 'WaveCharlie03' });
    await wA.emitWithAck('location:update', { lat: baseLat, lng: baseLng, accuracy: 5, source: 'sim' });
    await wB.emitWithAck('location:update', { lat: baseLat, lng: baseLng, accuracy: 5, source: 'sim' });
    await wC.emitWithAck('location:update', { lat: baseLat, lng: baseLng, accuracy: 5, source: 'sim' });

    const incomingFromC = wait<WaveIncomingPayload>(
      wB,
      'wave:incoming',
      (p) => p.fromSessionId === wC.id
    );
    const waveCtoB = await wC.emitWithAck('wave:send', { targetSessionId: wB.id! });
    assert.ok(waveCtoB.ok && waveCtoB.status === 'pending');
    await incomingFromC;

    const ignoreRes = await wB.emitWithAck('wave:ignore', { fromSessionId: wC.id! });
    assert.equal(ignoreRes.ok, true);

    const reWaveAfterIgnore = await wC.emitWithAck('wave:send', { targetSessionId: wB.id! });
    assert.equal(reWaveAfterIgnore.ok, false);
    console.log('[pass] wave:ignore persists for session & blocks re-wave spam');

    await wA.emitWithAck('moderation:mute', { targetSessionId: wC.id!, muted: true });
    const mutedWave = await wC.emitWithAck('wave:send', { targetSessionId: wA.id! });
    assert.equal(mutedWave.ok, false);
    await wA.emitWithAck('moderation:mute', { targetSessionId: wC.id!, muted: false });

    const incomingFromA = wait<WaveIncomingPayload>(
      wB,
      'wave:incoming',
      (p) => p.fromSessionId === wA.id
    );
    const waveAtoB = await wA.emitWithAck('wave:send', { targetSessionId: wB.id! });
    assert.ok(waveAtoB.ok && waveAtoB.status === 'pending');
    await incomingFromA;

    const matchAPromise = wait<WaveMatchedPayload>(wA, 'wave:matched');
    const matchBPromise = wait<WaveMatchedPayload>(wB, 'wave:matched');
    const waveBtoA = await wB.emitWithAck('wave:send', { targetSessionId: wA.id! });
    assert.ok(waveBtoA.ok && waveBtoA.status === 'matched');
    const matchA = await matchAPromise;
    const matchB = await matchBPromise;
    assert.equal(matchA.dmId, matchB.dmId);
    assert.equal(matchA.peerSessionId, wB.id);
    assert.equal(matchB.peerSessionId, wA.id);

    const busyOutgoing = await wA.emitWithAck('wave:send', { targetSessionId: wC.id! });
    assert.equal(busyOutgoing.ok, false);
    const busyIncoming = await wC.emitWithAck('wave:send', { targetSessionId: wA.id! });
    assert.equal(busyIncoming.ok, false);

    const dmTypingPromise = wait<DmTypingBroadcast>(
      wB,
      'dm:typing',
      (p) => p.dmId === matchA.dmId && p.isTyping === true
    );
    wA.emit('dm:typing', { dmId: matchA.dmId, isTyping: true });
    await dmTypingPromise;

    // Fire two DM sends back-to-back so the 750ms rate limit is tested deterministically
    // even when remote Redis RTT exceeds 750ms between sequential round-trips.
    const dmMsgPromise = wait<DmMessage>(wB, 'dm:message', (m) => m.dmId === matchA.dmId);
    const [dmSendA, dmSendB] = await Promise.all([
      wA.emitWithAck('dm:send', {
        dmId: matchA.dmId,
        text: 'This shit is cool',
      }),
      wA.emitWithAck('dm:send', {
        dmId: matchA.dmId,
        text: 'This shit is too fast',
      }),
    ]);
    const dmResults = [dmSendA, dmSendB];
    const dmOk = dmResults.find((r) => r.ok);
    const dmRateLimited = dmResults.find((r) => !r.ok);
    assert.ok(dmOk && dmOk.ok);
    assert.ok(dmRateLimited && !dmRateLimited.ok && dmRateLimited.error === 'rate_limited');
    const dmReceived = await dmMsgPromise;
    assert.equal(dmReceived.text.toLowerCase().includes('shit'), false);

    const dmEndedLeftPromise = wait<DmEndedPayload>(
      wB,
      'dm:ended',
      (p) => p.dmId === matchA.dmId && p.reason === 'left'
    );
    const leaveRes = await wA.emitWithAck('dm:leave', { dmId: matchA.dmId });
    assert.equal(leaveRes.ok, true);
    await dmEndedLeftPromise;
    assert.equal(await server.store.getDmSession(matchA.dmId), null);

    await wA.emitWithAck('wave:send', { targetSessionId: wC.id! });
    const match2Promise = wait<WaveMatchedPayload>(wA, 'wave:matched');
    const waveCtoA = await wC.emitWithAck('wave:send', { targetSessionId: wA.id! });
    assert.ok(waveCtoA.ok && waveCtoA.status === 'matched');
    const match2 = await match2Promise;

    const dmEndedDisconnectPromise = wait<DmEndedPayload>(
      wA,
      'dm:ended',
      (p) => p.dmId === match2.dmId && p.reason === 'disconnected'
    );
    wC.disconnect();
    await dmEndedDisconnectPromise;
    assert.equal(await server.store.getDmSession(match2.dmId), null);
    console.log('[pass] Mutual Wave, max-1 DM guard, DM censoring/rate-limit, leave & disconnect wipe');

    // 10. Anti-teleport validation & 50-cap / 30-return / 2h expiry
    const now = Date.now();
    await server.store.addMessage(
      {
        id: 'expired-msg',
        cellId: neighborCell,
        senderId: 'old',
        username: 'Ghost',
        text: 'Ancient history',
        createdAt: now - CONFIG.MESSAGE_TTL_MS - 10_000,
      },
      CONFIG.MAX_MESSAGES_PER_CELL,
      CONFIG.MESSAGE_TTL_MS
    );
    // Add 45 fresh messages alongside the 1 expired message to assert read-time createdAt filtering
    const batch1: Promise<void>[] = [];
    for (let i = 1; i <= 45; i++) {
      batch1.push(
        server.store.addMessage(
          {
            id: `m-${i}`,
            cellId: neighborCell,
            senderId: s2.id!,
            username: 'SilverOtter07',
            text: `Message ${i}`,
            createdAt: now + i,
          },
          CONFIG.MAX_MESSAGES_PER_CELL,
          CONFIG.MESSAGE_TTL_MS
        )
      );
    }
    await Promise.all(batch1);
    const afterExpiryFilter = await server.store.getRecentMessages(
      neighborCell,
      100,
      now + 50,
      CONFIG.MESSAGE_TTL_MS
    );
    assert.equal(afterExpiryFilter.some((m) => m.id === 'expired-msg'), false);
    assert.equal(afterExpiryFilter.length, 45);

    // Push past 50 to confirm LTRIM/cap behavior
    const batch2: Promise<void>[] = [];
    for (let i = 46; i <= 55; i++) {
      batch2.push(
        server.store.addMessage(
          {
            id: `m-${i}`,
            cellId: neighborCell,
            senderId: s2.id!,
            username: 'SilverOtter07',
            text: `Message ${i}`,
            createdAt: now + i,
          },
          CONFIG.MAX_MESSAGES_PER_CELL,
          CONFIG.MESSAGE_TTL_MS
        )
      );
    }
    await Promise.all(batch2);

    const badShift = await s1.emitWithAck('room:shift', { targetCellId: farCell });
    assert.equal(badShift.ok, false);
    const shiftOk = await s1.emitWithAck('room:shift', { targetCellId: neighborCell });
    assert.ok(shiftOk.ok && shiftOk.isEdgeLocked && shiftOk.messages.length === 30);
    assert.equal(shiftOk.messages[0].text, 'Message 26');
    assert.equal(shiftOk.messages[29].text, 'Message 55');

    const snapRes = await s1.emitWithAck('location:update', {
      lat: farLat,
      lng: farLng,
      accuracy: 5,
      source: 'sim',
    });
    assert.ok(snapRes.ok && snapRes.snappedBack && !snapRes.isEdgeLocked && snapRes.currentCell === farCell);
    console.log('[pass] Anti-teleport, 50-cap/30-return/2h expiry, & edge-lock snap-back');

    // 11. 30s TTL cleanup sweep emits session:expired, clears typing, & updates radar
    const s1Step11 = await s1.emitWithAck('location:update', {
      lat: nLat,
      lng: nLng,
      accuracy: 5,
      source: 'sim',
    });
    assert.equal(s1Step11.ok, true);
    const joinedNeighborPromise = wait<RadarUpdatePayload>(
      s2,
      'radar:update',
      (p) => p.currentCell === neighborCell && p.currentCount === 2,
      'step11:joinedNeighbor'
    );
    const s2Step11 = await s2.emitWithAck('location:update', {
      lat: nLat,
      lng: nLng,
      accuracy: 5,
      source: 'sim',
    });
    assert.equal(s2Step11.ok, true);
    await joinedNeighborPromise;

    const user1 = await server.store.getUser(s1.id!);
    assert.ok(user1);
    await server.store.upsertUser({ ...user1, lastSeenAt: Date.now() - CONFIG.USER_TTL_MS - 1_000 });

    const expiredPromise = wait<undefined>(s1, 'session:expired', undefined, 'step11:expired');
    const typingExpiredClearPromise = wait<ChatTypingBroadcast>(
      s2,
      'chat:typing',
      (p) => p.sessionId === s1.id && p.isTyping === false,
      'step11:typingClear'
    );
    const radarAfterSweepPromise = wait<RadarUpdatePayload>(
      s2,
      'radar:update',
      (p) => p.currentCount === 1,
      'step11:radarAfterSweep'
    );
    await server.runSweep();
    await expiredPromise;
    await typingExpiredClearPromise;
    await radarAfterSweepPromise;
    console.log('[pass] 30s TTL cleanup sweep, typing clear, & session:expired');

    console.log(`\nAll Phase 1 + Phase 2 server smoke tests passed (${label})!`);
  } finally {
    for (const s of sockets) {
      s.disconnect();
    }
    await server.close();
  }
}

if (require.main === module) {
  runSmokeTests({
    store: new InMemoryStore(),
    storeType: 'memory',
    label: 'InMemoryStore',
  }).catch((err) => {
    console.error('Smoke test failed:', err);
    process.exit(1);
  });
}
