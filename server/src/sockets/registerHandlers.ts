import { Socket } from 'socket.io';
import { PresenceService } from '../services/presenceService';
import { RadarService, TypedIO } from '../services/radarService';
import { ClientToServerEvents, ServerToClientEvents } from '../types';

type TypedSocket = Socket<ClientToServerEvents, ServerToClientEvents>;

function dmRoomName(dmId: string): string {
  return `dm:${dmId}`;
}

function syncSocketRoom(
  socket: TypedSocket,
  previousCell: string | null | undefined,
  nextCell: string
): void {
  if (previousCell && previousCell !== nextCell) {
    void socket.leave(previousCell);
  }
  if (!socket.rooms.has(nextCell)) {
    void socket.join(nextCell);
  }
}

export function registerSocketHandlers(
  io: TypedIO,
  presence: PresenceService,
  radar: RadarService
): void {
  io.on('connection', (socket: TypedSocket) => {
    socket.on('user:join', async (payload, ack) => {
      try {
        const result = await presence.join(socket.id, payload?.username ?? '');
        ack?.(result);
      } catch (err) {
        console.error('[socket] user:join failed', err);
        ack?.({ ok: false, error: 'Internal server error' });
      }
    });

    socket.on('user:heartbeat', async (ack) => {
      try {
        const ok = await presence.heartbeat(socket.id);
        ack?.({ ok });
      } catch (err) {
        console.error('[socket] user:heartbeat failed', err);
        ack?.({ ok: false });
      }
    });

    socket.on('location:update', async (payload, ack) => {
      try {
        const outcome = await presence.updateLocation(socket.id, payload);
        if (!outcome.result.ok) {
          ack?.(outcome.result);
          return;
        }

        if (!outcome.result.ignoredAsSpike && !outcome.result.pendingHysteresis) {
          if (outcome.result.roomChanged && outcome.previousActiveCell && outcome.user) {
            socket.to(outcome.previousActiveCell).emit('chat:typing', {
              sessionId: socket.id,
              username: outcome.user.username,
              isTyping: false,
            });
          }

          syncSocketRoom(socket, outcome.previousActiveCell, outcome.result.currentCell);

          if (outcome.result.roomChanged && outcome.result.messages) {
            socket.emit('room:history', {
              cellId: outcome.result.currentCell,
              messages: outcome.result.messages,
            });
          }

          if (outcome.changedActiveCells.length > 0) {
            await radar.broadcastRadarForCells(outcome.changedActiveCells);
          } else if (outcome.physicalCellChanged && outcome.user) {
            await radar.emitRadarToUser(outcome.user);
          }
        }

        ack?.(outcome.result);
      } catch (err) {
        console.error('[socket] location:update failed', err);
        ack?.({ ok: false, error: 'Internal server error' });
      }
    });

    socket.on('room:shift', async (payload, ack) => {
      try {
        const outcome = await presence.shiftRoom(socket.id, payload?.targetCellId ?? '');
        if (!outcome.result.ok) {
          ack?.(outcome.result);
          return;
        }

        if (
          outcome.previousActiveCell &&
          outcome.previousActiveCell !== outcome.result.currentCell &&
          outcome.username
        ) {
          socket.to(outcome.previousActiveCell).emit('chat:typing', {
            sessionId: socket.id,
            username: outcome.username,
            isTyping: false,
          });
        }

        syncSocketRoom(socket, outcome.previousActiveCell, outcome.result.currentCell);

        socket.emit('room:history', {
          cellId: outcome.result.currentCell,
          messages: outcome.result.messages,
        });

        if (outcome.changedActiveCells.length > 0) {
          await radar.broadcastRadarForCells(outcome.changedActiveCells);
        }

        ack?.(outcome.result);
      } catch (err) {
        console.error('[socket] room:shift failed', err);
        ack?.({ ok: false, error: 'Internal server error' });
      }
    });

    socket.on('chat:send', async (payload, ack) => {
      try {
        const result = await presence.sendMessage(socket.id, payload?.text ?? '');
        if (!result.ok) {
          ack?.(result);
          return;
        }

        // Clear typing status for the sender immediately on message send.
        socket.to(result.message.cellId).emit('chat:typing', {
          sessionId: socket.id,
          username: result.message.username,
          isTyping: false,
        });

        io.to(result.message.cellId).emit('chat:message', result.message);
        ack?.(result);
      } catch (err) {
        console.error('[socket] chat:send failed', err);
        ack?.({ ok: false, error: 'invalid_message' });
      }
    });

    socket.on('chat:typing', async (payload) => {
      try {
        const user = await presence.getActiveUser(socket.id);
        if (!user || !user.activeCell) return;

        socket.to(user.activeCell).emit('chat:typing', {
          sessionId: socket.id,
          username: user.username,
          isTyping: Boolean(payload?.isTyping),
        });
      } catch (err) {
        console.error('[socket] chat:typing failed', err);
      }
    });

    socket.on('moderation:report', async (payload, ack) => {
      try {
        const result = await presence.reportUser(socket.id, payload?.targetSessionId ?? '');
        ack?.(result);
      } catch (err) {
        console.error('[socket] moderation:report failed', err);
        ack?.({ ok: false, error: 'Internal server error' });
      }
    });

    socket.on('moderation:mute', async (payload, ack) => {
      try {
        const result = await presence.setMute(
          socket.id,
          payload?.targetSessionId ?? '',
          Boolean(payload?.muted)
        );
        ack?.(result);
      } catch (err) {
        console.error('[socket] moderation:mute failed', err);
        ack?.({ ok: false, error: 'Internal server error' });
      }
    });

    socket.on('wave:send', async (payload, ack) => {
      try {
        const outcome = await presence.sendWave(socket.id, payload?.targetSessionId ?? '');
        if (!outcome.result.ok) {
          ack?.(outcome.result);
          return;
        }

        if (outcome.notifyIncoming) {
          io.to(outcome.notifyIncoming.targetSocketId).emit('wave:incoming', {
            fromSessionId: outcome.notifyIncoming.fromSessionId,
            fromUsername: outcome.notifyIncoming.fromUsername,
          });
        }

        if (outcome.matched) {
          const { dmSession, sender, target } = outcome.matched;
          const room = dmRoomName(dmSession.dmId);
          const senderSocket = io.sockets.sockets.get(sender.socketId);
          const targetSocket = io.sockets.sockets.get(target.socketId);

          if (senderSocket) void senderSocket.join(room);
          if (targetSocket) void targetSocket.join(room);

          io.to(sender.socketId).emit('wave:matched', {
            dmId: dmSession.dmId,
            peerSessionId: target.socketId,
            peerUsername: target.username,
          });
          io.to(target.socketId).emit('wave:matched', {
            dmId: dmSession.dmId,
            peerSessionId: sender.socketId,
            peerUsername: sender.username,
          });
        }

        ack?.(outcome.result);
      } catch (err) {
        console.error('[socket] wave:send failed', err);
        ack?.({ ok: false, error: 'Internal server error' });
      }
    });

    socket.on('wave:ignore', async (payload, ack) => {
      try {
        const result = await presence.ignoreWave(socket.id, payload?.fromSessionId ?? '');
        ack?.(result);
      } catch (err) {
        console.error('[socket] wave:ignore failed', err);
        ack?.({ ok: false, error: 'Internal server error' });
      }
    });

    socket.on('dm:send', async (payload, ack) => {
      try {
        const result = await presence.sendDmMessage(
          socket.id,
          payload?.dmId ?? '',
          payload?.text ?? ''
        );
        if (!result.ok) {
          ack?.(result);
          return;
        }

        const room = dmRoomName(result.message.dmId);
        socket.to(room).emit('dm:typing', {
          dmId: result.message.dmId,
          sessionId: socket.id,
          username: result.message.username,
          isTyping: false,
        });
        io.to(room).emit('dm:message', result.message);
        ack?.(result);
      } catch (err) {
        console.error('[socket] dm:send failed', err);
        ack?.({ ok: false, error: 'invalid_message' });
      }
    });

    socket.on('dm:typing', async (payload) => {
      try {
        const dmId = payload?.dmId ?? '';
        const validated = await presence.getValidatedDmForTyping(socket.id, dmId);
        if (!validated) return;

        socket.to(dmRoomName(dmId)).emit('dm:typing', {
          dmId,
          sessionId: socket.id,
          username: validated.user.username,
          isTyping: Boolean(payload?.isTyping),
        });
      } catch (err) {
        console.error('[socket] dm:typing failed', err);
      }
    });

    socket.on('dm:leave', async (payload, ack) => {
      try {
        const ended = await presence.leaveDm(socket.id, payload?.dmId ?? '');
        if (!ended) {
          ack?.({ ok: false, error: 'DM session not found' });
          return;
        }

        const room = dmRoomName(ended.dmId);
        io.to(ended.peerSessionId).emit('dm:ended', {
          dmId: ended.dmId,
          reason: ended.reason,
          byUsername: ended.byUsername,
        });

        for (const id of ended.participantIds) {
          const participantSocket = io.sockets.sockets.get(id);
          if (participantSocket) {
            void participantSocket.leave(room);
          }
        }

        ack?.({ ok: true });
      } catch (err) {
        console.error('[socket] dm:leave failed', err);
        ack?.({ ok: false, error: 'Internal server error' });
      }
    });

    socket.on('disconnect', async () => {
      try {
        const outcome = await presence.disconnect(socket.id);

        if (outcome.typingClear) {
          socket.to(outcome.typingClear.cellId).emit('chat:typing', {
            sessionId: outcome.typingClear.sessionId,
            username: outcome.typingClear.username,
            isTyping: false,
          });
        }

        if (outcome.endedDm) {
          const room = dmRoomName(outcome.endedDm.dmId);
          io.to(outcome.endedDm.peerSessionId).emit('dm:ended', {
            dmId: outcome.endedDm.dmId,
            reason: outcome.endedDm.reason,
            byUsername: outcome.endedDm.byUsername,
          });
          const peerSocket = io.sockets.sockets.get(outcome.endedDm.peerSessionId);
          if (peerSocket) {
            void peerSocket.leave(room);
          }
        }

        if (outcome.changedActiveCells.length > 0) {
          await radar.broadcastRadarForCells(outcome.changedActiveCells);
        }
      } catch (err) {
        console.error('[socket] disconnect cleanup failed', err);
      }
    });
  });
}
