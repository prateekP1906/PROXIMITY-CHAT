import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme/colors';

interface UserActionSheetProps {
  visible: boolean;
  username: string;
  isMuted: boolean;
  isReported: boolean;
  waveState: 'idle' | 'sent' | 'incoming' | 'in_dm' | 'disabled';
  onWave: () => void;
  onToggleMute: () => void;
  onReport: () => void;
  onClose: () => void;
}

export function UserActionSheet({
  visible,
  username,
  isMuted,
  isReported,
  waveState,
  onWave,
  onToggleMute,
  onReport,
  onClose,
}: UserActionSheetProps) {
  const waveLabel =
    waveState === 'incoming'
      ? 'Wave Back 👋'
      : waveState === 'sent'
        ? 'Wave sent'
        : waveState === 'in_dm'
          ? 'Already in 1-on-1'
          : 'Wave 👋';

  const waveDisabled =
    isMuted || isReported || waveState === 'sent' || waveState === 'in_dm' || waveState === 'disabled';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => undefined}>
          <View style={styles.handle} />
          <View style={styles.header}>
            <Text style={styles.username}>{username}</Text>
            <Text style={styles.caption}>Anonymous neighbor in this zone</Text>
          </View>

          <View style={styles.actions}>
            <Pressable
              onPress={onWave}
              disabled={waveDisabled}
              style={({ pressed }) => [
                styles.actionBtn,
                styles.waveBtn,
                pressed && !waveDisabled && styles.pressed,
                waveDisabled && styles.disabled,
              ]}
            >
              <Text style={[styles.actionText, styles.waveText]}>{waveLabel}</Text>
              {waveState === 'incoming' && (
                <Text style={styles.actionHint}>Start 1-on-1</Text>
              )}
              {waveState === 'idle' && !isMuted && !isReported && (
                <Text style={styles.actionHint}>Low-pressure 1-on-1</Text>
              )}
            </Pressable>

            <Pressable
              onPress={onToggleMute}
              style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
            >
              <Text style={styles.actionText}>{isMuted ? 'Unmute user' : 'Mute user'}</Text>
              <Text style={styles.actionHint}>
                {isMuted ? 'Show their messages again' : 'Hide locally on this device'}
              </Text>
            </Pressable>

            <Pressable
              onPress={onReport}
              disabled={isReported}
              style={({ pressed }) => [
                styles.actionBtn,
                styles.reportBtn,
                pressed && !isReported && styles.pressed,
                isReported && styles.disabled,
              ]}
            >
              <Text style={[styles.actionText, styles.reportText]}>
                {isReported ? 'Reported' : 'Report'}
              </Text>
              <Text style={styles.actionHint}>
                {isReported ? 'Thanks for keeping this zone safe' : '3 unique reports mute for 15m'}
              </Text>
            </Pressable>
          </View>

          <Pressable
            onPress={onClose}
            style={({ pressed }) => [styles.cancelBtn, pressed && styles.pressed]}
          >
            <Text style={styles.cancelText}>Cancel</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.58)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 28,
    gap: 14,
  },
  handle: {
    alignSelf: 'center',
    width: 38,
    height: 4,
    borderRadius: 99,
    backgroundColor: colors.border,
    marginBottom: 4,
  },
  header: {
    gap: 2,
  },
  username: {
    color: colors.text,
    fontSize: 19,
    fontWeight: '700',
  },
  caption: {
    color: colors.textMuted,
    fontSize: 13,
  },
  actions: {
    gap: 8,
  },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    paddingHorizontal: 15,
    paddingVertical: 14,
    gap: 10,
  },
  waveBtn: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accentBorder,
  },
  reportBtn: {
    backgroundColor: colors.dangerSoft,
    borderColor: 'rgba(248, 113, 113, 0.35)',
  },
  actionText: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '600',
  },
  waveText: {
    color: colors.accent,
  },
  reportText: {
    color: colors.danger,
  },
  actionHint: {
    color: colors.textMuted,
    fontSize: 12,
  },
  cancelBtn: {
    alignItems: 'center',
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  cancelText: {
    color: colors.textSecondary,
    fontSize: 15,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.72,
  },
  disabled: {
    opacity: 0.48,
  },
});
