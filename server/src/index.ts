import cors from 'cors';
import express from 'express';
import http from 'node:http';
import { Server } from 'socket.io';
import { CONFIG } from './config';
import { PresenceService, type SweepOutcome } from './services/presenceService';
import { RadarService } from './services/radarService';
import { registerSocketHandlers } from './sockets/registerHandlers';
import { InMemoryStore } from './store/inMemoryStore';
import { RedisStore } from './store/redisStore';
import { IProximityStore } from './store/types';
import { ClientToServerEvents, ServerToClientEvents } from './types';

export interface ProximityServerInstance {
  app: express.Express;
  httpServer: http.Server;
  io: Server<ClientToServerEvents, ServerToClientEvents>;
  store: IProximityStore;
  storeType: 'redis' | 'memory';
  presence: PresenceService;
  radar: RadarService;
  runSweep: () => Promise<SweepOutcome>;
  close: () => Promise<void>;
}

function parseCorsOrigin(raw: string): string | string[] {
  if (!raw || raw === '*') return '*';
  const origins = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (origins.length === 0) return '*';
  return origins.length === 1 ? origins[0] : origins;
}

export function createProximityServer(options?: {
  store?: IProximityStore;
  storeType?: 'redis' | 'memory';
  sweepIntervalMs?: number;
}): ProximityServerInstance {
  const corsOrigin = parseCorsOrigin(CONFIG.CORS_ORIGIN);

  const app = express();
  app.set('trust proxy', 1);
  app.use(cors({ origin: corsOrigin }));
  app.use(express.json());

  let store: IProximityStore;
  let storeType: 'redis' | 'memory';
  if (options?.store) {
    store = options.store;
    storeType = options.storeType ?? (store instanceof RedisStore ? 'redis' : 'memory');
  } else if (CONFIG.REDIS_URL) {
    store = new RedisStore(CONFIG.REDIS_URL);
    storeType = 'redis';
  } else {
    store = new InMemoryStore();
    storeType = 'memory';
  }

  // Always return HTTP 200 so Render health checks never fail during brief Redis reconnects.
  app.get('/health', (_req, res) => {
    const redisStatus = storeType === 'redis' ? (store.getStatus?.() ?? 'unknown') : 'disabled';
    res.status(200).json({
      status: 'ok',
      store: storeType,
      redisStatus,
      h3Resolution: CONFIG.H3_RESOLUTION,
      timestamp: Date.now(),
    });
  });

  const httpServer = http.createServer(app);
  const io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer, {
    cors: { origin: corsOrigin, methods: ['GET', 'POST'] },
  });

  const presence = new PresenceService(store);
  const radar = new RadarService(store, io);

  let pendingSweep = false;
  io.on('connection', () => {
    pendingSweep = true;
  });

  registerSocketHandlers(io, presence, radar);

  const runSweep = async (): Promise<SweepOutcome> => {
    const outcome = await presence.runSweep();

    for (const typingClear of outcome.typingClears) {
      io.to(typingClear.cellId).emit('chat:typing', {
        sessionId: typingClear.sessionId,
        username: typingClear.username,
        isTyping: false,
      });
    }

    for (const endedDm of outcome.endedDms) {
      const room = `dm:${endedDm.dmId}`;
      io.to(endedDm.peerSessionId).emit('dm:ended', {
        dmId: endedDm.dmId,
        reason: endedDm.reason,
        byUsername: endedDm.byUsername,
      });
      const peerSocket = io.sockets.sockets.get(endedDm.peerSessionId);
      if (peerSocket) {
        void peerSocket.leave(room);
      }
    }

    for (const user of outcome.expiredUsers) {
      const socket = io.sockets.sockets.get(user.socketId);
      if (socket) {
        if (user.activeCell) {
          void socket.leave(user.activeCell);
        }
        socket.emit('session:expired');
      }
    }

    if (outcome.changedActiveCells.length > 0) {
      await radar.broadcastRadarForCells(outcome.changedActiveCells);
    }

    return outcome;
  };

  const intervalMs = options?.sweepIntervalMs ?? CONFIG.SWEEP_INTERVAL_MS;
  const sweepTimer = setInterval(() => {
    // Skip sweep tick completely when idle to conserve Upstash free-tier commands.
    if (io.engine.clientsCount === 0 && !pendingSweep) {
      return;
    }

    void runSweep()
      .then((outcome) => {
        if (io.engine.clientsCount === 0 && outcome.expiredUsers.length === 0) {
          pendingSweep = false;
        }
      })
      .catch((err) => {
        console.error('[sweep] failed', err);
      });
  }, intervalMs);
  sweepTimer.unref();

  const close = async (): Promise<void> => {
    clearInterval(sweepTimer);
    await new Promise<void>((resolve) => {
      io.close(() => {
        if (httpServer.listening) {
          httpServer.close(() => resolve());
        } else {
          resolve();
        }
      });
    });
    if (store.close) {
      await store.close();
    }
  };

  return { app, httpServer, io, store, storeType, presence, radar, runSweep, close };
}

if (require.main === module) {
  const server = createProximityServer();
  server.httpServer.listen(CONFIG.PORT, CONFIG.HOST, () => {
    console.log(
      `[proximity-chat] server listening on http://${CONFIG.HOST}:${CONFIG.PORT} ` +
        `(store=${server.storeType}, H3 res ${CONFIG.H3_RESOLUTION})`
    );
  });

  const shutdown = () => {
    console.log('[proximity-chat] shutting down...');
    void server.close().then(() => process.exit(0));
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
