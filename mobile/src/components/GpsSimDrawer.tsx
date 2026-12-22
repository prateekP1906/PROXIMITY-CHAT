import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SIM_STEP_METERS } from '../config';
import { colors } from '../theme/colors';
import type { Coords, LocationSource } from '../types';
import { type CardinalDirection, formatCoord } from '../utils/geo';

interface GpsSimDrawerProps {
  coords: Coords;
  source: LocationSource;
  currentCell: string | null;
  physicalCell: string | null;
  isEdgeLocked: boolean;
  onStep: (direction: CardinalDirection) => void;
  onUseRealGps: () => void;
  gpsBusy: boolean;
  statusMessage: string | null;
}

const SOURCE_LABELS: Record<LocationSource, string> = {
  gps: 'Real GPS',
  demo: 'Demo Coords',
  sim: 'Sim Active',
};

export function GpsSimDrawer({
  coords,
  source,
  currentCell,
  physicalCell,
  isEdgeLocked,
  onStep,
  onUseRealGps,
  gpsBusy,
  statusMessage,
}: GpsSimDrawerProps) {
  return (
    <View style={styles.container}>
      <View style={styles.topRow}>
        <View style={styles.modeRow}>
          <View
            style={[
              styles.modePill,
              source === 'gps' ? styles.modePillGps : styles.modePillSim,
            ]}
          >
            <Text
              style={[
                styles.modePillText,
                source === 'gps' ? styles.modePillTextGps : styles.modePillTextSim,
              ]}
            >
              {SOURCE_LABELS[source]}
            </Text>
          </View>
          <Text style={styles.stepHint}>±{SIM_STEP_METERS}m / tap</Text>
        </View>

        {source !== 'gps' && (
          <Pressable
            onPress={onUseRealGps}
            disabled={gpsBusy}
            style={({ pressed }) => [
              styles.resetBtn,
              pressed && styles.btnPressed,
              gpsBusy && styles.btnDisabled,
            ]}
          >
            <Text style={styles.resetBtnText}>
              {gpsBusy ? 'Locating...' : 'Use Real GPS'}
            </Text>
          </Pressable>
        )}
      </View>

      <View style={styles.infoGrid}>
        <View style={styles.infoItem}>
          <Text style={styles.infoLabel}>H3 Cell (Active)</Text>
          <Text selectable style={styles.monoValue}>
            {currentCell ?? '—'}
          </Text>
        </View>

        {isEdgeLocked && physicalCell && physicalCell !== currentCell && (
          <View style={styles.infoItem}>
            <Text style={styles.infoLabel}>H3 Cell (Physical)</Text>
            <Text selectable style={styles.monoValueMuted}>
              {physicalCell}
            </Text>
          </View>
        )}

        <Text style={styles.coordsText}>
          {formatCoord(coords.lat)}, {formatCoord(coords.lng)} · ±
          {Math.round(coords.accuracy)}m
        </Text>
      </View>

      <View style={styles.dpadRow}>
        {(['N', 'S', 'E', 'W'] as const).map((dir) => (
          <Pressable
            key={dir}
            onPress={() => onStep(dir)}
            style={({ pressed }) => [styles.dirBtn, pressed && styles.dirBtnPressed]}
          >
            <Text style={styles.dirBtnText}>{dir}</Text>
          </Pressable>
        ))}
      </View>

      {statusMessage && <Text style={styles.statusText}>{statusMessage}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: colors.surfaceElevated,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 10,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  modeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  modePill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  modePillGps: {
    backgroundColor: colors.liveSoft,
    borderColor: 'rgba(52, 211, 153, 0.35)',
  },
  modePillSim: {
    backgroundColor: colors.warningSoft,
    borderColor: colors.warningBorder,
  },
  modePillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  modePillTextGps: {
    color: colors.live,
  },
  modePillTextSim: {
    color: colors.warning,
  },
  stepHint: {
    color: colors.textMuted,
    fontSize: 12,
  },
  resetBtn: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  resetBtnText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  infoGrid: {
    gap: 4,
  },
  infoItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  infoLabel: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '500',
  },
  monoValue: {
    color: colors.text,
    fontSize: 12,
    fontFamily: 'monospace',
    fontWeight: '600',
  },
  monoValueMuted: {
    color: colors.textSecondary,
    fontSize: 12,
    fontFamily: 'monospace',
  },
  coordsText: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: 'monospace',
    marginTop: 2,
  },
  dpadRow: {
    flexDirection: 'row',
    gap: 8,
  },
  dirBtn: {
    flex: 1,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dirBtnPressed: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accentBorder,
  },
  dirBtnText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  btnPressed: {
    opacity: 0.72,
  },
  btnDisabled: {
    opacity: 0.45,
  },
  statusText: {
    color: colors.warning,
    fontSize: 12,
  },
});
