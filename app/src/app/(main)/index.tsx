import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { router, useFocusEffect, useNavigation } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { api } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useIsDesktop } from "@/lib/layout";
import { useDesktopChat } from "@/lib/desktopChat";
import { useWaLine } from "@/lib/waLineContext";
import type { Conversation } from "@/lib/types";
import { formatPhone } from "@/lib/format";
import { ConversationList } from "@/components/ConversationList";
import { ChatEmptyState, ChatPane } from "@/components/ChatPane";
import { NewChatPanel } from "@/components/NewChatPanel";
import { NoLineAccessState, NumberSwitcher } from "@/components/NumberSwitcher";
import { OverseeBanner } from "@/components/OverseeBanner";
import { GroupAssignSheet } from "@/components/GroupAssignSheet";
import { Banner, Button, ErrorText, Fab, Field, Screen, Segmented, colors, styles } from "@/components/ui";

export default function InboxScreen() {
  const navigation = useNavigation();
  const isDesktop = useIsDesktop();
  const { conversationId, groupId, setConversation, overseeStaff } = useDesktopChat();
  const { selectedPhoneNumberId, noAccess } = useWaLine();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [assignOpen, setAssignOpen] = useState(false);
  const hasData = useRef(false);
  const requestGen = useRef(0);
  const scopeKey = `${overseeStaff?.id ?? "self"}:${selectedPhoneNumberId ?? "none"}`;
  const seenScope = useRef(scopeKey);

  useLayoutEffect(() => {
    navigation.setOptions({ headerRight: () => null });
  }, [navigation]);

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    setSelecting(false);
    setCheckedIds(new Set());
    setAssignOpen(false);
  }, [scopeKey, filter]);

  const load = useCallback(async () => {
    const gen = ++requestGen.current;
    if (seenScope.current !== scopeKey) {
      seenScope.current = scopeKey;
      setConversations([]);
      hasData.current = false;
      setConversation(null);
    }
    if (noAccess) {
      setConversations([]);
      setLoading(false);
      return;
    }
    // Soft refresh: keep previous list visible (no spinner flash on tab switch).
    if (!hasData.current) setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (filter === "unread") qs.set("unreadOnly", "true");
      if (query) qs.set("search", query);
      if (overseeStaff) qs.set("staffId", overseeStaff.id);
      if (selectedPhoneNumberId) qs.set("phoneNumberId", selectedPhoneNumberId);
      const { conversations: next } = await api<{ conversations: Conversation[] }>(`/conversations?${qs}`);
      if (gen !== requestGen.current) return;
      setConversations(next);
      hasData.current = true;
      setError(null);
    } catch (e) {
      if (gen !== requestGen.current) return;
      setError((e as Error).message);
    } finally {
      if (gen === requestGen.current) setLoading(false);
    }
  }, [filter, query, overseeStaff, scopeKey, selectedPhoneNumberId, noAccess, setConversation]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const listRef = useRef(conversations);
  listRef.current = conversations;

  useRealtime<Conversation & { sharedInbox?: boolean }>("conversation:update", (c) => {
    if (selectedPhoneNumberId && c.waPhoneNumberId && c.waPhoneNumberId !== selectedPhoneNumberId) {
      return;
    }
    const prev = listRef.current;
    const exists = prev.some((x) => x.id === c.id);
    if (!exists) {
      if (c.sharedInbox) void load();
      return;
    }
    const without = prev.filter((x) => x.id !== c.id);
    if (filter === "unread" && !c.unreadCount) {
      setConversations(without);
      return;
    }
    setConversations([c, ...without]);
  });

  const toggleCheck = (contactId: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(contactId)) next.delete(contactId);
      else next.add(contactId);
      return next;
    });
  };

  const leaveSelectMode = () => {
    setSelecting(false);
    setCheckedIds(new Set());
    setAssignOpen(false);
  };

  const selectedLabel = () => {
    const known = conversations.filter((c) => checkedIds.has(c.contact.id));
    if (known.length === 1) {
      return known[0].contact.name ?? formatPhone(known[0].contact.phone);
    }
    return `${checkedIds.size} people`;
  };

  const canSelect = !overseeStaff && conversations.length > 0;

  const paneShell = isDesktop
    ? {
        width: 380,
        flexGrow: 0,
        flexShrink: 0,
        alignSelf: "stretch" as const,
        backgroundColor: colors.card,
        borderRightWidth: 1,
        borderRightColor: colors.border,
      }
    : styles.panel;

  if (isDesktop && newChatOpen) {
    return (
      <View style={{ flex: 1, flexDirection: "row", alignSelf: "stretch", backgroundColor: colors.bg }}>
        <View style={paneShell}>
          <NewChatPanel embedded onClose={() => setNewChatOpen(false)} />
        </View>
        <View style={{ flex: 1, minWidth: 0, alignSelf: "stretch" }}>
          {conversationId ? (
            <ChatPane
              key={conversationId}
              conversationId={conversationId}
              groupId={groupId}
              showHeader
              onMembershipChanged={() => void load()}
            />
          ) : (
            <ChatEmptyState />
          )}
        </View>
      </View>
    );
  }

  const listPane = (
    <View style={paneShell}>
      {isDesktop && (
        <View
          style={[
            styles.panelHeader,
            {
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingBottom: 4,
              gap: 8,
            },
          ]}
        >
          <Text style={{ fontSize: 22, fontWeight: "700", color: colors.text, flex: 1 }} numberOfLines={1}>
            {overseeStaff ? `${overseeStaff.name}'s chats` : "Chats"}
          </Text>
          {!overseeStaff && (
            <Pressable
              onPress={() => setNewChatOpen(true)}
              accessibilityLabel="New chat"
              style={({ pressed }) => [
                {
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                  borderRadius: 20,
                  backgroundColor: colors.primary,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Ionicons name="create-outline" size={18} color="#fff" />
              <Text style={{ color: "#fff", fontWeight: "600", fontSize: 13 }}>New chat</Text>
            </Pressable>
          )}
        </View>
      )}
      <NumberSwitcher onSwitched={() => setConversation(null)} />
      <OverseeBanner area="inbox" />
      {noAccess ? (
        <NoLineAccessState />
      ) : null}
      {!overseeStaff ? (
        <Banner tone="info">
          These customers are not in a group yet. The whole team can see them here and add them to a group. Group replies
          stay under Groups.
        </Banner>
      ) : null}
      <View style={[styles.panelHeader, { flexDirection: "row", alignItems: "center", gap: 8 }]}>
        <View style={{ flex: 1 }}>
          <Field
            value={search}
            onChangeText={setSearch}
            placeholder="Search name or phone"
            containerStyle={{ marginBottom: 0 }}
          />
        </View>
        {canSelect ? (
          <Button
            title={selecting ? "Done" : "Select"}
            variant="ghost"
            onPress={() => {
              if (selecting) leaveSelectMode();
              else setSelecting(true);
            }}
          />
        ) : null}
      </View>
      <Segmented
        options={[
          { value: "all", label: "All" },
          { value: "unread", label: "Unread" },
        ]}
        value={filter}
        onChange={setFilter}
      />
      {selecting && checkedIds.size > 0 ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 12,
            paddingVertical: 8,
            backgroundColor: "#ECF7F5",
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: colors.border,
          }}
        >
          <Text style={{ flex: 1, color: colors.text, fontWeight: "600" }}>
            {checkedIds.size} selected
          </Text>
          <Button title="Clear" variant="ghost" onPress={() => setCheckedIds(new Set())} />
          <Button title="Add to group" icon="people" onPress={() => setAssignOpen(true)} />
        </View>
      ) : selecting ? (
        <Text style={[styles.subtitle, { paddingHorizontal: 16, paddingBottom: 6 }]}>
          Tick chats, then Add to group. They leave Inbox when they join a group.
        </Text>
      ) : null}
      <ErrorText>{error}</ErrorText>
      <ConversationList
        conversations={conversations}
        refreshing={loading}
        onRefresh={load}
        selectedId={isDesktop && !selecting ? conversationId : null}
        selectionMode={selecting}
        checkedIds={checkedIds}
        onToggleCheck={toggleCheck}
        emptySubtitle="No ungrouped chats yet. Start a new chat, or open Groups for people already in a group."
      />
      {!isDesktop && !overseeStaff && !selecting && (
        <Fab icon="create" label="New chat" onPress={() => router.push("/new-chat")} />
      )}
      <GroupAssignSheet
        visible={assignOpen}
        mode="add"
        contactIds={[...checkedIds]}
        contactLabel={selectedLabel()}
        onClose={() => setAssignOpen(false)}
        onDone={() => {
          leaveSelectMode();
          void load();
        }}
      />
    </View>
  );

  if (isDesktop) {
    return (
      <View style={{ flex: 1, flexDirection: "row", alignSelf: "stretch", backgroundColor: colors.bg }}>
        {listPane}
        <View style={{ flex: 1, minWidth: 0, alignSelf: "stretch" }}>
          {conversationId ? (
            <ChatPane
              key={conversationId}
              conversationId={conversationId}
              groupId={groupId}
              showHeader
              onMembershipChanged={() => void load()}
            />
          ) : (
            <ChatEmptyState />
          )}
        </View>
      </View>
    );
  }

  return <Screen>{listPane}</Screen>;
}
