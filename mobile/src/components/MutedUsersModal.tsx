import React from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme/colors';

export interface MutedUserEntry {
  sessionId: string;
  username: string;
}

interface MutedUsersModalProps {
  visible: boolean;
  mutedUsers: MutedUserEntry[];
  onUnmute: (sessionId: string) => void;
  onClose: () => void;
}

export function MutedUsersModal({
  visible,
  mutedUsers,
  onUnmute,
  onClose,
}: MutedUsersModalProps) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.card} onPress={() => undefined}>
          <Text style={styles.title}>Muted Users</Text>
          <Text style={styles.subtitle}>
            Messages and typing indicators from these handles are hidden on this device.
          </Text>

          {mutedUsers.length === 0 ? (
            <Text style={styles.emptyText}>No muted users.</Text>
          ) : (
            <ScrollView style={styles.list}>
              {mutedUsers.map((entry) => (
                <View key={entry.sessionId} style={styles.row}>
                  <Text style={styles.username} numberOfLines={1}>
                    {entry.username}
                  </Text>
                  <Pressable
                    onPress={() => onUnmute(entry.sessionId)}
                    style={({ pressed }) => [styles.unmuteBtn, pressed && styles.pressed]}
                  >
                    <Text style={styles.unmuteText}>Unmute</Text>
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          )}

          <Pressable
            onPress={onClose}
            style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
          >
            <Text style={styles.closeText}>Done</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.62)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  card: {
    width: '100%',
    maxWidth: 360,
    maxHeight: '70%',
    backgroundColor: colors.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 18,
    gap: 12,
  },
  title: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
  },
  subtitle: {
    color: colors.textMuted,
    fontSize: 13,
    lineHeight: 18,
  },
  emptyText: {
    color: colors.textSecondary,
    fontSize: 14,
    paddingVertical: 10,
    textAlign: 'center',
  },
  list: {
    maxHeight: 220,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 8,
  },
  username: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
  },
  unmuteBtn: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accentBorder,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  unmuteText: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: '700',
  },
  closeBtn: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 11,
    alignItems: 'center',
  },
  closeText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.72,
  },
});
