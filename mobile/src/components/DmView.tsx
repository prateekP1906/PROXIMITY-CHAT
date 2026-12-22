import React, { useRef } from 'react';
import {
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { MAX_MESSAGE_LENGTH, MESSAGE_GROUP_WINDOW_MS } from '../config';
import { colors } from '../theme/colors';
import type { DmMessage } from '../types';
import { MessageBubble } from './MessageBubble';

interface DmViewProps {
  peerUsername: string;
  socketId: string | null;
  messages: DmMessage[];
  draft: string;
  onChangeDraft: (text: string) => void;
  onSend: () => void;
  onEndDm: () => void;
  onReturnToZone: () => void;
  peerTyping: boolean;
  endedNotice: string | null;
  cooldownActive: boolean;
  connected: boolean;
}

export function DmView({
  peerUsername,
  socketId,
  messages,
  draft,
  onChangeDraft,
  onSend,
  onEndDm,
  onReturnToZone,
  peerTyping,
  endedNotice,
  cooldownActive,
  connected,
}: DmViewProps) {
  const flatListRef = useRef<FlatList<DmMessage> | null>(null);
  const canSend =
    !endedNotice && draft.trim().length > 0 && !cooldownActive && connected;

  return (
    <View style={styles.flex}>
      <View style={styles.subHeader}>
        <Text style={styles.subHeaderTitle} numberOfLines={1}>
          Private 1-on-1 with <Text style={styles.peerName}>{peerUsername}</Text>
        </Text>
        <Pressable
          onPress={endedNotice ? onReturnToZone : onEndDm}
          style={({ pressed }) => [styles.endBtn, pressed && styles.pressed]}
        >
          <Text style={styles.endBtnText}>
            {endedNotice ? 'Close' : 'End 1-on-1'}
          </Text>
        </Pressable>
      </View>

      <FlatList
        ref={flatListRef}
        data={messages}
        keyExtractor={(item) => item.id}
        style={styles.feed}
        contentContainerStyle={
          messages.length === 0 ? styles.feedEmptyContent : styles.feedContent
        }
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => {
          if (messages.length > 0) {
            flatListRef.current?.scrollToEnd({ animated: true });
          }
        }}
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Text style={styles.emptyTitle}>You both waved 👋</Text>
            <Text style={styles.emptySubtitle}>
              This 1-on-1 stays strictly in memory and disappears immediately when either of you leaves or disconnects.
            </Text>
          </View>
        }
        ListFooterComponent={
          endedNotice ? (
            <View style={styles.endedNoticeBox}>
              <Text style={styles.endedNoticeText}>{endedNotice}</Text>
              <Pressable
                onPress={onReturnToZone}
                style={({ pressed }) => [styles.backBtn, pressed && styles.pressed]}
              >
                <Text style={styles.backBtnText}>Back to Zone Chat</Text>
              </Pressable>
            </View>
          ) : undefined
        }
        renderItem={({ item, index }) => {
          const prev = index > 0 ? messages[index - 1] : undefined;
          const isGrouped =
            prev !== undefined &&
            prev.senderId === item.senderId &&
            item.createdAt - prev.createdAt <= MESSAGE_GROUP_WINDOW_MS;

          return (
            <MessageBubble
              message={item}
              isOwn={item.senderId === socketId}
              isGrouped={isGrouped}
            />
          );
        }}
      />

      {peerTyping && !endedNotice && (
        <View style={styles.typingBar}>
          <Text style={styles.typingText}>{peerUsername} is typing...</Text>
        </View>
      )}

      {!endedNotice && (
        <View style={styles.composer}>
          <TextInput
            value={draft}
            onChangeText={onChangeDraft}
            placeholder={`Message ${peerUsername}...`}
            placeholderTextColor={colors.textMuted}
            maxLength={MAX_MESSAGE_LENGTH}
            returnKeyType="send"
            onSubmitEditing={onSend}
            submitBehavior="submit"
            style={styles.input}
          />
          <Pressable
            onPress={onSend}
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
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  subHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  subHeaderTitle: {
    color: colors.textSecondary,
    fontSize: 13,
    flexShrink: 1,
  },
  peerName: {
    color: colors.text,
    fontWeight: '700',
  },
  endBtn: {
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(248, 113, 113, 0.35)',
    borderRadius: 99,
    paddingHorizontal: 11,
    paddingVertical: 5,
  },
  endBtnText: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '700',
  },
  feed: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  feedContent: {
    paddingHorizontal: 16,
    paddingTop: 6,
    paddingBottom: 16,
  },
  feedEmptyContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  emptyState: {
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
  },
  emptySubtitle: {
    color: colors.textMuted,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  endedNoticeBox: {
    marginTop: 18,
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  endedNoticeText: {
    color: colors.textSecondary,
    fontSize: 13,
    textAlign: 'center',
  },
  backBtn: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accentBorder,
    borderWidth: 1,
    borderRadius: 99,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  backBtnText: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: '600',
  },
  typingBar: {
    paddingHorizontal: 16,
    paddingVertical: 4,
    backgroundColor: colors.bg,
  },
  typingText: {
    color: colors.textMuted,
    fontSize: 12,
    fontStyle: 'italic',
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
