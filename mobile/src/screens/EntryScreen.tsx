import * as Location from 'expo-location';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DEMO_COORDS, GPS_TIMEOUT_MS, SERVER_URL } from '../config';
import { colors } from '../theme/colors';
import type { Coords, LocationSource } from '../types';
import { generateUsername } from '../utils/username';

interface EntryScreenProps {
  initialUsername?: string;
  onEnter: (username: string, coords: Coords, source: LocationSource) => void;
}

export function EntryScreen({ initialUsername, onEnter }: EntryScreenProps) {
  const [username, setUsername] = useState<string>(
    () => initialUsername ?? generateUsername()
  );
  const [isScanning, setIsScanning] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [showDemoFallback, setShowDemoFallback] = useState(false);

  const mountedRef = useRef(true);
  const attemptIdRef = useRef(0);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearGpsTimer = () => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  };

  useEffect(() => {
    mountedRef.current = true;

    // Lightly warm up Render free-tier instances while the user picks a handle.
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), 15_000);
    fetch(`${SERVER_URL}/health`, { signal: controller.signal }).catch(() => {
      // Silent best-effort warm-up ping.
    });

    return () => {
      mountedRef.current = false;
      clearTimeout(abortTimer);
      controller.abort();
      clearGpsTimer();
    };
  }, []);

  const handleShuffle = () => {
    let next = generateUsername();
    if (next === username) {
      next = generateUsername();
    }
    setUsername(next);
  };

  const handleUseDemo = () => {
    attemptIdRef.current += 1;
    clearGpsTimer();
    setIsScanning(false);
    setStatusMessage(null);
    onEnter(username, { ...DEMO_COORDS }, 'demo');
  };

  const handleScanNearby = async () => {
    const attemptId = attemptIdRef.current + 1;
    attemptIdRef.current = attemptId;
    clearGpsTimer();

    setIsScanning(true);
    setStatusMessage(null);

    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!mountedRef.current || attemptIdRef.current !== attemptId) return;

      if (permission.status !== 'granted') {
        setIsScanning(false);
        setShowDemoFallback(true);
        setStatusMessage(
          'Location permission denied. Enable it in Settings or use Demo Location to test indoors.'
        );
        return;
      }

      // Reveal the subtle Demo Location fallback if GPS takes longer than 8 seconds indoors.
      timeoutRef.current = setTimeout(() => {
        if (!mountedRef.current || attemptIdRef.current !== attemptId) return;
        setShowDemoFallback(true);
        setStatusMessage('Still waiting for GPS indoors. You can keep waiting or use Demo Location.');
      }, GPS_TIMEOUT_MS);

      const position = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });

      if (!mountedRef.current || attemptIdRef.current !== attemptId) return;
      clearGpsTimer();
      setIsScanning(false);

      onEnter(
        username,
        {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: position.coords.accuracy ?? 25,
        },
        'gps'
      );
    } catch {
      if (!mountedRef.current || attemptIdRef.current !== attemptId) return;
      clearGpsTimer();
      setIsScanning(false);
      setShowDemoFallback(true);
      setStatusMessage(
        'Could not get a GPS fix. Try again or use Demo Location to test indoors.'
      );
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.container}>
        <View style={styles.hero}>
          <View style={styles.radarOuter}>
            <View style={styles.radarMiddle}>
              <View style={styles.radarCore} />
            </View>
          </View>
          <Text style={styles.title}>Proximity</Text>
          <Text style={styles.subtitle}>
            Anonymous group chat for people within ~50 meters
          </Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardLabel}>Your temporary handle</Text>
          <View style={styles.usernameRow}>
            <Text style={styles.username} numberOfLines={1}>
              {username}
            </Text>
            <Pressable
              onPress={handleShuffle}
              disabled={isScanning}
              style={({ pressed }) => [
                styles.shuffleBtn,
                pressed && styles.pressed,
                isScanning && styles.disabled,
              ]}
            >
              <Text style={styles.shuffleBtnText}>Shuffle</Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.actions}>
          <Pressable
            onPress={handleScanNearby}
            disabled={isScanning}
            style={({ pressed }) => [
              styles.primaryBtn,
              pressed && styles.primaryBtnPressed,
              isScanning && styles.primaryBtnLoading,
            ]}
          >
            {isScanning ? (
              <View style={styles.loadingRow}>
                <ActivityIndicator size="small" color={colors.bg} />
                <Text style={styles.primaryBtnText}>Scanning nearby...</Text>
              </View>
            ) : (
              <Text style={styles.primaryBtnText}>Scan Nearby</Text>
            )}
          </Pressable>

          {statusMessage && <Text style={styles.statusText}>{statusMessage}</Text>}

          {showDemoFallback && (
            <Pressable
              onPress={handleUseDemo}
              style={({ pressed }) => [styles.demoBtn, pressed && styles.pressed]}
            >
              <Text style={styles.demoBtnText}>Use Demo Location</Text>
            </Pressable>
          )}
        </View>

        <View style={styles.privacyBox}>
          <Text style={styles.privacyText}>
            Your exact location is never shown or saved.
          </Text>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  container: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 28,
  },
  hero: {
    alignItems: 'center',
    gap: 10,
  },
  radarOuter: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.22)',
    backgroundColor: 'rgba(56, 189, 248, 0.05)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
  },
  radarMiddle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.42)',
    backgroundColor: 'rgba(56, 189, 248, 0.1)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  radarCore: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: colors.accent,
  },
  title: {
    color: colors.text,
    fontSize: 32,
    fontWeight: '700',
    letterSpacing: -0.5,
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: 15,
    textAlign: 'center',
    lineHeight: 21,
    maxWidth: 280,
  },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    padding: 16,
    gap: 10,
  },
  cardLabel: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  usernameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  username: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '700',
    flexShrink: 1,
  },
  shuffleBtn: {
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  shuffleBtnText: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: '600',
  },
  actions: {
    gap: 12,
    alignItems: 'stretch',
  },
  primaryBtn: {
    backgroundColor: colors.accent,
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnPressed: {
    opacity: 0.85,
  },
  primaryBtnLoading: {
    opacity: 0.82,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  primaryBtnText: {
    color: colors.bg,
    fontSize: 16,
    fontWeight: '700',
  },
  statusText: {
    color: colors.warning,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
  },
  demoBtn: {
    alignSelf: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 99,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  demoBtnText: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  privacyBox: {
    alignItems: 'center',
    paddingHorizontal: 12,
  },
  privacyText: {
    color: colors.textMuted,
    fontSize: 13,
    textAlign: 'center',
  },
  pressed: {
    opacity: 0.72,
  },
  disabled: {
    opacity: 0.5,
  },
});
