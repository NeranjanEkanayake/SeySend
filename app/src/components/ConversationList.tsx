import { FlatList, Pressable, RefreshControl, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { Conversation } from "@/lib/types";
import { formatPhone, formatTime, messagePreview } from "@/lib/format";
import { useDesktopChat } from "@/lib/desktopChat";
import { Avatar, Badge, EmptyState, colors, styles } from "./ui";

export function ConversationList({
  conversations,
  refreshing,
  onRefresh,
  groupId,
  onEndReached,
  emptySubtitle,
  selectedId,
  selectionMode = false,
  checkedIds,
  onToggleCheck,
}: {
  conversations: Conversation[];
  refreshing: boolean;
  onRefresh: () => void;
  groupId?: string;
  onEndReached?: () => void;
  emptySubtitle?: string;
  selectedId?: string | null;
  /** When true, tap toggles a checkbox instead of opening the chat. */
  selectionMode?: boolean;
  checkedIds?: Set<string>;
  /** Toggle by contact id (Inbox bulk add to group). */
  onToggleCheck?: (contactId: string) => void;
}) {
  const { openChat } = useDesktopChat();

  return (
    <FlatList
      style={{ flex: 1 }}
      data={conversations}
      keyExtractor={(c) => c.id}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      onEndReached={onEndReached}
      onEndReachedThreshold={0.5}
      ListEmptyComponent={
        refreshing ? null : (
          <EmptyState
            icon="chatbubbles-outline"
            title="No conversations yet"
            subtitle={
              emptySubtitle ?? "Tap New chat to message a number, or wait for customer replies."
            }
          />
        )
      }
      renderItem={({ item: c }) => {
        const name = c.contact.name ?? formatPhone(c.contact.phone);
        const selected = selectedId === c.id;
        const checked = !!checkedIds?.has(c.contact.id);
        return (
          <Pressable
            style={[
              styles.listItem,
              selected && { backgroundColor: "#E9EDEF" },
              selectionMode && checked && { backgroundColor: "#F0FDF9" },
            ]}
            onPress={() => {
              if (selectionMode) onToggleCheck?.(c.contact.id);
              else openChat(c.id, groupId);
            }}
          >
            {selectionMode ? (
              <Ionicons
                name={checked ? "checkbox" : "square-outline"}
                size={24}
                color={checked ? colors.primary : colors.muted}
                style={{ marginRight: 10 }}
              />
            ) : null}
            <Avatar name={name} />
            <View style={styles.listContent}>
              <View style={[styles.row, { justifyContent: "space-between", gap: 8, alignItems: "center" }]}>
                <Text style={[styles.title, { flex: 1 }]} numberOfLines={1}>
                  {name}
                </Text>
                <Text style={[styles.subtitle, { marginTop: 0 }]}>{formatTime(c.lastMessageAt)}</Text>
              </View>
              <View style={[styles.row, { justifyContent: "space-between", gap: 8, alignItems: "center" }]}>
                <Text style={[styles.subtitle, { flex: 1 }]} numberOfLines={1}>
                  {c.contact.name ? `${formatPhone(c.contact.phone)} · ` : ""}
                  {messagePreview(c.lastMessage)}
                </Text>
                {!selectionMode ? <Badge count={c.unreadCount} /> : null}
              </View>
            </View>
            <View style={styles.listHairline} />
          </Pressable>
        );
      }}
    />
  );
}
