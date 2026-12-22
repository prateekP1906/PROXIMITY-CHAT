import * as Location from 'expo-location';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DmView } from '../components/DmView';
import { GpsSimDrawer } from '../components/GpsSimDrawer';
import { MessageBubble } from '../components/MessageBubble';
import { MutedUsersModal, type MutedUserEntry } from '../components/MutedUsersModal';
import { RadarBar } from '../components/RadarBar';
import { UserActionSheet } from '../components/UserActionSheet';
import { WaveBanner } from '../components/WaveBanner';
import {
  CHAT_COOLDOWN_MS,
  COLD_START_BANNER_MS,
  DM_COOLDOWN_MS,
  HEARTBEAT_INTERVAL_MS,
  ICEBREAKER_IDLE_MS,
  ICEBREAKER_PROMPTS,
  MAX_MESSAGE_LENGTH,
  MESSAGE_GROUP_WINDOW_MS,
  SERVER_URL,
  TYPING_IDLE_MS,
  TYPING_SAFETY_CLEAR_MS,
  TYPING_THROTTLE_MS,
} from '../config';
import { createProximitySocket, type ProximitySocket } from '../services/socket';
import { colors } from '../theme/colors';
import type {
  ChatMessage,
  ChatTypingBroadcast,
  Coords,
  DmEndedPayload,
  DmMessage,
  DmTypingBroadcast,
  LocationSource,
  RadarUpdatePayload,
  WaveIncomingPayload,
  WaveMatchedPayload,
} from '../types';
import { type CardinalDirection, offsetCoords } from '../utils/geo';
import { hapticWaveMatched, hapticWaveSent, hapticZoneShift } from '../utils/haptics';

interface ZoneChatScreenProps {
  username: string;
  initialCoords: Coords;
  initialSource: LocationSource;
  onLeave: () => void;
}

type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting';

interface ActiveDmState {
  dmId: string;
  peerSessionId: string;
  peerUsername: string;
  endedNotice: string | null;
}

interface SelectedUserState {
  sessionId: string;
  username: string;
}

function formatTypingLabel(names: string[]): string | null {
  if (names.length === 0) return null;
  if (names.length === 1) return `${names[0]} is typing...`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing...`;
  return `${names.length} people are typing...`;
}

export function ZoneChatScreen({
  username,
  initialCoords,
  initialSource,
  onLeave,
}: ZoneChatScreenProps) {
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('connecting');
  const [showWakeBanner, setShowWakeBanner] = useState(false);
  const [socketId, setSocketId] = useState<string | null>(null);
  const [coords, setCoords] = useState<Coords>(initialCoords);
  const [locationSource, setLocationSource] = useState<LocationSource>(initialSource);
  const [radar, setRadar] = useState<RadarUpdatePayload | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [simOpen, setSimOpen] = useState(initialSource === 'demo');
  const [simStatus, setSimStatus] = useState<string | null>(null);
  const [gpsBusy, setGpsBusy] = useState(false);
  const [shiftingCellId, setShiftingCellId] = useState<string | null>(null);
  const [composerNotice, setComposerNotice] = useState<string | null>(null);
  const [cooldownActive, setCooldownActive] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Safety & moderation state
  const [mutedUsers, setMutedUsers] = useState<Record<string, string>>({});
  const [mutedModalOpen, setMutedModalOpen] = useState(false);
  const [reportedUsers, setReportedUsers] = useState<string[]>([]);
  const [selectedUser, setSelectedUser] = useState<SelectedUserState | null>(null);

  // Typing indicators
  const [typingUsers, setTypingUsers] = useState<Record<string, string>>({});

  // Mutual Wave & ephemeral 1-on-1 DM state
  const [incomingWaves, setIncomingWaves] = useState<WaveIncomingPayload[]>([]);
  const [sentWaves, setSentWaves] = useState<string[]>([]);
  const [activeDm, setActiveDm] = useState<ActiveDmState | null>(null);
  const [dmMessages, setDmMessages] = useState<DmMessage[]>([]);
  const [dmDraft, setDmDraft] = useState('');
  const [dmCooldownActive, setDmCooldownActive] = useState(false);
  const [peerDmTyping, setPeerDmTyping] = useState(false);
  const [activeView, setActiveView] = useState<'zone' | 'dm'>('zone');
  const [unreadZone, setUnreadZone] = useState(false);
  const [unreadDm, setUnreadDm] = useState(false);

  const socketRef = useRef<ProximitySocket | null>(null);
  const flatListRef = useRef<FlatList<ChatMessage> | null>(null);
  const coordsRef = useRef<Coords>(initialCoords);
  const sourceRef = useRef<LocationSource>(initialSource);
  const usernameRef = useRef(username);
  const socketIdRef = useRef<string | null>(null);
  const edgeLockedCellRef = useRef<string | null>(null);
  const currentCellRef = useRef<string | null>(null);
  const mutedUsersRef = useRef<Record<string, string>>({});
  const activeDmRef = useRef<ActiveDmState | null>(null);
  const activeViewRef = useRef<'zone' | 'dm'>('zone');

  const cooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dmCooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const zoneTypingIdleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const zoneTypingLastEmitRef = useRef<number>(0);
  const zoneIsTypingRef = useRef<boolean>(false);
  const dmTypingIdleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dmTypingLastEmitRef = useRef<number>(0);
  const dmIsTypingRef = useRef<boolean>(false);
  const remoteTypingTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const peerDmTypingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    usernameRef.current = username;
  }, [username]);

  useEffect(() => {
    coordsRef.current = coords;
  }, [coords]);

  useEffect(() => {
    sourceRef.current = locationSource;
  }, [locationSource]);

  useEffect(() => {
    socketIdRef.current = socketId;
  }, [socketId]);

  useEffect(() => {
    mutedUsersRef.current = mutedUsers;
  }, [mutedUsers]);

  useEffect(() => {
    activeDmRef.current = activeDm;
  }, [activeDm]);

  useEffect(() => {
    activeViewRef.current = activeView;
  }, [activeView]);

  // Periodically tick clock so idle rooms naturally reveal icebreakers after 15 minutes.
  useEffect(() => {
    const timer = setInterval(() => {
      if (mountedRef.current) {
        setNowTick(Date.now());
      }
    }, 30_000);
    return () => clearInterval(timer);
  }, []);

  // Show a friendly cold-start notice if connecting/reconnecting takes >4 seconds.
  useEffect(() => {
    if (connectionStatus === 'connected') {
      setShowWakeBanner(false);
      return;
    }

    const timer = setTimeout(() => {
      if (mountedRef.current) {
        setShowWakeBanner(true);
      }
    }, COLD_START_BANNER_MS);

    return () => clearTimeout(timer);
  }, [connectionStatus]);

  const showNotice = useCallback((text: string, durationMs = 2_600) => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
    }
    setComposerNotice(text);
    noticeTimerRef.current = setTimeout(() => {
      if (mountedRef.current) {
        setComposerNotice(null);
      }
    }, durationMs);
  }, []);

  const startCooldown = useCallback((ms = CHAT_COOLDOWN_MS) => {
    if (cooldownTimerRef.current) clearTimeout(cooldownTimerRef.current);
    setCooldownActive(true);
    cooldownTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setCooldownActive(false);
    }, ms);
  }, []);

  const startDmCooldown = useCallback((ms = DM_COOLDOWN_MS) => {
    if (dmCooldownTimerRef.current) clearTimeout(dmCooldownTimerRef.current);
    setDmCooldownActive(true);
    dmCooldownTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setDmCooldownActive(false);
    }, ms);
  }, []);

  const clearAllRemoteTyping = useCallback(() => {
    for (const timer of remoteTypingTimersRef.current.values()) {
      clearTimeout(timer);
    }
    remoteTypingTimersRef.current.clear();
    setTypingUsers({});
  }, []);

  const clearZoneRoomTransientState = useCallback(() => {
    clearAllRemoteTyping();
    setIncomingWaves([]);
    setSentWaves([]);
    setReportedUsers([]);
  }, [clearAllRemoteTyping]);

  const stopZoneTyping = useCallback(() => {
    if (zoneTypingIdleRef.current) {
      clearTimeout(zoneTypingIdleRef.current);
      zoneTypingIdleRef.current = null;
    }
    if (zoneIsTypingRef.current) {
      zoneIsTypingRef.current = false;
      zoneTypingLastEmitRef.current = 0;
      if (socketRef.current?.connected) {
        socketRef.current.emit('chat:typing', { isTyping: false });
      }
    }
  }, []);

  const stopDmTyping = useCallback(() => {
    if (dmTypingIdleRef.current) {
      clearTimeout(dmTypingIdleRef.current);
      dmTypingIdleRef.current = null;
    }
    const dm = activeDmRef.current;
    if (dmIsTypingRef.current && dm && !dm.endedNotice) {
      dmIsTypingRef.current = false;
      dmTypingLastEmitRef.current = 0;
      if (socketRef.current?.connected) {
        socketRef.current.emit('dm:typing', { dmId: dm.dmId, isTyping: false });
      }
    } else {
      dmIsTypingRef.current = false;
    }
  }, []);

  const replaceMessages = useCallback((next: ChatMessage[]) => {
    setMessages(next);
    setNowTick(Date.now());
  }, []);

  const wireSource = (src: LocationSource): 'gps' | 'sim' => (src === 'gps' ? 'gps' : 'sim');

  const emitLocation = useCallback(
    (
      socket: ProximitySocket,
      nextCoords: Coords,
      src: LocationSource,
      preserveEdgeLock = true
    ) => {
      socket.emit(
        'location:update',
        {
          lat: nextCoords.lat,
          lng: nextCoords.lng,
          accuracy: nextCoords.accuracy,
          source: wireSource(src),
        },
        (res) => {
          if (!mountedRef.current || !res.ok) return;

          if (res.ignoredAsSpike || res.pendingHysteresis) {
            return;
          }

          if (res.snappedBack) {
            edgeLockedCellRef.current = null;
            showNotice('Moved out of range — returned to your zone');
          } else if (preserveEdgeLock && res.isEdgeLocked) {
            edgeLockedCellRef.current = res.currentCell;
          } else if (!res.isEdgeLocked) {
            edgeLockedCellRef.current = null;
          }

          if (res.roomChanged) {
            const cellChanged = currentCellRef.current !== res.currentCell;
            currentCellRef.current = res.currentCell;
            if (cellChanged) {
              clearZoneRoomTransientState();
            }
            if (res.messages) {
              replaceMessages(res.messages);
            }
          }
        }
      );
    },
    [clearZoneRoomTransientState, replaceMessages, showNotice]
  );

  // Re-joins user + pushes latest real/demo/sim location (and active edge-lock room if still valid).
  const syncSession = useCallback(
    (socket: ProximitySocket) => {
      const targetEdgeLock = edgeLockedCellRef.current;

      socket.emit('user:join', { username: usernameRef.current }, (joinRes) => {
        if (!mountedRef.current || !joinRes.ok) return;
        setSocketId(joinRes.socketId);

        // Re-sync local mute list for wave guards if still relevant?
        // Note: session IDs change after reconnect; clear stale session-keyed remote typing.
        clearAllRemoteTyping();

        socket.emit(
          'location:update',
          {
            lat: coordsRef.current.lat,
            lng: coordsRef.current.lng,
            accuracy: coordsRef.current.accuracy,
            source: wireSource(sourceRef.current),
          },
          (locRes) => {
            if (!mountedRef.current || !locRes.ok) return;

            if (targetEdgeLock && targetEdgeLock !== locRes.physicalCell) {
              socket.emit('room:shift', { targetCellId: targetEdgeLock }, (shiftRes) => {
                if (!mountedRef.current) return;
                if (shiftRes.ok) {
                  edgeLockedCellRef.current = shiftRes.currentCell;
                  currentCellRef.current = shiftRes.currentCell;
                  replaceMessages(shiftRes.messages);
                } else {
                  edgeLockedCellRef.current = null;
                  currentCellRef.current = locRes.currentCell;
                  if (locRes.messages) {
                    replaceMessages(locRes.messages);
                  }
                }
              });
              return;
            }

            edgeLockedCellRef.current = locRes.isEdgeLocked ? locRes.currentCell : null;
            currentCellRef.current = locRes.currentCell;
            if (locRes.messages) {
              replaceMessages(locRes.messages);
            }
          }
        );
      });
    },
    [clearAllRemoteTyping, replaceMessages]
  );

  // Socket.io lifecycle + automatic reconnect rejoin + heartbeat
  useEffect(() => {
    mountedRef.current = true;
    const socket = createProximitySocket();
    socketRef.current = socket;

    const handleConnect = () => {
      if (!mountedRef.current) return;
      setConnectionStatus('connected');
      setSocketId(socket.id ?? null);
      syncSession(socket);
    };

    const handleDisconnect = () => {
      if (!mountedRef.current) return;
      setConnectionStatus('reconnecting');
      clearAllRemoteTyping();
      setPeerDmTyping(false);

      // Ephemeral DMs are wiped immediately on disconnect.
      setActiveDm((prev) =>
        prev && !prev.endedNotice
          ? { ...prev, endedNotice: '1-on-1 ended after disconnect.' }
          : prev
      );
    };

    const handleConnectError = () => {
      if (!mountedRef.current) return;
      setConnectionStatus('reconnecting');
    };

    const handleRadarUpdate = (payload: RadarUpdatePayload) => {
      if (!mountedRef.current) return;
      setRadar(payload);
      edgeLockedCellRef.current = payload.isEdgeLocked ? payload.currentCell : null;
      currentCellRef.current = payload.currentCell;
    };

    const handleRoomHistory = (payload: { cellId: string; messages: ChatMessage[] }) => {
      if (!mountedRef.current) return;
      if (currentCellRef.current !== payload.cellId) {
        currentCellRef.current = payload.cellId;
        clearZoneRoomTransientState();
      }
      replaceMessages(payload.messages);
    };

    const handleChatMessage = (message: ChatMessage) => {
      if (!mountedRef.current) return;
      setMessages((prev) => {
        if (prev.some((m) => m.id === message.id)) {
          return prev;
        }
        return [...prev, message];
      });
      setNowTick(Date.now());
      if (
        activeViewRef.current === 'dm' &&
        message.senderId !== socketIdRef.current &&
        !mutedUsersRef.current[message.senderId]
      ) {
        setUnreadZone(true);
      }
    };

    const handleChatTyping = (payload: ChatTypingBroadcast) => {
      if (!mountedRef.current) return;
      if (payload.sessionId === socketIdRef.current) return;
      if (mutedUsersRef.current[payload.sessionId]) return;

      const existingTimer = remoteTypingTimersRef.current.get(payload.sessionId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        remoteTypingTimersRef.current.delete(payload.sessionId);
      }

      if (!payload.isTyping) {
        setTypingUsers((prev) => {
          if (!(payload.sessionId in prev)) return prev;
          const next = { ...prev };
          delete next[payload.sessionId];
          return next;
        });
        return;
      }

      setTypingUsers((prev) => ({
        ...prev,
        [payload.sessionId]: payload.username,
      }));

      // Safety auto-clear in case an isTyping:false event is lost on mobile networks.
      const timer = setTimeout(() => {
        remoteTypingTimersRef.current.delete(payload.sessionId);
        if (!mountedRef.current) return;
        setTypingUsers((prev) => {
          if (!(payload.sessionId in prev)) return prev;
          const next = { ...prev };
          delete next[payload.sessionId];
          return next;
        });
      }, TYPING_SAFETY_CLEAR_MS);
      remoteTypingTimersRef.current.set(payload.sessionId, timer);
    };

    const handleWaveIncoming = (payload: WaveIncomingPayload) => {
      if (!mountedRef.current) return;
      if (mutedUsersRef.current[payload.fromSessionId]) return;
      if (activeDmRef.current && !activeDmRef.current.endedNotice) return;

      setIncomingWaves((prev) => {
        if (prev.some((w) => w.fromSessionId === payload.fromSessionId)) {
          return prev;
        }
        return [...prev, payload];
      });
    };

    const handleWaveMatched = (payload: WaveMatchedPayload) => {
      if (!mountedRef.current) return;
      void hapticWaveMatched();
      stopZoneTyping();
      setIncomingWaves([]);
      setSentWaves([]);
      setActiveDm({
        dmId: payload.dmId,
        peerSessionId: payload.peerSessionId,
        peerUsername: payload.peerUsername,
        endedNotice: null,
      });
      setDmMessages([]);
      setDmDraft('');
      setPeerDmTyping(false);
      setUnreadDm(false);
      setActiveView('dm');
    };

    const handleDmMessage = (message: DmMessage) => {
      if (!mountedRef.current) return;
      if (activeDmRef.current?.dmId !== message.dmId) return;

      setDmMessages((prev) => {
        if (prev.some((m) => m.id === message.id)) {
          return prev;
        }
        return [...prev, message];
      });
      if (activeViewRef.current === 'zone' && message.senderId !== socketIdRef.current) {
        setUnreadDm(true);
      }
    };

    const handleDmTyping = (payload: DmTypingBroadcast) => {
      if (!mountedRef.current) return;
      if (activeDmRef.current?.dmId !== payload.dmId) return;
      if (payload.sessionId === socketIdRef.current) return;

      if (peerDmTypingTimerRef.current) {
        clearTimeout(peerDmTypingTimerRef.current);
        peerDmTypingTimerRef.current = null;
      }

      if (!payload.isTyping) {
        setPeerDmTyping(false);
        return;
      }

      setPeerDmTyping(true);
      peerDmTypingTimerRef.current = setTimeout(() => {
        peerDmTypingTimerRef.current = null;
        if (mountedRef.current) setPeerDmTyping(false);
      }, TYPING_SAFETY_CLEAR_MS);
    };

    const handleDmEnded = (payload: DmEndedPayload) => {
      if (!mountedRef.current) return;
      if (activeDmRef.current?.dmId !== payload.dmId) return;

      if (peerDmTypingTimerRef.current) {
        clearTimeout(peerDmTypingTimerRef.current);
        peerDmTypingTimerRef.current = null;
      }
      setPeerDmTyping(false);
      setDmDraft('');
      const notice =
        payload.reason === 'left'
          ? `${payload.byUsername} ended the 1-on-1 chat.`
          : `${payload.byUsername} disconnected — messages cleared.`;
      setActiveDm((prev) => (prev ? { ...prev, endedNotice: notice } : prev));
    };

    const handleSessionExpired = () => {
      if (!mountedRef.current || !socket.connected) return;
      syncSession(socket);
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    socket.on('radar:update', handleRadarUpdate);
    socket.on('room:history', handleRoomHistory);
    socket.on('chat:message', handleChatMessage);
    socket.on('chat:typing', handleChatTyping);
    socket.on('wave:incoming', handleWaveIncoming);
    socket.on('wave:matched', handleWaveMatched);
    socket.on('dm:message', handleDmMessage);
    socket.on('dm:typing', handleDmTyping);
    socket.on('dm:ended', handleDmEnded);
    socket.on('session:expired', handleSessionExpired);

    socket.connect();

    const heartbeatTimer = setInterval(() => {
      if (socket.connected) {
        socket.emit('user:heartbeat');
      }
    }, HEARTBEAT_INTERVAL_MS);

    return () => {
      mountedRef.current = false;
      clearInterval(heartbeatTimer);
      if (cooldownTimerRef.current) clearTimeout(cooldownTimerRef.current);
      if (dmCooldownTimerRef.current) clearTimeout(dmCooldownTimerRef.current);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      if (zoneTypingIdleRef.current) clearTimeout(zoneTypingIdleRef.current);
      if (dmTypingIdleRef.current) clearTimeout(dmTypingIdleRef.current);
      if (peerDmTypingTimerRef.current) clearTimeout(peerDmTypingTimerRef.current);
      for (const timer of remoteTypingTimersRef.current.values()) {
        clearTimeout(timer);
      }
      remoteTypingTimersRef.current.clear();

      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleConnectError);
      socket.off('radar:update', handleRadarUpdate);
      socket.off('room:history', handleRoomHistory);
      socket.off('chat:message', handleChatMessage);
      socket.off('chat:typing', handleChatTyping);
      socket.off('wave:incoming', handleWaveIncoming);
      socket.off('wave:matched', handleWaveMatched);
      socket.off('dm:message', handleDmMessage);
      socket.off('dm:typing', handleDmTyping);
      socket.off('dm:ended', handleDmEnded);
      socket.off('session:expired', handleSessionExpired);
      socket.disconnect();
      socketRef.current = null;
    };
  }, [clearAllRemoteTyping, clearZoneRoomTransientState, replaceMessages, stopZoneTyping, syncSession]);

  // Real GPS watcher — paused automatically whenever in 'demo' or 'sim' mode.
  useEffect(() => {
    if (locationSource !== 'gps') return;

    let cancelled = false;
    let subscription: Location.LocationSubscription | null = null;

    const startWatcher = async () => {
      try {
        const perm = await Location.getForegroundPermissionsAsync();
        if (cancelled || perm.status !== 'granted') return;

        subscription = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.Balanced,
            timeInterval: 5_000,
            distanceInterval: 8,
          },
          (position) => {
            if (cancelled || sourceRef.current !== 'gps') return;
            const nextCoords: Coords = {
              lat: position.coords.latitude,
              lng: position.coords.longitude,
              accuracy: position.coords.accuracy ?? 25,
            };
            coordsRef.current = nextCoords;
            setCoords(nextCoords);
            if (socketRef.current?.connected) {
              emitLocation(socketRef.current, nextCoords, 'gps');
            }
          }
        );
      } catch {
        // Keep last valid fix; user can toggle Sim or retry Real GPS from drawer.
      }
    };

    void startWatcher();

    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, [emitLocation, locationSource]);

  const handleLeave = () => {
    stopZoneTyping();
    stopDmTyping();
    const dm = activeDmRef.current;
    if (dm && !dm.endedNotice && socketRef.current?.connected) {
      socketRef.current.emit('dm:leave', { dmId: dm.dmId });
    }
    onLeave();
  };

  const handleShiftRoom = (targetCellId: string) => {
    const socket = socketRef.current;
    if (!socket || !socket.connected) {
      showNotice('Reconnecting — try shifting in a moment');
      return;
    }

    stopZoneTyping();
    setShiftingCellId(targetCellId);
    socket.emit('room:shift', { targetCellId }, (res) => {
      if (!mountedRef.current) return;
      setShiftingCellId(null);

      if (!res.ok) {
        showNotice(res.error);
        return;
      }

      void hapticZoneShift();
      const changed = currentCellRef.current !== res.currentCell;
      edgeLockedCellRef.current = res.isEdgeLocked ? res.currentCell : null;
      currentCellRef.current = res.currentCell;
      if (changed) {
        clearZoneRoomTransientState();
      }
      replaceMessages(res.messages);
    });
  };

  const handleSimStep = (direction: CardinalDirection) => {
    const nextCoords = offsetCoords(coordsRef.current, direction);
    coordsRef.current = nextCoords;
    sourceRef.current = 'sim';
    setCoords(nextCoords);
    setLocationSource('sim');
    setSimStatus(null);

    if (socketRef.current?.connected) {
      emitLocation(socketRef.current, nextCoords, 'sim');
    }
  };

  const handleUseRealGps = async () => {
    setGpsBusy(true);
    setSimStatus(null);

    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (!mountedRef.current) return;

      if (perm.status !== 'granted') {
        setGpsBusy(false);
        setSimStatus('Location permission denied — staying on simulated coordinates.');
        return;
      }

      const position = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      if (!mountedRef.current) return;

      const nextCoords: Coords = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracy: position.coords.accuracy ?? 25,
      };
      coordsRef.current = nextCoords;
      sourceRef.current = 'gps';
      setCoords(nextCoords);
      setLocationSource('gps');
      setGpsBusy(false);

      if (socketRef.current?.connected) {
        emitLocation(socketRef.current, nextCoords, 'sim');
      }
    } catch {
      if (!mountedRef.current) return;
      setGpsBusy(false);
      setSimStatus('Could not acquire real GPS fix.');
    }
  };

  const handleZoneDraftChange = (text: string) => {
    setDraft(text);
    const socket = socketRef.current;
    if (!socket || !socket.connected) return;

    if (text.trim().length === 0) {
      stopZoneTyping();
      return;
    }

    const now = Date.now();
    if (!zoneIsTypingRef.current || now - zoneTypingLastEmitRef.current >= TYPING_THROTTLE_MS) {
      zoneIsTypingRef.current = true;
      zoneTypingLastEmitRef.current = now;
      socket.emit('chat:typing', { isTyping: true });
    }

    if (zoneTypingIdleRef.current) clearTimeout(zoneTypingIdleRef.current);
    zoneTypingIdleRef.current = setTimeout(() => {
      stopZoneTyping();
    }, TYPING_IDLE_MS);
  };

  const sendZoneText = useCallback(
    (rawText: string, clearDraft: boolean) => {
      const text = rawText.trim();
      if (!text) return;

      const socket = socketRef.current;
      if (!socket || !socket.connected) {
        showNotice('Reconnecting to server...');
        return;
      }

      if (cooldownActive) {
        showNotice('Easy there — wait a moment before sending again');
        return;
      }

      stopZoneTyping();
      if (clearDraft) {
        setDraft('');
      }

      socket.emit('chat:send', { text }, (res) => {
        if (!mountedRef.current) return;
        if (!res.ok) {
          if (clearDraft) {
            setDraft((prev) => prev || text);
          }
          if (res.error === 'rate_limited') {
            const secs = ((res.retryAfterMs ?? CHAT_COOLDOWN_MS) / 1_000).toFixed(1);
            showNotice(`Slow down — wait ${secs}s`);
            startCooldown(res.retryAfterMs ?? CHAT_COOLDOWN_MS);
          } else if (res.error === 'zone_muted') {
            const mins = res.remainingMinutes ?? 15;
            showNotice(`You are muted in this zone (${mins}m left)`, 3_500);
          } else {
            showNotice('Could not send message');
          }
          return;
        }
        startCooldown(CHAT_COOLDOWN_MS);
      });
    },
    [cooldownActive, showNotice, startCooldown, stopZoneTyping]
  );

  const handleSend = () => {
    sendZoneText(draft, true);
  };

  // --- Moderation & Wave actions ---

  const handleToggleMute = (sessionId: string, targetUsername: string) => {
    const currentlyMuted = Boolean(mutedUsers[sessionId]);
    const nextMuted = !currentlyMuted;

    setMutedUsers((prev) => {
      const next = { ...prev };
      if (nextMuted) {
        next[sessionId] = targetUsername;
      } else {
        delete next[sessionId];
      }
      return next;
    });

    if (nextMuted) {
      setTypingUsers((prev) => {
        if (!(sessionId in prev)) return prev;
        const next = { ...prev };
        delete next[sessionId];
        return next;
      });
      setIncomingWaves((prev) => prev.filter((w) => w.fromSessionId !== sessionId));
      setSentWaves((prev) => prev.filter((id) => id !== sessionId));
      showNotice(`Muted ${targetUsername} locally`);
    } else {
      showNotice(`Unmuted ${targetUsername}`);
    }

    if (socketRef.current?.connected) {
      socketRef.current.emit('moderation:mute', { targetSessionId: sessionId, muted: nextMuted });
    }

    setSelectedUser(null);
  };

  const handleUnmuteFromModal = (sessionId: string) => {
    const targetUsername = mutedUsers[sessionId];
    if (!targetUsername) return;
    handleToggleMute(sessionId, targetUsername);
  };

  const handleReportUser = (sessionId: string, targetUsername: string) => {
    const socket = socketRef.current;
    if (!socket || !socket.connected) {
      showNotice('Reconnecting — try reporting in a moment');
      return;
    }

    setSelectedUser(null);
    socket.emit('moderation:report', { targetSessionId: sessionId }, (res) => {
      if (!mountedRef.current) return;
      if (!res.ok) {
        showNotice(res.error);
        return;
      }

      setReportedUsers((prev) => (prev.includes(sessionId) ? prev : [...prev, sessionId]));
      setIncomingWaves((prev) => prev.filter((w) => w.fromSessionId !== sessionId));
      setSentWaves((prev) => prev.filter((id) => id !== sessionId));

      if (res.autoMuted) {
        showNotice(
          `${targetUsername} auto-muted in this zone (${res.remainingMinutes ?? 15}m)`,
          3_500
        );
      } else if (res.alreadyReported) {
        showNotice(`Already reported ${targetUsername} (${res.reportCount}/${res.threshold})`);
      } else {
        showNotice(`Reported ${targetUsername} (${res.reportCount}/${res.threshold})`);
      }
    });
  };

  const handleSendWave = (sessionId: string, targetUsername: string) => {
    const socket = socketRef.current;
    if (!socket || !socket.connected) {
      showNotice('Reconnecting — try waving in a moment');
      return;
    }

    setSelectedUser(null);
    socket.emit('wave:send', { targetSessionId: sessionId }, (res) => {
      if (!mountedRef.current) return;
      if (!res.ok) {
        showNotice(res.error);
        return;
      }

      if (res.status === 'pending') {
        void hapticWaveSent();
        setSentWaves((prev) => (prev.includes(sessionId) ? prev : [...prev, sessionId]));
        showNotice(`Waved at ${targetUsername} 👋`);
      }
      // When status === 'matched', the server also emits 'wave:matched' which opens the DM view.
    });
  };

  const handleIgnoreWave = (fromSessionId: string) => {
    setIncomingWaves((prev) => prev.filter((w) => w.fromSessionId !== fromSessionId));
    if (socketRef.current?.connected) {
      socketRef.current.emit('wave:ignore', { fromSessionId });
    }
  };

  // --- DM handlers ---

  const handleDmDraftChange = (text: string) => {
    setDmDraft(text);
    const socket = socketRef.current;
    const dm = activeDmRef.current;
    if (!socket || !socket.connected || !dm || dm.endedNotice) return;

    if (text.trim().length === 0) {
      stopDmTyping();
      return;
    }

    const now = Date.now();
    if (!dmIsTypingRef.current || now - dmTypingLastEmitRef.current >= TYPING_THROTTLE_MS) {
      dmIsTypingRef.current = true;
      dmTypingLastEmitRef.current = now;
      socket.emit('dm:typing', { dmId: dm.dmId, isTyping: true });
    }

    if (dmTypingIdleRef.current) clearTimeout(dmTypingIdleRef.current);
    dmTypingIdleRef.current = setTimeout(() => {
      stopDmTyping();
    }, TYPING_IDLE_MS);
  };

  const handleSendDm = () => {
    const text = dmDraft.trim();
    const dm = activeDmRef.current;
    if (!text || !dm || dm.endedNotice) return;

    const socket = socketRef.current;
    if (!socket || !socket.connected) {
      showNotice('Reconnecting to server...');
      return;
    }

    if (dmCooldownActive) {
      return;
    }

    stopDmTyping();
    setDmDraft('');
    socket.emit('dm:send', { dmId: dm.dmId, text }, (res) => {
      if (!mountedRef.current) return;
      if (!res.ok) {
        if (res.error === 'rate_limited') {
          setDmDraft((prev) => prev || text);
          startDmCooldown(res.retryAfterMs ?? DM_COOLDOWN_MS);
        } else if (res.error === 'dm_not_found') {
          setActiveDm((prev) =>
            prev ? { ...prev, endedNotice: 'This 1-on-1 chat has ended.' } : prev
          );
        }
        return;
      }
      startDmCooldown(DM_COOLDOWN_MS);
    });
  };

  const clearDmAndReturn = () => {
    stopDmTyping();
    if (peerDmTypingTimerRef.current) {
      clearTimeout(peerDmTypingTimerRef.current);
      peerDmTypingTimerRef.current = null;
    }
    setActiveDm(null);
    setDmMessages([]);
    setDmDraft('');
    setPeerDmTyping(false);
    setUnreadDm(false);
    setUnreadZone(false);
    setActiveView('zone');
  };

  const handleEndDm = () => {
    const dm = activeDmRef.current;
    if (dm && !dm.endedNotice && socketRef.current?.connected) {
      socketRef.current.emit('dm:leave', { dmId: dm.dmId });
    }
    clearDmAndReturn();
  };

  const switchToZone = () => {
    setActiveView('zone');
    setUnreadZone(false);
  };

  const switchToDm = () => {
    setActiveView('dm');
    setUnreadDm(false);
  };

  // --- Derived view state ---

  const visibleMessages = useMemo(
    () => messages.filter((m) => !mutedUsers[m.senderId]),
    [messages, mutedUsers]
  );

  const mutedList: MutedUserEntry[] = useMemo(
    () => Object.entries(mutedUsers).map(([sessionId, name]) => ({ sessionId, username: name })),
    [mutedUsers]
  );

  const typingLabel = useMemo(() => {
    const names = Object.entries(typingUsers)
      .filter(([id]) => id !== socketId && !mutedUsers[id])
      .map(([, name]) => name);
    return formatTypingLabel(names);
  }, [mutedUsers, socketId, typingUsers]);

  const showIcebreakers = useMemo(() => {
    if (visibleMessages.length === 0) return true;
    const last = visibleMessages[visibleMessages.length - 1];
    return nowTick - last.createdAt > ICEBREAKER_IDLE_MS;
  }, [nowTick, visibleMessages]);

  const topIncomingWave =
    !activeDm || activeDm.endedNotice ? incomingWaves[0] ?? null : null;

  const selectedWaveState = useMemo(() => {
    if (!selectedUser) return 'idle' as const;
    if (activeDm && !activeDm.endedNotice) return 'in_dm' as const;
    if (incomingWaves.some((w) => w.fromSessionId === selectedUser.sessionId)) {
      return 'incoming' as const;
    }
    if (sentWaves.includes(selectedUser.sessionId)) {
      return 'sent' as const;
    }
    return 'idle' as const;
  }, [activeDm, incomingWaves, selectedUser, sentWaves]);

  const currentCount = radar?.currentCount ?? 1;
  const canSend =
    draft.trim().length > 0 && !cooldownActive && connectionStatus === 'connected';

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <View style={styles.header}>
          <Pressable
            onPress={handleLeave}
            style={({ pressed }) => [styles.headerBtn, pressed && styles.pressed]}
          >
            <Text style={styles.headerBtnText}>← Exit</Text>
          </Pressable>

          <View style={styles.headerCenter}>
            <Text style={styles.headerTitle}>Proximity</Text>
            <Text style={styles.headerSubtitle} numberOfLines={1}>
              {username}
              {locationSource === 'demo' ? ' · Demo' : locationSource === 'sim' ? ' · Sim' : ''}
            </Text>
          </View>

          <View style={styles.headerRight}>
            {mutedList.length > 0 && (
              <Pressable
                onPress={() => setMutedModalOpen(true)}
                style={({ pressed }) => [styles.mutedChip, pressed && styles.pressed]}
              >
                <Text style={styles.mutedChipText}>Muted ({mutedList.length})</Text>
              </Pressable>
            )}
            <Pressable
              onPress={() => setSimOpen((open) => !open)}
              style={({ pressed }) => [
                styles.simToggle,
                simOpen && styles.simToggleActive,
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.simToggleText, simOpen && styles.simToggleTextActive]}>
                Sim
              </Text>
            </Pressable>
          </View>
        </View>

        {connectionStatus !== 'connected' && (
          <View style={styles.connectionBanner}>
            <Text style={styles.connectionBannerText}>
              {showWakeBanner
                ? 'Waking up nearby server... this can take up to a minute after idle'
                : connectionStatus === 'connecting'
                  ? `Connecting to ${SERVER_URL}...`
                  : `Reconnecting to ${SERVER_URL}...`}
            </Text>
          </View>
        )}

        {activeDm && (
          <View style={styles.switcherBar}>
            <Pressable
              onPress={switchToZone}
              style={({ pressed }) => [
                styles.switcherPill,
                activeView === 'zone' && styles.switcherPillActive,
                pressed && styles.pressed,
              ]}
            >
              <Text
                style={[
                  styles.switcherText,
                  activeView === 'zone' && styles.switcherTextActive,
                ]}
              >
                Zone Chat
              </Text>
              {unreadZone && activeView !== 'zone' && <View style={styles.unreadDot} />}
            </Pressable>

            <Pressable
              onPress={switchToDm}
              style={({ pressed }) => [
                styles.switcherPill,
                activeView === 'dm' && styles.switcherPillActive,
                pressed && styles.pressed,
              ]}
            >
              <Text
                numberOfLines={1}
                style={[
                  styles.switcherText,
                  activeView === 'dm' && styles.switcherTextActive,
                ]}
              >
                1-on-1: {activeDm.peerUsername}
              </Text>
              {unreadDm && activeView !== 'dm' && <View style={styles.unreadDot} />}
            </Pressable>
          </View>
        )}

        {activeView === 'dm' && activeDm ? (
          <DmView
            peerUsername={activeDm.peerUsername}
            socketId={socketId}
            messages={dmMessages}
            draft={dmDraft}
            onChangeDraft={handleDmDraftChange}
            onSend={handleSendDm}
            onEndDm={handleEndDm}
            onReturnToZone={clearDmAndReturn}
            peerTyping={peerDmTyping}
            endedNotice={activeDm.endedNotice}
            cooldownActive={dmCooldownActive}
            connected={connectionStatus === 'connected'}
          />
        ) : (
          <View style={styles.flex}>
            <RadarBar
              currentCount={currentCount}
              isEdgeLocked={radar?.isEdgeLocked ?? false}
              activeNeighbors={radar?.activeNeighbors ?? []}
              hasLocationFix={radar !== null}
              onShiftRoom={handleShiftRoom}
              shiftingCellId={shiftingCellId}
            />

            {topIncomingWave && (
              <WaveBanner
                fromUsername={topIncomingWave.fromUsername}
                onWaveBack={() =>
                  handleSendWave(topIncomingWave.fromSessionId, topIncomingWave.fromUsername)
                }
                onIgnore={() => handleIgnoreWave(topIncomingWave.fromSessionId)}
              />
            )}

            {simOpen && (
              <GpsSimDrawer
                coords={coords}
                source={locationSource}
                currentCell={radar?.currentCell ?? null}
                physicalCell={radar?.physicalCell ?? null}
                isEdgeLocked={radar?.isEdgeLocked ?? false}
                onStep={handleSimStep}
                onUseRealGps={handleUseRealGps}
                gpsBusy={gpsBusy}
                statusMessage={simStatus}
              />
            )}

            <FlatList
              ref={flatListRef}
              data={visibleMessages}
              keyExtractor={(item) => item.id}
              style={styles.feed}
              contentContainerStyle={
                visibleMessages.length === 0 ? styles.feedEmptyContent : styles.feedContent
              }
              keyboardShouldPersistTaps="handled"
              onContentSizeChange={() => {
                if (visibleMessages.length > 0) {
                  flatListRef.current?.scrollToEnd({ animated: true });
                }
              }}
              ListHeaderComponent={
                visibleMessages.length > 0 && currentCount <= 1 ? (
                  <View style={styles.alonePill}>
                    <Text style={styles.alonePillText}>
                      You are currently the only one in this zone
                    </Text>
                  </View>
                ) : undefined
              }
              ListEmptyComponent={
                <View style={styles.emptyState}>
                  <Text style={styles.emptyTitle}>
                    {currentCount <= 1 ? 'You’re the first one here' : 'Quiet zone so far'}
                  </Text>
                  <Text style={styles.emptySubtitle}>
                    {currentCount <= 1
                      ? 'Anyone within ~50m—or peeking from a neighboring hex—will see your messages. Tap Sim in the header to test crossing zones.'
                      : `${currentCount} people are here. Tap a quick prompt below or say hi!`}
                  </Text>
                </View>
              }
              renderItem={({ item, index }) => {
                const prev = index > 0 ? visibleMessages[index - 1] : undefined;
                const isGrouped =
                  prev !== undefined &&
                  prev.senderId === item.senderId &&
                  item.createdAt - prev.createdAt <= MESSAGE_GROUP_WINDOW_MS;

                return (
                  <MessageBubble
                    message={item}
                    isOwn={item.senderId === socketId}
                    isGrouped={isGrouped}
                    onPressUser={(sessionId, targetUsername) =>
                      setSelectedUser({ sessionId, username: targetUsername })
                    }
                  />
                );
              }}
            />

            {typingLabel && (
              <View style={styles.typingBar}>
                <Text style={styles.typingText}>{typingLabel}</Text>
              </View>
            )}

            {showIcebreakers && (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.icebreakerScroll}
                contentContainerStyle={styles.icebreakerContent}
              >
                {ICEBREAKER_PROMPTS.map((prompt) => (
                  <Pressable
                    key={prompt}
                    onPress={() => sendZoneText(prompt, false)}
                    disabled={cooldownActive || connectionStatus !== 'connected'}
                    style={({ pressed }) => [
                      styles.icebreakerChip,
                      pressed && styles.pressed,
                      (cooldownActive || connectionStatus !== 'connected') && styles.chipDisabled,
                    ]}
                  >
                    <Text style={styles.icebreakerText}>{prompt}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            )}

            {composerNotice && (
              <View style={styles.noticeBar}>
                <Text style={styles.noticeText}>{composerNotice}</Text>
              </View>
            )}

            <View style={styles.composer}>
              <TextInput
                value={draft}
                onChangeText={handleZoneDraftChange}
                placeholder="Say something to this zone..."
                placeholderTextColor={colors.textMuted}
                maxLength={MAX_MESSAGE_LENGTH}
                returnKeyType="send"
                onSubmitEditing={handleSend}
                submitBehavior="submit"
                style={styles.input}
              />
              <Pressable
                onPress={handleSend}
                disabled={!canSend}
                style={({ pressed }) => [
                  styles.sendBtn,
                  !canSend && styles.sendBtnDisabled,
                  pressed && canSend && styles.pressed,
                ]}
              >
                <Text style={[styles.sendBtnText, !canSend && styles.sendBtnTextDisabled]}>
                  Send
                </Text>
              </Pressable>
            </View>
          </View>
        )}

        <UserActionSheet
          visible={selectedUser !== null}
          username={selectedUser?.username ?? ''}
          isMuted={selectedUser ? Boolean(mutedUsers[selectedUser.sessionId]) : false}
          isReported={selectedUser ? reportedUsers.includes(selectedUser.sessionId) : false}
          waveState={selectedWaveState}
          onWave={() => {
            if (selectedUser) {
              handleSendWave(selectedUser.sessionId, selectedUser.username);
            }
          }}
          onToggleMute={() => {
            if (selectedUser) {
              handleToggleMute(selectedUser.sessionId, selectedUser.username);
            }
          }}
          onReport={() => {
            if (selectedUser) {
              handleReportUser(selectedUser.sessionId, selectedUser.username);
            }
          }}
          onClose={() => setSelectedUser(null)}
        />

        <MutedUsersModal
          visible={mutedModalOpen}
          mutedUsers={mutedList}
          onUnmute={handleUnmuteFromModal}
          onClose={() => setMutedModalOpen(false)}
        />
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  flex: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 8,
  },
  headerBtn: {
    minWidth: 56,
    paddingVertical: 6,
    paddingHorizontal: 2,
  },
  headerBtnText: {
    color: colors.textSecondary,
    fontSize: 14,
    fontWeight: '600',
  },
  headerCenter: {
    alignItems: 'center',
    flex: 1,
    paddingHorizontal: 4,
  },
  headerTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
  },
  headerSubtitle: {
    color: colors.textMuted,
    fontSize: 12,
    marginTop: 1,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  mutedChip: {
    paddingVertical: 5,
    paddingHorizontal: 8,
    borderRadius: 99,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bg,
  },
  mutedChipText: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  simToggle: {
    minWidth: 50,
    alignItems: 'center',
    paddingVertical: 6,
    paddingHorizontal: 11,
    borderRadius: 99,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
  },
  simToggleActive: {
    backgroundColor: colors.warningSoft,
    borderColor: colors.warningBorder,
  },
  simToggleText: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: '700',
  },
  simToggleTextActive: {
    color: colors.warning,
  },
  connectionBanner: {
    backgroundColor: colors.dangerSoft,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(248, 113, 113, 0.3)',
    paddingHorizontal: 16,
    paddingVertical: 7,
  },
  connectionBannerText: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
  switcherBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  switcherPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 99,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  switcherPillActive: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accentBorder,
  },
  switcherText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
  switcherTextActive: {
    color: colors.accent,
  },
  unreadDot: {
    width: 7,
    height: 7,
    borderRadius: 99,
    backgroundColor: colors.live,
  },
  feed: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  feedContent: {
    paddingHorizontal: 16,
    paddingTop: 6,
    paddingBottom: 14,
  },
  feedEmptyContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  alonePill: {
    alignSelf: 'center',
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 99,
    paddingHorizontal: 12,
    paddingVertical: 5,
    marginTop: 8,
    marginBottom: 4,
  },
  alonePillText: {
    color: colors.textMuted,
    fontSize: 12,
  },
  emptyState: {
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
    textAlign: 'center',
  },
  emptySubtitle: {
    color: colors.textMuted,
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
  typingBar: {
    backgroundColor: colors.bg,
    paddingHorizontal: 16,
    paddingVertical: 4,
  },
  typingText: {
    color: colors.textMuted,
    fontSize: 12,
    fontStyle: 'italic',
  },
  icebreakerScroll: {
    flexGrow: 0,
    backgroundColor: colors.bg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  icebreakerContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  icebreakerChip: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 99,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  icebreakerText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '500',
  },
  chipDisabled: {
    opacity: 0.45,
  },
  noticeBar: {
    backgroundColor: colors.warningSoft,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.warningBorder,
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  noticeText: {
    color: colors.warning,
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  input: {
    flex: 1,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: Platform.OS === 'ios' ? 11 : 9,
    color: colors.text,
    fontSize: 15,
  },
  sendBtn: {
    backgroundColor: colors.accent,
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendBtnDisabled: {
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
  },
  sendBtnText: {
    color: colors.bg,
    fontSize: 14,
    fontWeight: '700',
  },
  sendBtnTextDisabled: {
    color: colors.textMuted,
  },
  pressed: {
    opacity: 0.72,
  },
});
