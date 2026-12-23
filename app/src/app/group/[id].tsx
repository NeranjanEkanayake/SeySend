import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router, Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useIsDesktop } from "@/lib/layout";
// Keyboard avoid uses shared KeyboardAvoid — do not import @react-navigation/elements here.
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useRealtime } from "@/lib/realtime";
import { useDesktopChat } from "@/lib/desktopChat";
import type { Broadcast, ComposePayload, Conversation, Group, GroupMember, SavedContact } from "@/lib/types";
import { formatDateTime, formatPhone } from "@/lib/format";
import { ConversationList } from "@/components/ConversationList";
import { GroupAssignSheet } from "@/components/GroupAssignSheet";
import { Composer } from "@/components/Composer";
import { ExpandableMessageText, WaMediaBlock } from "@/components/MessageBubble";
import {
  Avatar,
  Banner,
  Button,
  colors,
  confirm,
  EmptyState,
  ErrorText,
  Field,
  IconButton,
  KeyboardAvoid,
  notify,
  Screen,
  Segmented,
  Sheet,
  styles,
} from "@/components/ui";
import { Ionicons } from "@expo/vector-icons";

type Tab = "chats" | "members" | "broadcast";

export default function GroupScreen() {
  const { id, tab: initialTab, unread } = useLocalSearchParams<{ id: string; tab?: Tab; unread?: string }>();
  const [group, setGroup] = useState<(Group & { createdById: string }) | null>(null);
  const [tab, setTab] = useState<Tab>(initialTab ?? "chats");
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const preferUnread = unread === "1" || unread === "true";

  const loadGroup = useCallback(async () => {
    try {
      setGroup((await api<{ group: Group & { createdById: string } }>(`/groups/${id}`)).group);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);

  useEffect(() => {
    loadGroup();
  }, [loadGroup]);

  const openEdit = () => {
    if (!group) return;
    setEditName(group.name);
    setEditDescription(group.description ?? "");
    setEditing(true);
  };

  const saveEdit = async () => {
    if (!editName.trim()) return;
    setSaving(true);
    try {
      const { group: updated } = await api<{ group: Group & { createdById: string } }>(`/groups/${id}`, {
        method: "PATCH",
        body: { name: editName.trim(), description: editDescription.trim() || undefined },
      });
      setGroup((prev) => (prev ? { ...prev, ...updated } : updated));
      setEditing(false);
      notify("Group updated", `${updated.name} was saved.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Screen>
      <Stack.Screen
        options={{
          title: group ? `${group.name} (${group.memberCount})` : "Group",
          headerRight: () => (
            <IconButton icon="create-outline" label="Edit group name" onPress={openEdit} />
          ),
        }}
      />
      <ErrorText>{error}</ErrorText>
      {group?.archivedAt ? (
        <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
          <Banner tone="info">This group is archived. Chats are kept. Restore it to use it with the active groups.</Banner>
          <Button
            title="Restore group"
            icon="arrow-undo-outline"
            onPress={async () => {
              try {
                await api(`/groups/${id}/restore`, { method: "POST" });
                await loadGroup();
                notify("Group restored", `${group.name} is in the active list again.`);
              } catch (e) {
                notify("Could not restore", (e as Error).message);
              }
            }}
          />
        </View>
      ) : null}
      <Segmented
        options={[
          { value: "chats", label: "Chats" },
          { value: "members", label: "Members" },
          { value: "broadcast", label: "Send to group" },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === "chats" && <GroupChats groupId={id} preferUnread={preferUnread} />}
      {tab === "members" && <Members groupId={id} groupName={group?.name ?? "this group"} onChanged={loadGroup} />}
      {tab === "broadcast" && group && <Broadcasts group={group} />}
      <Sheet visible={editing} title="Edit group" onClose={() => setEditing(false)}>
        <Field label="Group name" value={editName} onChangeText={setEditName} placeholder="Group name" />
        <Field
          label="Description (optional)"
          value={editDescription}
          onChangeText={setEditDescription}
          placeholder="Short description"
        />
        <Button title="Save" onPress={saveEdit} loading={saving} disabled={!editName.trim()} />
      </Sheet>
    </Screen>
  );
}

/* ---------- Chats: each member's private thread ---------- */

export function GroupChats({
  groupId,
  preferUnread = true,
  selectedId,
}: {
  groupId: string;
  preferUnread?: boolean;
  selectedId?: string | null;
}) {
  const [filter, setFilter] = useState<"all" | "unread">(preferUnread ? "unread" : "all");
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [archived, setArchived] = useState<Conversation[]>([]);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const requestGen = useRef(0);

  const load = useCallback(async () => {
    const gen = ++requestGen.current;
    setLoading(true);
    try {
      const activeQs = new URLSearchParams();
      if (filter === "unread") activeQs.set("unreadOnly", "true");
      const archivedQs = new URLSearchParams({ archived: "1" });
      const [activeRes, archivedRes] = await Promise.all([
        api<{ conversations: Conversation[] }>(`/groups/${groupId}/conversations?${activeQs}`),
        api<{ conversations: Conversation[] }>(`/groups/${groupId}/conversations?${archivedQs}`),
      ]);
      if (gen !== requestGen.current) return;
      setConversations(activeRes.conversations);
      setArchived(archivedRes.conversations);
    } finally {
      if (gen === requestGen.current) setLoading(false);
    }
  }, [groupId, filter]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  useRealtime<Conversation>("conversation:update", () => {
    load();
  });

  return (
    <View style={{ flex: 1 }}>
      <Segmented
        options={[
          { value: "unread", label: "New messages" },
          { value: "all", label: "All chats" },
        ]}
        value={filter}
        onChange={setFilter}
      />
      <ConversationList
        conversations={conversations}
        refreshing={loading}
        onRefresh={load}
        groupId={groupId}
        selectedId={selectedId}
        emptySubtitle={
          filter === "unread"
            ? "No unread messages in this group. Switch to All chats to browse every member thread."
            : "Member chats appear here after someone messages or you message them. Add people under the Members tab first."
        }
      />
      <Pressable
        onPress={() => setArchivedOpen((o) => !o)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: colors.border,
          backgroundColor: colors.bg,
        }}
      >
        <Ionicons name={archivedOpen ? "chevron-down" : "chevron-forward"} size={18} color={colors.muted} />
        <Ionicons name="archive-outline" size={18} color={colors.muted} />
        <Text style={[styles.subtitle, { flex: 1, fontWeight: "600", color: colors.text }]}>
          Archived chats{archived.length ? ` (${archived.length})` : ""}
        </Text>
      </Pressable>
      {archivedOpen ? (
        <View style={{ maxHeight: 280, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }}>
          <ConversationList
            conversations={archived}
            refreshing={false}
            onRefresh={load}
            groupId={groupId}
            selectedId={selectedId}
            emptySubtitle="No archived members yet. Archive someone from Members or the chat menu."
          />
        </View>
      ) : null}
    </View>
  );
}

/* ---------- Members ---------- */

function parseContacts(raw: string) {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [phone, ...rest] = line.split(/[,\t;]/);
      return { phone: phone.trim(), name: rest.join(" ").trim() || undefined };
    });
}

export function Members({
  groupId,
  groupName,
  onChanged,
}: {
  groupId: string;
  groupName: string;
  onChanged: () => void;
}) {
  const { isManager } = useAuth();
  const isDesktop = useIsDesktop();
  const { openChat: openDesktopChat } = useDesktopChat();
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [total, setTotal] = useState(0);
  const [membersHasMore, setMembersHasMore] = useState(false);
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const [raw, setRaw] = useState("");
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [directory, setDirectory] = useState<SavedContact[]>([]);
  const [dirHasMore, setDirHasMore] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [dirSearch, setDirSearch] = useState("");
  const [dirLoading, setDirLoading] = useState(false);
  const [dirLoadingMore, setDirLoadingMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  /** Selected members in the list (for move-to-group). */
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [moving, setMoving] = useState(false);
  const [otherGroups, setOtherGroups] = useState<Group[]>([]);
  const [moveTargetId, setMoveTargetId] = useState<string | null>(null);
  const [moveMode, setMoveMode] = useState<"existing" | "new">("existing");
  const [moveStep, setMoveStep] = useState<"choose" | "review">("choose");
  const [moveError, setMoveError] = useState<string | null>(null);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupDesc, setNewGroupDesc] = useState("");
  const [moveBusy, setMoveBusy] = useState(false);
  const [moveOne, setMoveOne] = useState<GroupMember | null>(null);
  const [renaming, setRenaming] = useState<GroupMember | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  /** Bumped on a fresh member/directory load so a stale page cannot append onto a new search. */
  const listGen = useRef(0);
  const dirGen = useRef(0);
  const loadingMoreLock = useRef(false);
  const dirLoadingMoreLock = useRef(false);

  const MEMBER_PAGE = 50;
  const DIR_PAGE = 50;

  const load = useCallback(
    async (skip = 0) => {
      if (skip > 0) {
        if (loadingMoreLock.current) return;
        loadingMoreLock.current = true;
        setLoadingMore(true);
      }
      const gen = skip ? listGen.current : ++listGen.current;
      try {
        const qs = new URLSearchParams({ skip: String(skip), take: String(MEMBER_PAGE) });
        if (search.trim()) qs.set("search", search.trim());
        const res = await api<{ total?: number; hasMore?: boolean; members: GroupMember[] }>(
          `/groups/${groupId}/members?${qs}`,
        );
        if (gen !== listGen.current) return;
        if (typeof res.total === "number") setTotal(res.total);
        const more =
          typeof res.hasMore === "boolean"
            ? res.hasMore
            : typeof res.total === "number"
              ? skip + res.members.length < res.total
              : res.members.length === MEMBER_PAGE;
        setMembersHasMore(more);
        setMembers((prev) => {
          if (!skip) return res.members;
          if (prev.length !== skip) return prev;
          // Dedupes offset-page overlap when another laptop adds/moves members concurrently.
          const seen = new Set(prev.map((m) => m.contactId));
          return [...prev, ...res.members.filter((m) => !seen.has(m.contactId))];
        });
      } finally {
        if (skip > 0) {
          loadingMoreLock.current = false;
          setLoadingMore(false);
        }
      }
    },
    [groupId, search],
  );

  useEffect(() => {
    const t = setTimeout(() => load(0), 300);
    return () => clearTimeout(t);
  }, [load]);

  const loadDirectory = useCallback(async (q: string, skip = 0, append = false) => {
    if (append) {
      if (dirLoadingMoreLock.current) return;
      dirLoadingMoreLock.current = true;
      setDirLoadingMore(true);
    } else {
      setDirLoading(true);
    }
    const gen = append ? dirGen.current : ++dirGen.current;
    try {
      const qs = new URLSearchParams({ limit: String(DIR_PAGE), skip: String(skip) });
      if (q.trim()) qs.set("search", q.trim());
      const page = await api<{ contacts: SavedContact[]; hasMore: boolean }>(`/contacts?${qs}`);
      if (gen !== dirGen.current) return;
      setDirectory((prev) => {
        if (!append) return page.contacts;
        if (prev.length !== skip) return prev;
        const seen = new Set(prev.map((c) => c.id));
        return [...prev, ...page.contacts.filter((c) => !seen.has(c.id))];
      });
      setDirHasMore(page.hasMore);
    } catch (e) {
      if (gen !== dirGen.current) return;
      setResult((e as Error).message);
    } finally {
      if (gen === dirGen.current) {
        if (append) {
          dirLoadingMoreLock.current = false;
          setDirLoadingMore(false);
        } else {
          setDirLoading(false);
        }
      }
    }
  }, []);

  useEffect(() => {
    if (!adding) return;
    const t = setTimeout(() => loadDirectory(dirSearch), 250);
    return () => clearTimeout(t);
  }, [adding, dirSearch, loadDirectory]);

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleChecked = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const destinationName = () =>
    moveMode === "new"
      ? newGroupName.trim()
      : (otherGroups.find((g) => g.id === moveTargetId)?.name ?? "");

  const selectedLabels = () => {
    const known = members.filter((m) => checkedIds.has(m.contactId));
    const labels = known.map((m) => m.name ?? formatPhone(m.phone));
    const hidden = checkedIds.size - known.length;
    if (hidden > 0) labels.push(`${hidden} more`);
    return labels;
  };

  const closeMove = () => {
    if (moveBusy) return;
    setMoving(false);
    setMoveStep("choose");
    setMoveError(null);
  };

  const openMoveSheet = async () => {
    if (!checkedIds.size) return;
    setMoving(true);
    setMoveStep("choose");
    setMoveError(null);
    setMoveMode("existing");
    setMoveTargetId(null);
    setNewGroupName("");
    setNewGroupDesc("");
    try {
      const { groups } = await api<{ groups: Group[] }>("/groups");
      setOtherGroups(groups.filter((g) => g.id !== groupId));
    } catch (e) {
      setMoveError((e as Error).message);
      setOtherGroups([]);
    }
  };

  const reviewMove = () => {
    if (moveMode === "existing" && !moveTargetId) {
      setMoveError("Choose the group they should join, or switch to New group.");
      return;
    }
    if (moveMode === "new" && !newGroupName.trim()) {
      setMoveError("Enter a name for the new group.");
      return;
    }
    setMoveError(null);
    setMoveStep("review");
  };

  const confirmMove = async () => {
    const contactIds = [...checkedIds];
    const destination = destinationName();
    if (!contactIds.length || !destination) return;
    setMoveBusy(true);
    setMoveError(null);
    try {
      const { moved, targetGroup } = await api<{
        moved: number;
        targetGroup: { id: string; name: string };
      }>(`/groups/${groupId}/members/move`, {
        method: "POST",
        body:
          moveMode === "new"
            ? {
                contactIds,
                newGroup: { name: newGroupName.trim(), description: newGroupDesc.trim() || undefined },
              }
            : { contactIds, targetGroupId: moveTargetId },
      });
      setMoving(false);
      setMoveStep("choose");
      setCheckedIds(new Set());
      load(0);
      onChanged();
      await notify(
        "Members moved",
        `${moved} member${moved === 1 ? "" : "s"} left ${groupName} and joined ${targetGroup.name}. Their chats are still saved.`,
      );
    } catch (e) {
      setMoveError((e as Error).message);
    } finally {
      setMoveBusy(false);
    }
  };

  const add = async () => {
    const contacts = parseContacts(raw);
    const contactIds = [...selectedIds];
    if (!contacts.length && !contactIds.length) return;
    setSaving(true);
    try {
      const r = await api<{ added: number; alreadyMembers: number; invalid: string[] }>(`/groups/${groupId}/members`, {
        body: {
          ...(contacts.length ? { contacts } : {}),
          ...(contactIds.length ? { contactIds } : {}),
        },
      });
      const addedLine =
        r.added > 0
          ? `Added ${r.added} member${r.added === 1 ? "" : "s"}.`
          : "No new members were added.";
      const alreadyLine = r.alreadyMembers ? ` ${r.alreadyMembers} already in this group.` : "";
      const invalidLine = r.invalid.length
        ? ` ${r.invalid.length} number${r.invalid.length === 1 ? "" : "s"} could not be saved: ${r.invalid.slice(0, 5).join(", ")}.`
        : "";
      const summary = `${addedLine}${alreadyLine}${invalidLine}`;
      setResult(summary);
      notify(r.added > 0 ? "Members added" : "No members added", summary);
      setRaw("");
      setSelectedIds(new Set());
      load(0);
      onChanged();
    } catch (e) {
      setResult((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const archiveMember = async (m: GroupMember) => {
    if (
      !(await confirm(
        "Archive member",
        `${m.name ?? formatPhone(m.phone)} will stop receiving group messages. You can unarchive them later.`,
        "Archive",
      ))
    ) {
      return;
    }
    await api(`/groups/${groupId}/members/${m.contactId}/archive`, { method: "POST" });
    load(0);
    onChanged();
    notify(
      "Member archived",
      `${m.name ?? formatPhone(m.phone)} will not receive group messages until you unarchive them.`,
    );
  };

  const remove = async (m: GroupMember) => {
    const label = m.name ?? formatPhone(m.phone);
    if (!(await confirm("Remove member", `Remove ${label} from this group? Their contact and chat stay saved.`, "Remove")))
      return;
    await api(`/groups/${groupId}/members/${m.contactId}`, { method: "DELETE" });
    load(0);
    onChanged();
    notify("Member removed", `${label} was removed from this group.`);
  };

  const openChat = async (m: GroupMember) => {
    try {
      const conversationId =
        m.conversationId ??
        (await api<{ conversation: { id: string } }>("/conversations/start", { body: { contactId: m.contactId } })).conversation
          .id;
      openDesktopChat(conversationId, groupId);
    } catch (e) {
      notify("Could not open chat", (e as Error).message);
    }
  };

  const openRename = (m: GroupMember) => {
    setRenaming(m);
    setRenameValue(m.name ?? "");
    setRenameError(null);
  };

  const saveRename = async () => {
    if (!renaming) return;
    setRenameBusy(true);
    setRenameError(null);
    try {
      const { contact } = await api<{ contact: SavedContact }>(`/contacts/${renaming.contactId}`, {
        method: "PATCH",
        body: { name: renameValue.trim() },
      });
      setMembers((prev) =>
        prev.map((m) => (m.contactId === renaming.contactId ? { ...m, name: contact.name } : m)),
      );
      setRenaming(null);
      notify("Name saved", contact.name ? `${contact.name} was updated.` : "Name cleared.");
    } catch (e) {
      setRenameError((e as Error).message);
    } finally {
      setRenameBusy(false);
    }
  };

  const archiveGroup = async () => {
    if (
      !(await confirm(
        "Archive group",
        "This group moves to Archived groups at the bottom of the Groups list. Member chats are kept.",
        "Archive",
      ))
    ) {
      return;
    }
    await api(`/groups/${groupId}`, { method: "DELETE" });
    onChanged();
    notify("Group archived", `${groupName} is under Archived groups. Member chats are kept.`);
    if (!isDesktop) router.back();
  };

  return (
    <View style={{ flex: 1 }}>
      <View style={[styles.row, { paddingHorizontal: 12, gap: 8, alignItems: "center" }]}>
        <View style={{ flex: 1 }}>
          <Field
            value={search}
            onChangeText={setSearch}
            placeholder={`Search ${total} members`}
            containerStyle={{ marginBottom: 0 }}
          />
        </View>
        <Button title="Add" icon="person-add" onPress={() => setAdding(true)} />
      </View>
      {checkedIds.size > 0 ? (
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
          <Button title="Move to group" icon="swap-horizontal" onPress={openMoveSheet} />
        </View>
      ) : (
        <Text style={[styles.subtitle, { paddingHorizontal: 16, paddingBottom: 6 }]}>
          Use Move on a person, or tick several and choose Move to group. They leave this group. Chats stay saved.
        </Text>
      )}
      <FlatList
        data={members}
        keyExtractor={(m) => m.contactId}
        onEndReached={() => {
          if (loadingMore || loadingMoreLock.current || !membersHasMore) return;
          if (members.length > 0) void load(members.length);
        }}
        onEndReachedThreshold={0.3}
        ListEmptyComponent={
          <EmptyState
            icon="person-add-outline"
            title="No members yet"
            subtitle="Tap Add to pick saved contacts or paste phone numbers."
          />
        }
        ListFooterComponent={
          <View style={{ padding: 16 }}>
            {loadingMore ? (
              <ActivityIndicator color={colors.primary} style={{ marginBottom: 12 }} />
            ) : null}
            <Button title="Archive group" variant="ghost" onPress={archiveGroup} />
          </View>
        }
        renderItem={({ item: m }) => {
          const checked = checkedIds.has(m.contactId);
          return (
            <Pressable
              style={[styles.listItem, checked && { backgroundColor: "#F0FDF9" }]}
              onPress={() => toggleChecked(m.contactId)}
              onLongPress={() => openChat(m)}
            >
              <Ionicons
                name={checked ? "checkbox" : "square-outline"}
                size={24}
                color={checked ? colors.primary : colors.muted}
                style={{ marginRight: 10 }}
              />
              <Avatar name={m.name ?? m.phone} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.title} numberOfLines={1}>
                  {m.name ?? formatPhone(m.phone)}
                </Text>
                <Text style={styles.subtitle} numberOfLines={1}>
                  {formatPhone(m.phone)}
                  {m.optedOut ? " · Opted out" : ""}
                </Text>
              </View>
              <IconButton icon="create-outline" onPress={() => openRename(m)} label="Edit name" />
              <IconButton icon="chatbubble-outline" onPress={() => openChat(m)} label="Open chat" />
              <Pressable
                accessibilityLabel="Move to group"
                hitSlop={8}
                onPress={(e) => {
                  e.stopPropagation();
                  setMoveOne(m);
                }}
                style={({ pressed }) => [{ padding: 6, opacity: pressed ? 0.5 : 1 }]}
              >
                <Ionicons name="swap-horizontal" size={24} color={colors.primary} />
              </Pressable>
              <IconButton icon="archive-outline" onPress={() => archiveMember(m)} label="Archive" />
              {isManager ? (
                <IconButton icon="trash-outline" color={colors.danger} onPress={() => remove(m)} label="Remove" />
              ) : null}
            </Pressable>
          );
        }}
      />
      <Sheet
        visible={!!renaming}
        title="Edit name"
        onClose={() => {
          if (renameBusy) return;
          setRenaming(null);
          setRenameError(null);
        }}
      >
        <Text style={[styles.subtitle, { marginBottom: 12 }]}>
          {renaming ? formatPhone(renaming.phone) : ""}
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
      <GroupAssignSheet
        visible={!!moveOne}
        mode="move"
        contactId={moveOne?.contactId ?? ""}
        contactLabel={moveOne ? (moveOne.name ?? formatPhone(moveOne.phone)) : ""}
        sourceGroupId={groupId}
        sourceGroupName={groupName}
        onClose={() => setMoveOne(null)}
        onDone={() => {
          setMoveOne(null);
          setCheckedIds((prev) => {
            if (!moveOne) return prev;
            const next = new Set(prev);
            next.delete(moveOne.contactId);
            return next;
          });
          load(0);
          onChanged();
        }}
      />
      <Sheet
        visible={moving}
        title={moveStep === "review" ? "Confirm move" : `Move from ${groupName}`}
        onClose={closeMove}
      >
        {moveStep === "choose" ? (
          <>
            <Text style={[styles.subtitle, { marginBottom: 12 }]}>
              {checkedIds.size} member{checkedIds.size === 1 ? "" : "s"} will leave {groupName} and join the group you
              pick. Their chats stay saved.
            </Text>
            <Segmented
              options={[
                { value: "existing", label: "Existing group" },
                { value: "new", label: "New group" },
              ]}
              value={moveMode}
              onChange={(value) => {
                setMoveMode(value);
                setMoveError(null);
              }}
            />
            {moveMode === "existing" ? (
              <View
                style={{
                  maxHeight: 260,
                  marginTop: 8,
                  marginBottom: 12,
                  borderWidth: 1,
                  borderColor: colors.border,
                  borderRadius: 10,
                  overflow: "hidden",
                }}
              >
                {otherGroups.length === 0 ? (
                  <Text style={[styles.subtitle, { padding: 12 }]}>
                    No other groups yet. Switch to New group to create one.
                  </Text>
                ) : (
                  <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled">
                    {otherGroups.map((g) => {
                      const selected = moveTargetId === g.id;
                      return (
                        <Pressable
                          key={g.id}
                          style={[styles.listItem, selected && { backgroundColor: "#E9EDEF" }]}
                          onPress={() => {
                            setMoveTargetId(g.id);
                            setMoveError(null);
                          }}
                        >
                          <Ionicons
                            name={selected ? "radio-button-on" : "radio-button-off"}
                            size={22}
                            color={selected ? colors.primary : colors.muted}
                            style={{ marginRight: 10 }}
                          />
                          <View style={{ flex: 1 }}>
                            <Text style={styles.title}>{g.name}</Text>
                            <Text style={styles.subtitle}>
                              {g.memberCount} members
                              {g.description ? ` · ${g.description}` : ""}
                            </Text>
                          </View>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                )}
              </View>
            ) : (
              <View style={{ marginTop: 8 }}>
                <Field
                  label="New group name"
                  value={newGroupName}
                  onChangeText={(value) => {
                    setNewGroupName(value);
                    setMoveError(null);
                  }}
                  placeholder="e.g. VIP customers"
                  autoFocus
                />
                <Field
                  label="Description (optional)"
                  value={newGroupDesc}
                  onChangeText={setNewGroupDesc}
                />
              </View>
            )}
            {moveError ? <Banner tone="warning">{moveError}</Banner> : null}
            <Button
              title="Review move"
              onPress={reviewMove}
              disabled={moveMode === "existing" ? !moveTargetId : !newGroupName.trim()}
            />
          </>
        ) : (
          <>
            <Text style={[styles.subtitle, { marginBottom: 8 }]}>
              Move {checkedIds.size} member{checkedIds.size === 1 ? "" : "s"} from {groupName} to {destinationName()}.
            </Text>
            <Text style={{ color: colors.text, marginBottom: 8 }}>{selectedLabels().join(", ")}</Text>
            <Text style={[styles.subtitle, { marginBottom: 12 }]}>
              They leave {groupName}. Their contacts and chats stay saved.
            </Text>
            {moveError ? <Banner tone="warning">{moveError}</Banner> : null}
            <View style={[styles.row, { gap: 8 }]}>
              <Button
                title="Back"
                variant="secondary"
                onPress={() => {
                  setMoveError(null);
                  setMoveStep("choose");
                }}
                disabled={moveBusy}
                style={{ flex: 1 }}
              />
              <Button
                title="Move members"
                icon="swap-horizontal"
                onPress={confirmMove}
                loading={moveBusy}
                style={{ flex: 1 }}
              />
            </View>
          </>
        )}
      </Sheet>
      <Sheet
        visible={adding}
        title="Add members"
        onClose={() => {
          setAdding(false);
          setResult(null);
          setSelectedIds(new Set());
        }}
      >
        <Text style={[styles.subtitle, { marginBottom: 8 }]}>
          Select saved contacts (tap several), and/or paste new numbers below. Members never see each other on WhatsApp.
        </Text>
        <Field value={dirSearch} onChangeText={setDirSearch} placeholder="Search saved contacts" />
        <View
          style={{
            height: 200,
            marginBottom: 16,
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: 10,
            overflow: "hidden",
            backgroundColor: colors.card,
          }}
        >
          {dirLoading ? (
            <Text style={[styles.subtitle, { padding: 12 }]}>Loading contacts…</Text>
          ) : directory.length === 0 ? (
            <Text style={[styles.subtitle, { padding: 12 }]}>
              No saved contacts yet. Save people under Contacts, or paste numbers below.
            </Text>
          ) : (
            <FlatList
              data={directory}
              keyExtractor={(c) => c.id}
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
              style={{ flex: 1 }}
              renderItem={({ item: c }) => {
                const selected = selectedIds.has(c.id);
                const label = c.name ?? formatPhone(c.phone);
                return (
                  <Pressable style={styles.listItem} onPress={() => toggleSelected(c.id)}>
                    <Ionicons
                      name={selected ? "checkbox" : "square-outline"}
                      size={22}
                      color={selected ? colors.primary : colors.muted}
                      style={{ marginRight: 10 }}
                    />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.title}>{label}</Text>
                      <Text style={styles.subtitle}>{formatPhone(c.phone)}</Text>
                    </View>
                  </Pressable>
                );
              }}
              ListFooterComponent={
                dirHasMore ? (
                  <Pressable
                    onPress={() => void loadDirectory(dirSearch, directory.length, true)}
                    disabled={dirLoadingMore}
                    style={{ paddingVertical: 12, alignItems: "center" }}
                  >
                    <Text style={{ color: colors.primary, fontWeight: "600" }}>
                      {dirLoadingMore ? "Loading…" : "Load more contacts"}
                    </Text>
                  </Pressable>
                ) : null
              }
            />
          )}
        </View>
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: colors.border,
            paddingTop: 12,
            marginBottom: 8,
            backgroundColor: colors.card,
          }}
        >
          <Text style={[styles.subtitle, { marginBottom: 8 }]}>
            Or paste numbers (one per line: phone, optional name). Country code optional (+94 default).
          </Text>
          <TextInput
            value={raw}
            onChangeText={setRaw}
            multiline
            placeholder={"0771234567, Nimal Perera\n+94 71 234 5678, Kamala"}
            placeholderTextColor={colors.muted}
            style={[styles.input, { minHeight: 100, textAlignVertical: "top" }]}
          />
        </View>
        <Text style={[styles.subtitle, { marginVertical: 8 }]}>
          {selectedIds.size} selected · {parseContacts(raw).length} pasted
        </Text>
        {result && <Banner tone="info">{result}</Banner>}
        <Button
          title="Add to group"
          onPress={add}
          loading={saving}
          disabled={!raw.trim() && selectedIds.size === 0}
        />
      </Sheet>
    </View>
  );
}

/* ---------- Broadcasts ---------- */

type AudiencePreview = {
  total: number;
  optedOut: number;
  windowOpen: number;
  windowExpired: number;
  unknown: number;
  freeFormEligible: number;
  templateRequired: number;
  cannotMessage: number;
  estimatedChargeableNote: string;
};

export function Broadcasts({ group }: { group: Group }) {
  const [broadcasts, setBroadcasts] = useState<Broadcast[]>([]);
  const [templatePrompt, setTemplatePrompt] = useState<{
    payload: ComposePayload;
    preview: AudiencePreview;
  } | null>(null);
  const [sendingAudience, setSendingAudience] = useState(false);

  const load = useCallback(async () => {
    setBroadcasts((await api<{ broadcasts: Broadcast[] }>(`/groups/${group.id}/broadcasts`)).broadcasts);
  }, [group.id]);

  useEffect(() => {
    load();
  }, [load]);

  useRealtime<Broadcast>("broadcast:update", (b) => {
    if (b.groupId !== group.id) return;
    setBroadcasts((prev) => (prev.some((x) => x.id === b.id) ? prev.map((x) => (x.id === b.id ? b : x)) : [b, ...prev]));
  });

  const dispatch = async (payload: ComposePayload, audience?: "all" | "outside_window") => {
    const { broadcast } = await api<{ broadcast: Broadcast }>(`/groups/${group.id}/broadcasts`, {
      body: audience ? { ...payload, audience } : payload,
    });
    setBroadcasts((prev) => [broadcast, ...prev.filter((x) => x.id !== broadcast.id)]);
  };

  const send = async (payload: ComposePayload) => {
    const { preview } = await api<{ preview: AudiencePreview }>(`/groups/${group.id}/broadcasts/preview`);
    const isTemplate = payload.kind === "template";

    if (!isTemplate && preview.freeFormEligible === 0) {
      notify(
        `None of the ${preview.total} members have an open 24-hour window. Use an approved utility template instead.`,
      );
      return;
    }

    if (isTemplate) {
      if (preview.templateRequired === 0) {
        if (
          !(await confirm(
            "Everyone has an open window",
            `All ${preview.windowOpen} reachable members can still get free-form messages. Sending this template will charge for each delivery. Send to all anyway?`,
            "Send to all",
          ))
        ) {
          return;
        }
        await dispatch(payload, "all");
        return;
      }
      // Let the recruiter choose: only closed windows (cheaper) vs everyone.
      setTemplatePrompt({ payload, preview });
      return;
    }

    const lines = [
      `Total selected: ${preview.total}`,
      `Open windows (free-form OK): ${preview.windowOpen}`,
      `Expired / unknown (need template): ${preview.templateRequired}`,
      `This free-form send reaches: ${preview.freeFormEligible}`,
      `Will skip: ${preview.templateRequired + preview.cannotMessage}`,
      "",
      preview.estimatedChargeableNote,
    ];

    if (!(await confirm("Confirm group message", lines.join("\n"), "Send"))) return;
    await dispatch(payload);
  };

  const sendTemplateAudience = async (audience: "all" | "outside_window") => {
    if (!templatePrompt) return;
    setSendingAudience(true);
    try {
      await dispatch(templatePrompt.payload, audience);
      setTemplatePrompt(null);
    } catch (e) {
      notify("Could not send", (e as Error).message);
    } finally {
      setSendingAudience(false);
    }
  };

  const tp = templatePrompt?.preview;
  const templateName = templatePrompt?.payload.kind === "template" ? templatePrompt.payload.name : "";

  return (
    <KeyboardAvoid style={{ flex: 1 }} offset={0}>
      <FlatList
        data={broadcasts}
        keyExtractor={(b) => b.id}
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={<EmptyState icon="megaphone-outline" title="No group messages yet" />}
        renderItem={({ item: b }) => <BroadcastRow b={b} />}
      />
      <Composer
        onSend={send}
        placeholder={`Message all ${group.memberCount} members`}
        windowNotice="Free-form text only reaches open 24-hour windows. For templates, you can send only to members who need one — that keeps Meta charges lower."
      />
      <Sheet
        visible={!!templatePrompt}
        title="Who should get this template?"
        onClose={() => !sendingAudience && setTemplatePrompt(null)}
      >
        {tp ? (
          <View style={{ gap: 12 }}>
            <Text style={styles.subtitle}>
              Template “{templateName}” · {tp.total} members · {tp.windowOpen} open window ·{" "}
              {tp.templateRequired} need a template · {tp.cannotMessage} opted out
            </Text>
            <Banner tone="info">
              Recommended: send only to the {tp.templateRequired} members outside the 24-hour window. Open-window
              members can still be reached with free-form text, so you avoid paying for templates they do not need.
            </Banner>
            <Button
              title={`Send only to ${tp.templateRequired} who need a template`}
              onPress={() => sendTemplateAudience("outside_window")}
              loading={sendingAudience}
            />
            <Button
              title={`Send to all ${tp.total - tp.cannotMessage} eligible members`}
              variant="secondary"
              onPress={() => sendTemplateAudience("all")}
              disabled={sendingAudience}
            />
            <Button title="Cancel" variant="ghost" onPress={() => setTemplatePrompt(null)} disabled={sendingAudience} />
          </View>
        ) : null}
      </Sheet>
    </KeyboardAvoid>
  );
}

function BroadcastRow({ b }: { b: Broadcast }) {
  const done = b.sentCount + b.failedCount + b.skippedCount;
  const inProgress = b.status === "QUEUED" || b.status === "PROCESSING";
  const allSkipped = b.skippedCount > 0 && b.sentCount === 0 && b.failedCount === 0;
  const showBody = Boolean(b.body) && b.type !== "TEMPLATE";

  return (
    <View style={{ paddingHorizontal: 12, paddingVertical: 8, alignItems: "flex-end" }}>
      <View
        style={{
          maxWidth: "82%",
          minWidth: 160,
          backgroundColor: colors.outBubble,
          borderRadius: 10,
          borderTopRightRadius: 2,
          paddingHorizontal: 8,
          paddingTop: 6,
          paddingBottom: 4,
          overflow: "hidden",
        }}
      >
        {b.createdBy?.name ? (
          <Text style={{ fontSize: 11, fontWeight: "700", color: colors.primaryDark, marginBottom: 2, paddingHorizontal: 2 }}>
            {b.createdBy.name}
          </Text>
        ) : null}
        {b.type === "TEMPLATE" ? (
          <Text style={{ fontSize: 11, color: colors.muted, fontStyle: "italic", marginBottom: 4, paddingHorizontal: 2 }}>
            Template · {b.templateName}
          </Text>
        ) : null}
        {b.media ? <WaMediaBlock type={b.type} media={b.media} outbound /> : null}
        {showBody ? <ExpandableMessageText text={b.body!} /> : null}
        {!showBody && !b.media && b.type !== "TEMPLATE" ? (
          <Text style={{ fontSize: 15, color: colors.text, paddingHorizontal: 2 }}>{b.type.toLowerCase()}</Text>
        ) : null}
        <View style={{ flexDirection: "row", justifyContent: "flex-end", marginTop: 4, paddingHorizontal: 2 }}>
          <Text style={{ fontSize: 10, color: colors.muted }}>{formatDateTime(b.createdAt)}</Text>
        </View>
      </View>

      <Text style={[styles.subtitle, { marginTop: 6, textAlign: "right" }]}>
        {inProgress ? `${b.status.toLowerCase()} · ` : ""}
        {b.sentCount} sent · {b.failedCount} failed · {b.skippedCount} skipped of {b.totalRecipients}
      </Text>
      {inProgress ? (
        <View
          style={{
            alignSelf: "stretch",
            height: 6,
            backgroundColor: colors.border,
            borderRadius: 3,
            marginTop: 6,
            overflow: "hidden",
          }}
        >
          <View
            style={{
              height: 6,
              width: `${b.totalRecipients ? (done / b.totalRecipients) * 100 : 0}%`,
              backgroundColor: colors.accent,
            }}
          />
        </View>
      ) : null}
      {allSkipped ? (
        <Text style={[styles.subtitle, { color: colors.warning, marginTop: 4, textAlign: "right" }]}>
          Skipped: those members are opted out or already received this send.
        </Text>
      ) : null}
    </View>
  );
}
