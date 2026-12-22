import { io, type Socket } from 'socket.io-client';
import { SERVER_URL } from '../config';
import type { ClientToServerEvents, ServerToClientEvents } from '../types';

export type ProximitySocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export function createProximitySocket(): ProximitySocket {
  return io(SERVER_URL, {
    autoConnect: false,
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1_000,
    reconnectionDelayMax: 5_000,
    timeout: 20_000,
  });
}
