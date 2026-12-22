import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme/colors';

interface WaveBannerProps {
  fromUsername: string;
  onWaveBack: () => void;
  onIgnore: () => void;
}

export function WaveBanner({ fromUsername, onWaveBack, onIgnore }: WaveBannerProps) {
  return (
    <View style={styles.container}>
      <Text style={styles.text} numberOfLines={2}>
        <Text style={styles.username}>{fromUsername}</Text> waved at you 👋
      </Text>
      <View style={styles.actions}>
        <Pressable
          onPress={onWaveBack}
          style={({ pressed }) => [styles.waveBackBtn, pressed && styles.pressed]}
        >
          <Text style={styles.waveBackText}>Wave Back</Text>
        </Pressable>
        <Pressable
          onPress={onIgnore}
          style={({ pressed }) => [styles.ignoreBtn, pressed && styles.pressed]}
        >
          <Text style={styles.ignoreText}>Ignore</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    backgroundColor: colors.accentSoft,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.accentBorder,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  text: {
    color: colors.text,
    fontSize: 13,
    flex: 1,
  },
  username: {
    fontWeight: '700',
    color: colors.accent,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  waveBackBtn: {
    backgroundColor: colors.accent,
    borderRadius: 99,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  waveBackText: {
    color: colors.bg,
    fontSize: 12,
    fontWeight: '700',
  },
  ignoreBtn: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 99,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  ignoreText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.72,
  },
});
