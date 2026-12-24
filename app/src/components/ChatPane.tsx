import { useCallback, useEffect, useRef, useState } from "react";
import { FlatList, Image, Platform, Pressable, StatusBar, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar as ExpoStatusBar } from "expo-status-bar";
import { api } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useIsDesktop } from "@/lib/layout";
import { useDesktopChat } from "@/lib/desktopChat";
import { useUnreadBadges } from "@/lib/unreadBadges";
import type { ComposePayload, Conversation, Message } from "@/lib/types";
import { formatPhone } from "@/lib/format";
import { Composer } from "@/components/Composer";
import { MessageBubble } from "@/components/MessageBubble";
import { GroupAssignSheet } from "@/components/GroupAssignSheet";
import {
  Banner,
  Button,
  colors,
  confirm,
  ErrorText,
  Field,
  IconButton,
  KeyboardAvoid,
  Loading,
  notify,
  Sheet,
} from "@/components/ui";

export function ChatPane({
  conversationId,
  groupId,
  showHeader = true,
  showBack = true,
  onMembershipChanged,
}: {
  conversationId: string;
  groupId?: string;
  /** Desktop split already has chrome; mobile route can show a compact header strip. */
  showHeader?: boolean;
  /** Hide the in-header back when a parent already provides one (desktop group detail). */
  showBack?: boolean;
  /** Inbox or group list should reload after this person joins or leaves a group. */
  onMembershipChanged?: () => void;
}) {
  const isDesktop = useIsDesktop();
  const insets = useSafeAreaInsets();
  const { setConversation } = useDesktopChat();
  const { refresh: refreshUnread } = useUnreadBadges();
  const [conversation, setLocalConversation] = useState<Conversation | null>(null);
  const [groups, setGroups] = useState<{ id: string; name: string }[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [memberArchived, setMemberArchived] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const loadingOlder = useRef(false);

  const markRead = useCallback(() => {
    void api(`/conversations/${conversationId}/read`, { method: "POST" })
      .then(() => refreshUnread())
      .catch(() => undefined);
  }, [conversationId, refreshUnread]);

  const load = useCallback(async () => {
    setLocalConversation(null);
    setMessages([]);
    setError(null);
    setMemberArchived(false);
    try {
      const [c, m] = await Promise.all([
        api<{ conversation: Conversation; groups: { id: string; name: string }[] }>(
          `/conversations/${conversationId}`,
        ),
        api<{ messages: Message[]; hasMore: boolean }>(`/conversations/${conversationId}/messages?limit=50`),
      ]);
      setLocalConversation(c.conversation);
      setGroups(c.groups);
      setMessages(m.messages);
      setHasMore(m.hasMore);
      markRead();

      const gid = groupId ?? c.groups[0]?.id;
      if (gid) {
        try {
          const { members } = await api<{ members: { contactId: string; archivedAt?: string | null }[] }>(
            `/groups/${gid}/members?archived=all&take=500`,
          );
          const row = members.find((x) => x.contactId === c.conversation.contact.id);
          setMemberArchived(!!row?.archivedAt);
        } catch {
          /* optional */
        }
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }, [conversationId, groupId, markRead]);

  useEffect(() => {
    load();
  }, [load]);

  const loadOlder = async () => {
    if (!hasMore || loadingOlder.current || !messages.length) return;
    loadingOlder.current = true;
    try {
      const m = await api<{ messages: Message[]; hasMore: boolean }>(
        `/conversations/${conversationId}/messages?limit=50&before=${encodeURIComponent(messages[0].createdAt)}`,
      );
      setMessages((prev) => [...m.messages, ...prev]);
      setHasMore(m.hasMore);
    } finally {
      loadingOlder.current = false;
    }
  };

  const upsert = (m: Message) => {
    if (m.conversationId !== conversationId) return;
    setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev.map((x) => (x.id === m.id ? m : x)) : [...prev, m]));
  };

  useRealtime<Message>("message:new", (m) => {
    upsert(m);
    if (m.conversationId === conversationId && m.direction === "INBOUND") {
      markRead();
      setLocalConversation((c) => (c ? { ...c, windowOpen: true, lastInboundAt: m.createdAt } : c));
    }
  });
  useRealtime<Message>("message:update", upsert);

  const send = async (payload: ComposePayload) => {
    const { message } = await api<{ message: Message }>(`/conversations/${conversationId}/messages`, {
      body: { ...payload, groupId },
    });
    upsert(message);
  };

  const goBack = () => {
    if (isDesktop) setConversation(null);
    else if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  const archiveTargetGroupId = groupId ?? groups[0]?.id;
  const sourceGroupName = groups.find((g) => g.id === archiveTargetGroupId)?.name ?? groups[0]?.name;
  const inGroup = groups.length > 0 && !!archiveTargetGroupId;

  const openAssign = () => {
    setMenuOpen(false);
    setAssignOpen(true);
  };

  const openRename = () => {
    if (!conversation) return;
    setMenuOpen(false);
    setRenameValue(conversation.contact.name ?? "");
    setRenameError(null);
    setRenaming(true);
  };

  const saveRename = async () => {
    if (!conversation) return;
    setRenameBusy(true);
    setRenameError(null);
    try {
      const { contact } = await api<{ contact: { id: string; name: string | null } }>(
        `/contacts/${conversation.contact.id}`,
        { method: "PATCH", body: { name: renameValue.trim() } },
      );
      setLocalConversation((c) =>
        c ? { ...c, contact: { ...c.contact, name: contact.name } } : c,
      );
      setRenaming(false);
      notify("Name saved", contact.name ? `${contact.name} was updated.` : "Name cleared.");
    } catch (e) {
      setRenameError((e as Error).message);
    } finally {
      setRenameBusy(false);
    }
  };

  const toggleArchiveInGroup = async () => {
    if (!conversation || !archiveTargetGroupId) return;
    setMenuOpen(false);
    const label = conversation.contact.name ?? formatPhone(conversation.contact.phone);
    if (memberArchived) {
      try {
        await api(`/groups/${archiveTargetGroupId}/members/${conversation.contact.id}/unarchive`, { method: "POST" });
        setMemberArchived(false);
        notify("Unarchived", `${label} is active in the group again.`);
      } catch (e) {
        notify("Could not unarchive", (e as Error).message);
      }
      return;
    }
    if (
      !(await confirm(
        "Archive in group",
        `${label} will stop receiving group broadcasts until unarchived.`,
        "Archive",
      ))
    ) {
      return;
    }
    try {
      await api(`/groups/${archiveTargetGroupId}/members/${conversation.contact.id}/archive`, { method: "POST" });
      setMemberArchived(true);
      notify("Archived", `${label} was archived in this group.`);
      if (isDesktop) setConversation(null);
    } catch (e) {
      notify("Could not archive", (e as Error).message);
    }
  };

  if (error) {
    return (
      <View style={{ flex: 1, justifyContent: "center", padding: 24 }}>
        <ErrorText>{error}</ErrorText>
      </View>
    );
  }
  if (!conversation) return <Loading />;

  const title = conversation.contact.name ?? formatPhone(conversation.contact.phone);
  const reversed = [...messages].reverse();
  // Full-screen mobile chat draws under the status bar (edge-to-edge APK).
  const headerTopPad =
    showBack && !isDesktop
      ? Math.max(insets.top, Platform.OS === "android" ? StatusBar.currentHeight ?? 0 : 0) + 8
      : 10;

  return (
    <View style={{ flex: 1, backgroundColor: "#ECE5DD" }}>
      {showBack && !isDesktop ? <ExpoStatusBar style="dark" /> : null}
      {menuOpen ? (
        <Pressable
          accessibilityLabel="Dismiss menu"
          onPress={() => setMenuOpen(false)}
          style={[StyleSheet.absoluteFill, { zIndex: 15 }]}
        />
      ) : null}
      {showHeader && (
        <View
          style={{
            backgroundColor: colors.card,
            paddingHorizontal: 8,
            paddingTop: headerTopPad,
            paddingBottom: 10,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            zIndex: 20,
          }}
        >
          {showBack ? <IconButton icon="arrow-back" color={colors.text} label="Back" onPress={goBack} /> : null}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontSize: 16, fontWeight: "600", color: colors.text }} numberOfLines={1}>
              {title}
            </Text>
            <Text style={{ color: colors.muted, fontSize: 12, marginTop: 2 }} numberOfLines={1}>
              {formatPhone(conversation.contact.phone)}
              {groups.length ? ` · Groups: ${groups.map((g) => g.name).join(", ")}` : ""}
              {memberArchived ? " · Archived" : ""}
            </Text>
          </View>
          {!inGroup ? (
            <Pressable
              onPress={openAssign}
              accessibilityLabel="Add to group"
              style={({ pressed }) => [
                {
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 16,
                  backgroundColor: colors.primary,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Ionicons name="people" size={16} color="#fff" />
              <Text style={{ color: "#fff", fontWeight: "600", fontSize: 13 }}>Add to group</Text>
            </Pressable>
          ) : null}
          <View style={{ position: "relative", zIndex: 25 }}>
            <IconButton
              icon="ellipsis-vertical"
              label="Chat menu"
              onPress={() => setMenuOpen((o) => !o)}
            />
            {menuOpen ? (
              <View
                style={{
                  position: "absolute",
                  top: 36,
                  right: 0,
                  minWidth: 200,
                  backgroundColor: colors.card,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: colors.border,
                  paddingVertical: 4,
                  shadowColor: "#000",
                  shadowOpacity: 0.18,
                  shadowRadius: 10,
                  shadowOffset: { width: 0, height: 4 },
                  elevation: 8,
                }}
              >
                <Pressable
                  onPress={openRename}
                  style={({ pressed }) => [
                    { paddingHorizontal: 14, paddingVertical: 12, opacity: pressed ? 0.7 : 1 },
                  ]}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <Ionicons name="create-outline" size={18} color={colors.text} />
                    <Text style={{ color: colors.text, fontSize: 14, fontWeight: "500" }}>Edit name</Text>
                  </View>
                </Pressable>
                {inGroup ? (
                  <>
                    <Pressable
                      onPress={openAssign}
                      style={({ pressed }) => [
                        { paddingHorizontal: 14, paddingVertical: 12, opacity: pressed ? 0.7 : 1 },
                      ]}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                        <Ionicons name="swap-horizontal" size={18} color={colors.text} />
                        <Text style={{ color: colors.text, fontSize: 14, fontWeight: "500" }}>Move to group</Text>
                      </View>
                    </Pressable>
                    <Pressable
                      onPress={toggleArchiveInGroup}
                      style={({ pressed }) => [
                        { paddingHorizontal: 14, paddingVertical: 12, opacity: pressed ? 0.7 : 1 },
                      ]}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                        <Ionicons
                          name={memberArchived ? "arrow-undo-outline" : "archive-outline"}
                          size={18}
                          color={colors.text}
                        />
                        <Text style={{ color: colors.text, fontSize: 14, fontWeight: "500" }}>
                          {memberArchived ? "Unarchive in group" : "Archive in group"}
                        </Text>
                      </View>
                    </Pressable>
                  </>
                ) : null}
              </View>
            ) : null}
          </View>
        </View>
      )}
      {!showHeader && (
        <View style={{ backgroundColor: colors.card, paddingHorizontal: 12, paddingVertical: 6 }}>
          <Text style={{ color: colors.muted, fontSize: 12 }}>
            {formatPhone(conversation.contact.phone)}
            {groups.length ? ` · Groups: ${groups.map((g) => g.name).join(", ")}` : ""}
          </Text>
        </View>
      )}
      {conversation.contact.optedOut && (
        <Banner>This contact replied STOP and has opted out. They will not receive messages.</Banner>
      )}
      {memberArchived && (
        <Banner tone="info">Archived in this group — they will not receive group broadcasts until unarchived.</Banner>
      )}
      <KeyboardAvoid style={{ flex: 1 }} offset={0}>
        <FlatList
          style={{ flex: 1 }}
          data={reversed}
          inverted
          keyExtractor={(m) => m.id}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          renderItem={({ item }) => <MessageBubble m={item} />}
          onEndReached={loadOlder}
          onEndReachedThreshold={0.3}
          contentContainerStyle={{ flexGrow: 1, paddingVertical: 8 }}
        />
        <Composer
          draftKey={`${conversation.id}:${conversation.waPhoneNumberId ?? "default"}`}
          onSend={send}
          freeFormAllowed={conversation.windowOpen}
          windowNotice={
            conversation.contact.optedOut
              ? undefined
              : conversation.windowOpen
                ? conversation.windowExpiresAt
                  ? `Window open — expires at ${new Date(conversation.windowExpiresAt).toLocaleString()}`
                  : "Window open — free-form messages allowed"
                : conversation.lastInboundAt
                  ? "Window expired — approved template required. Tap the document icon and choose a utility template."
                  : "Unknown — eligibility cannot be confirmed. Tap the document icon and send an approved utility template."
          }
          disabledReason={conversation.contact.optedOut ? "Messaging disabled: contact opted out." : undefined}
        />
      </KeyboardAvoid>
      <GroupAssignSheet
        visible={assignOpen}
        mode={inGroup ? "move" : "add"}
        contactId={conversation.contact.id}
        contactLabel={title}
        sourceGroupId={inGroup ? archiveTargetGroupId : undefined}
        sourceGroupName={sourceGroupName}
        onClose={() => setAssignOpen(false)}
        onDone={({ targetId, targetName }) => {
          setAssignOpen(false);
          if (inGroup && archiveTargetGroupId) {
            setGroups((prev) => {
              const without = prev.filter((g) => g.id !== archiveTargetGroupId);
              if (without.some((g) => g.id === targetId)) return without;
              return [...without, { id: targetId, name: targetName }];
            });
          } else {
            setGroups((prev) =>
              prev.some((g) => g.id === targetId) ? prev : [...prev, { id: targetId, name: targetName }],
            );
          }
          onMembershipChanged?.();
        }}
      />
      <Sheet
        visible={renaming}
        title="Edit name"
        onClose={() => {
          if (renameBusy) return;
          setRenaming(false);
          setRenameError(null);
        }}
      >
        <Text style={{ color: colors.muted, fontSize: 13, marginBottom: 12 }}>
          {formatPhone(conversation.contact.phone)}
        </Text>
        <Field
          label="Display name"
          value={renameValue}
          onChangeText={setRenameValue}
          placeholder="Name shown in this app"
          autoFocus
        />
        <ErrorText>{renameError}</ErrorText>
        <Button title="Save" onPress={saveRename} loading={renameBusy} />
      </Sheet>
    </View>
  );
}

export function ChatEmptyState({
  title = "SeySend",
  subtitle = "Select a conversation from the list, or start a new chat to message a customer on WhatsApp.",
}: {
  title?: string;
  subtitle?: string;
} = {}) {
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: "#F0F4F8",
        alignItems: "center",
        justifyContent: "center",
        padding: 32,
      }}
    >
      <Image
        source={require("../../assets/brand/seysend-app-light-512.png")}
        style={{ width: 64, height: 64, marginBottom: 14 }}
        resizeMode="contain"
        accessibilityLabel="SeySend logo"
      />
      <Text style={{ fontSize: 22, fontWeight: "700", color: colors.primaryDark, marginBottom: 8 }}>{title}</Text>
      <Text style={{ fontSize: 14, color: colors.muted, textAlign: "center", maxWidth: 360 }}>{subtitle}</Text>
    </View>
  );
}
