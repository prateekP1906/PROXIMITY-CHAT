export type CompassLabel = 'North' | 'NE' | 'SE' | 'South' | 'SW' | 'NW';

export type LocationSource = 'gps' | 'sim';

export interface NeighborCell {
  cellId: string;
  label: CompassLabel | 'Your Zone';
  count: number;
  isPhysical: boolean;
}

export interface UserSession {
  socketId: string;
  username: string;
  physicalCell: string | null;
  activeCell: string | null;
  isEdgeLocked: boolean;
  pendingPhysicalCell: string | null;
  pendingCellCount: number;
  lastSeenAt: number;
}

export interface ChatMessage {
  id: string;
  cellId: string;
  senderId: string;
  username: string;
  text: string;
  createdAt: number;
}

export interface DmMessage {
  id: string;
  dmId: string;
  senderId: string;
  username: string;
  text: string;
  createdAt: number;
}

export interface DmSession {
  dmId: string;
  participantIds: [string, string];
  messages: DmMessage[];
  createdAt: number;
}

export interface RadarUpdatePayload {
  currentCell: string;
  physicalCell: string;
  isEdgeLocked: boolean;
  currentCount: number;
  activeNeighbors: NeighborCell[];
}

export interface RoomHistoryPayload {
  cellId: string;
  messages: ChatMessage[];
}

export interface UserJoinPayload {
  username: string;
}

export type UserJoinResult =
  | { ok: true; socketId: string; username: string }
  | { ok: false; error: string };

export interface LocationUpdatePayload {
  lat: number;
  lng: number;
  accuracy: number;
  source?: LocationSource;
}

export type LocationUpdateResult =
  | {
      ok: true;
      ignoredAsSpike: boolean;
      pendingHysteresis: boolean;
      pendingReadings?: number;
      requiredReadings?: number;
      roomChanged: boolean;
      snappedBack: boolean;
      currentCell: string;
      physicalCell: string;
      isEdgeLocked: boolean;
      messages?: ChatMessage[];
    }
  | { ok: false; error: string };

export interface RoomShiftPayload {
  targetCellId: string;
}

export type RoomShiftResult =
  | {
      ok: true;
      currentCell: string;
      physicalCell: string;
      isEdgeLocked: boolean;
      messages: ChatMessage[];
    }
  | { ok: false; error: string };

export interface ChatSendPayload {
  text: string;
}

export type ChatSendResult =
  | { ok: true; message: ChatMessage }
  | {
      ok: false;
      error: 'rate_limited' | 'invalid_message' | 'no_room' | 'not_joined' | 'zone_muted';
      retryAfterMs?: number;
      mutedUntil?: number;
      remainingMinutes?: number;
    };

export interface ChatTypingPayload {
  isTyping: boolean;
}

export interface ChatTypingBroadcast {
  sessionId: string;
  username: string;
  isTyping: boolean;
}

export interface ModerationReportPayload {
  targetSessionId: string;
}

export type ModerationReportResult =
  | {
      ok: true;
      reportCount: number;
      threshold: number;
      autoMuted: boolean;
      alreadyReported: boolean;
      remainingMinutes?: number;
    }
  | { ok: false; error: string };

export interface ModerationMutePayload {
  targetSessionId: string;
  muted: boolean;
}

export type ModerationMuteResult =
  | { ok: true }
  | { ok: false; error: string };

export interface WaveSendPayload {
  targetSessionId: string;
}

export type WaveSendResult =
  | { ok: true; status: 'pending' }
  | {
      ok: true;
      status: 'matched';
      dmId: string;
      peerSessionId: string;
      peerUsername: string;
    }
  | { ok: false; error: string };

export interface WaveIgnorePayload {
  fromSessionId: string;
}

export type WaveIgnoreResult =
  | { ok: true }
  | { ok: false; error: string };

export interface WaveIncomingPayload {
  fromSessionId: string;
  fromUsername: string;
}

export interface WaveMatchedPayload {
  dmId: string;
  peerSessionId: string;
  peerUsername: string;
}

export interface DmSendPayload {
  dmId: string;
  text: string;
}

export type DmSendResult =
  | { ok: true; message: DmMessage }
  | {
      ok: false;
      error: 'rate_limited' | 'invalid_message' | 'dm_not_found' | 'not_joined';
      retryAfterMs?: number;
    };

export interface DmTypingPayload {
  dmId: string;
  isTyping: boolean;
}

export interface DmTypingBroadcast {
  dmId: string;
  sessionId: string;
  username: string;
  isTyping: boolean;
}

export interface DmLeavePayload {
  dmId: string;
}

export type DmLeaveResult =
  | { ok: true }
  | { ok: false; error: string };

export interface DmEndedPayload {
  dmId: string;
  reason: 'left' | 'disconnected';
  byUsername: string;
}

export interface ClientToServerEvents {
  'user:join': (payload: UserJoinPayload, ack?: (result: UserJoinResult) => void) => void;
  'user:heartbeat': (ack?: (result: { ok: boolean }) => void) => void;
  'location:update': (
    payload: LocationUpdatePayload,
    ack?: (result: LocationUpdateResult) => void
  ) => void;
  'room:shift': (payload: RoomShiftPayload, ack?: (result: RoomShiftResult) => void) => void;
  'chat:send': (payload: ChatSendPayload, ack?: (result: ChatSendResult) => void) => void;
  'chat:typing': (payload: ChatTypingPayload) => void;
  'moderation:report': (
    payload: ModerationReportPayload,
    ack?: (result: ModerationReportResult) => void
  ) => void;
  'moderation:mute': (
    payload: ModerationMutePayload,
    ack?: (result: ModerationMuteResult) => void
  ) => void;
  'wave:send': (payload: WaveSendPayload, ack?: (result: WaveSendResult) => void) => void;
  'wave:ignore': (payload: WaveIgnorePayload, ack?: (result: WaveIgnoreResult) => void) => void;
  'dm:send': (payload: DmSendPayload, ack?: (result: DmSendResult) => void) => void;
  'dm:typing': (payload: DmTypingPayload) => void;
  'dm:leave': (payload: DmLeavePayload, ack?: (result: DmLeaveResult) => void) => void;
}

export interface ServerToClientEvents {
  'radar:update': (payload: RadarUpdatePayload) => void;
  'room:history': (payload: RoomHistoryPayload) => void;
  'chat:message': (message: ChatMessage) => void;
  'chat:typing': (payload: ChatTypingBroadcast) => void;
  'wave:incoming': (payload: WaveIncomingPayload) => void;
  'wave:matched': (payload: WaveMatchedPayload) => void;
  'dm:message': (message: DmMessage) => void;
  'dm:typing': (payload: DmTypingBroadcast) => void;
  'dm:ended': (payload: DmEndedPayload) => void;
  'session:expired': () => void;
}
