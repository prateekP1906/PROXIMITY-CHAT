import React, { useEffect, useRef } from 'react';
import {
  Animated,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { colors } from '../theme/colors';
import type { NeighborCell } from '../types';

interface RadarBarProps {
  currentCount: number;
  isEdgeLocked: boolean;
  activeNeighbors: NeighborCell[];
  hasLocationFix: boolean;
  onShiftRoom: (targetCellId: string) => void;
  shiftingCellId: string | null;
}

export function RadarBar({
  currentCount,
  isEdgeLocked,
  activeNeighbors,
  hasLocationFix,
  onShiftRoom,
  shiftingCellId,
}: RadarBarProps) {
  const pulse = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 0.35,
          duration: 1_100,
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 1,
          duration: 1_100,
          useNativeDriver: true,
        }),
      ])
    );
    animation.start();
    return () => animation.stop();
  }, [pulse]);

  const countLabel =
    !hasLocationFix
      ? 'Locking onto nearby zone...'
      : currentCount === 1
        ? '1 person within 50m'
        : `${currentCount} people within 50m`;

  return (
    <View style={styles.container}>
      <View style={styles.statusRow}>
        <View style={styles.headcountGroup}>
          <Animated.View
            style={[
              styles.liveDot,
              {
                opacity: hasLocationFix ? pulse : 0.4,
                backgroundColor: isEdgeLocked ? colors.warning : colors.live,
              },
            ]}
          />
          <Text style={styles.headcountText}>{countLabel}</Text>
        </View>

        {isEdgeLocked && (
          <View style={styles.shiftedBadge}>
            <Text style={styles.shiftedBadgeText}>Edge-locked</Text>
          </View>
        )}
      </View>

      {activeNeighbors.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.pillsContent}
          style={styles.pillsScroll}
        >
          {activeNeighbors.map((neighbor) => {
            const isShifting = shiftingCellId === neighbor.cellId;
            const pillLabel = neighbor.isPhysical
              ? neighbor.count > 0
                ? `Your Zone (${neighbor.count})`
                : 'Your Zone'
              : `${neighbor.label} (${neighbor.count})`;

            return (
              <Pressable
                key={neighbor.cellId}
                onPress={() => onShiftRoom(neighbor.cellId)}
                disabled={isShifting}
                style={({ pressed }) => [
                  styles.pill,
                  neighbor.isPhysical && styles.physicalPill,
                  pressed && styles.pillPressed,
                  isShifting && styles.pillDisabled,
                ]}
              >
                <Text
                  style={[
                    styles.pillText,
                    neighbor.isPhysical && styles.physicalPillText,
                  ]}
                >
                  {isShifting ? 'Switching...' : pillLabel}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : (
        hasLocationFix && (
          <Text style={styles.noNeighborsText}>
            No active neighboring zones right now
          </Text>
        )
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 12,
    gap: 10,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  headcountGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
  },
  liveDot: {
    width: 9,
    height: 9,
    borderRadius: 99,
  },
  headcountText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
    letterSpacing: 0.1,
  },
  shiftedBadge: {
    backgroundColor: colors.warningSoft,
    borderColor: colors.warningBorder,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 99,
  },
  shiftedBadgeText: {
    color: colors.warning,
    fontSize: 11,
    fontWeight: '600',
  },
  pillsScroll: {
    flexGrow: 0,
  },
  pillsContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingRight: 8,
  },
  pill: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accentBorder,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 99,
  },
  physicalPill: {
    backgroundColor: colors.warningSoft,
    borderColor: colors.warningBorder,
  },
  pillPressed: {
    opacity: 0.72,
  },
  pillDisabled: {
    opacity: 0.5,
  },
  pillText: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: '600',
  },
  physicalPillText: {
    color: colors.warning,
  },
  noNeighborsText: {
    color: colors.textMuted,
    fontSize: 12,
  },
});
