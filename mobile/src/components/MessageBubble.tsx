import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme/colors';
import { formatTime } from '../utils/geo';

export interface DisplayMessage {
  id: string;
  senderId: string;
  username: string;
  text: string;
  createdAt: number;
}

interface MessageBubbleProps {
  message: DisplayMessage;
  isOwn: boolean;
  isGrouped?: boolean;
  onPressUser?: (sessionId: string, username: string) => void;
}

export function MessageBubble({
  message,
  isOwn,
  isGrouped = false,
  onPressUser,
}: MessageBubbleProps) {
  const canOpenActions = !isOwn && Boolean(onPressUser);

  const handlePress = () => {
    if (canOpenActions) {
      onPressUser?.(message.senderId, message.username);
    }
  };

  const bubbleContent = (
    <View
      style={[
        styles.bubble,
        isOwn ? styles.bubbleOwn : styles.bubbleOther,
        isGrouped && (isOwn ? styles.bubbleOwnGrouped : styles.bubbleOtherGrouped),
      ]}
    >
      {!isGrouped && (
        <View style={styles.metaRow}>
          <Text style={[styles.username, isOwn && styles.usernameOwn]}>
            {isOwn ? 'You' : message.username}
          </Text>
          <Text style={styles.timestamp}>{formatTime(message.createdAt)}</Text>
        </View>
      )}
      <View style={isGrouped ? styles.groupedBodyRow : undefined}>
        <Text selectable={!canOpenActions} style={styles.text}>
          {message.text}
        </Text>
        {isGrouped && (
          <Text style={styles.groupedTimestamp}>{formatTime(message.createdAt)}</Text>
        )}
      </View>
    </View>
  );

  return (
    <View
      style={[
        styles.row,
        isOwn ? styles.rowOwn : styles.rowOther,
        isGrouped ? styles.rowGrouped : styles.rowSpaced,
      ]}
    >
      {canOpenActions ? (
        <Pressable
          onPress={handlePress}
          style={({ pressed }) => [styles.pressableWrap, pressed && styles.pressed]}
        >
          {bubbleContent}
        </Pressable>
      ) : (
        bubbleContent
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
  },
  rowOwn: {
    justifyContent: 'flex-end',
  },
  rowOther: {
    justifyContent: 'flex-start',
  },
  rowSpaced: {
    marginTop: 10,
  },
  rowGrouped: {
    marginTop: 3,
  },
  pressableWrap: {
    maxWidth: '82%',
  },
  pressed: {
    opacity: 0.78,
  },
  bubble: {
    maxWidth: '82%',
    borderRadius: 16,
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderWidth: 1,
    gap: 3,
  },
  bubbleOwn: {
    backgroundColor: colors.ownBubble,
    borderColor: colors.ownBubbleBorder,
    borderBottomRightRadius: 5,
  },
  bubbleOther: {
    maxWidth: '100%',
    backgroundColor: colors.otherBubble,
    borderColor: colors.otherBubbleBorder,
    borderBottomLeftRadius: 5,
  },
  bubbleOwnGrouped: {
    borderTopRightRadius: 6,
    paddingVertical: 6,
  },
  bubbleOtherGrouped: {
    borderTopLeftRadius: 6,
    paddingVertical: 6,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  username: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  usernameOwn: {
    color: '#93C5FD',
  },
  timestamp: {
    color: colors.textMuted,
    fontSize: 11,
  },
  groupedBodyRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    flexWrap: 'wrap',
    gap: 8,
  },
  text: {
    color: colors.text,
    fontSize: 15,
    lineHeight: 20,
    flexShrink: 1,
  },
  groupedTimestamp: {
    color: colors.textMuted,
    fontSize: 10,
    lineHeight: 14,
  },
});
