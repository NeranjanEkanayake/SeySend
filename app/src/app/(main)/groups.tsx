import { useCallback, useEffect, useRef, useState } from "react";
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { api, apiDownload } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useRealtime } from "@/lib/realtime";
import { useIsDesktop } from "@/lib/layout";
import { useDesktopChat } from "@/lib/desktopChat";
import { useWaLine } from "@/lib/waLineContext";
import type { Conversation, Group, GroupFolder, SavedContact } from "@/lib/types";
import { formatPhone, formatTime } from "@/lib/format";
import { ChatEmptyState, ChatPane } from "@/components/ChatPane";
import { NoLineAccessState, NumberSwitcher } from "@/components/NumberSwitcher";
import { OverseeBanner } from "@/components/OverseeBanner";
import { Broadcasts, GroupChats, Members } from "../group/[id]";
import {
  Badge,
  Banner,
  Button,
  colors,
  confirm,
  EmptyState,
  ErrorText,
  Field,
  IconButton,
  Screen,
  Segmented,
  Sheet,
  notify,
  styles,
} from "@/components/ui";

type GroupTab = "chats" | "members" | "broadcast";

type ListRow =
  | { kind: "folder"; folder: GroupFolder }
  | { kind: "group"; group: Group; indented: boolean }
  | { kind: "ungrouped-label" };

export default function GroupsScreen() {
  const { isManager, isOwner } = useAuth();
  const isDesktop = useIsDesktop();
  const { conversationId, groupId, setConversation, overseeStaff } = useDesktopChat();
  const { selectedPhoneNumberId, lines, noAccess } = useWaLine();
  const [groups, setGroups] = useState<Group[]>([]);
  const [folders, setFolders] = useState<GroupFolder[]>([]);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  const [archivedGroups, setArchivedGroups] = useState<Group[]>([]);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [groupTab, setGroupTab] = useState<GroupTab>("chats");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const hasData = useRef(false);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [renamingFolder, setRenamingFolder] = useState<GroupFolder | null>(null);
  const [renameFolderValue, setRenameFolderValue] = useState("");
  const [movingGroup, setMovingGroup] = useState<Group | null>(null);
  /** Destination while the move sheet is open (`null` = outside folders). */
  const [moveTargetFolderId, setMoveTargetFolderId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [editName, setEditName] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [directory, setDirectory] = useState<SavedContact[]>([]);
  const [dirHasMore, setDirHasMore] = useState(false);
  const [dirLoadingMore, setDirLoadingMore] = useState(false);
  const [selectedContactIds, setSelectedContactIds] = useState<Set<string>>(new Set());
  const [dirSearch, setDirSearch] = useState("");
  const [dirLoading, setDirLoading] = useState(false);
  /** Bumped when the directory search changes so a stale "load more" cannot append. */
  const dirGen = useRef(0);

  const load = useCallback(async () => {
    if (noAccess) {
      setGroups([]);
      setArchivedGroups([]);
      setFolders([]);
      setLoading(false);
      return;
    }
    if (!hasData.current) setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (overseeStaff) qs.set("staffId", overseeStaff.id);
      if (selectedPhoneNumberId) qs.set("phoneNumberId", selectedPhoneNumberId);
      const archivedQs = new URLSearchParams(qs);
      archivedQs.set("archived", "1");
      const [active, hidden, folderRes] = await Promise.all([
        api<{ groups: Group[] }>(`/groups?${qs}`),
        api<{ groups: Group[] }>(`/groups?${archivedQs}`),
        api<{ folders: GroupFolder[] }>(`/groups/folders?${qs}`),
      ]);
      setGroups(active.groups);
      setArchivedGroups(hidden.groups);
      setFolders(folderRes.folders);
      setExpandedFolders((prev) => {
        if (prev.size) return prev;
        return new Set(folderRes.folders.map((f) => f.id));
      });
      hasData.current = true;
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [overseeStaff, selectedPhoneNumberId, noAccess]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  useRealtime<Conversation>("conversation:update", () => {
    load();
  });

  // Keep selection in sync when a group chat is opened from the list.
  useEffect(() => {
    if (groupId) setSelectedGroupId(groupId);
  }, [groupId]);

  // When entering/leaving oversee, drop a selection that may not exist in the new list.
  const prevOverseeId = useRef(overseeStaff?.id);
  useEffect(() => {
    if (prevOverseeId.current === overseeStaff?.id) return;
    prevOverseeId.current = overseeStaff?.id;
    setSelectedGroupId(null);
    setConversation(null);
  }, [overseeStaff?.id, setConversation]);

  useEffect(() => {
    if (!creating) return;
    const gen = ++dirGen.current;
    const t = setTimeout(async () => {
      setDirLoading(true);
      try {
        const qs = new URLSearchParams({ limit: "50", skip: "0" });
        if (dirSearch.trim()) qs.set("search", dirSearch.trim());
        const page = await api<{ contacts: SavedContact[]; hasMore: boolean }>(`/contacts?${qs}`);
        if (gen !== dirGen.current) return;
        setDirectory(page.contacts);
        setDirHasMore(page.hasMore);
      } catch {
        if (gen !== dirGen.current) return;
        setDirectory([]);
        setDirHasMore(false);
      } finally {
        if (gen === dirGen.current) setDirLoading(false);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [creating, dirSearch]);

  const loadMoreDirectory = async () => {
    if (!dirHasMore || dirLoadingMore) return;
    const gen = dirGen.current;
    const skip = directory.length;
    setDirLoadingMore(true);
    try {
      const qs = new URLSearchParams({ limit: "50", skip: String(skip) });
      if (dirSearch.trim()) qs.set("search", dirSearch.trim());
      const page = await api<{ contacts: SavedContact[]; hasMore: boolean }>(`/contacts?${qs}`);
      if (gen !== dirGen.current) return;
      setDirectory((prev) => {
        if (prev.length !== skip) return prev;
        const seen = new Set(prev.map((c) => c.id));
        return [...prev, ...page.contacts.filter((c) => !seen.has(c.id))];
      });
      setDirHasMore(page.hasMore);
    } catch {
      /* keep current */
    } finally {
      setDirLoadingMore(false);
    }
  };

  const toggleContact = (id: string) => {
    setSelectedContactIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const create = async () => {
    setSaving(true);
    try {
      const { group } = await api<{ group: { id: string } }>("/groups", {
        body: {
          name: name.trim(),
          description: description.trim() || undefined,
          waPhoneNumberId: selectedPhoneNumberId ?? undefined,
        },
      });
      const contactIds = [...selectedContactIds];
      if (contactIds.length) {
        await api(`/groups/${group.id}/members`, { body: { contactIds } });
      }
      setCreating(false);
      setName("");
      setDescription("");
      setSelectedContactIds(new Set());
      setDirSearch("");
      notify(
        "Group created",
        contactIds.length
          ? `${name.trim()} was created with ${contactIds.length} member${contactIds.length === 1 ? "" : "s"}.`
          : `${name.trim()} was created. Add members when you are ready.`,
      );
      if (isDesktop) {
        setSelectedGroupId(group.id);
        setGroupTab(contactIds.length ? "chats" : "members");
        setConversation(null);
        await load();
      } else {
        router.push({
          pathname: "/group/[id]",
          params: { id: group.id, tab: contactIds.length ? "chats" : "members" },
        });
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const openEdit = (g: Group) => {
    setEditName(g.name);
    setEditDescription(g.description ?? "");
    setEditing(true);
  };

  const saveEdit = async () => {
    if (!selectedGroupId || !editName.trim()) return;
    setSaving(true);
    try {
      await api(`/groups/${selectedGroupId}`, {
        method: "PATCH",
        body: { name: editName.trim(), description: editDescription.trim() || undefined },
      });
      setEditing(false);
      await load();
      notify("Group updated", `${editName.trim()} was saved.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const createFolder = async () => {
    if (!folderName.trim()) return;
    setSaving(true);
    try {
      const { folder } = await api<{ folder: GroupFolder }>("/groups/folders", {
        body: { name: folderName.trim(), waPhoneNumberId: selectedPhoneNumberId ?? undefined },
      });
      setCreatingFolder(false);
      setFolderName("");
      setExpandedFolders((prev) => new Set([...prev, folder.id]));
      await load();
      notify("Community created", `${folder.name} is ready. Move groups into it from the list.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const saveFolderRename = async () => {
    if (!renamingFolder || !renameFolderValue.trim()) return;
    setSaving(true);
    try {
      await api(`/groups/folders/${renamingFolder.id}`, {
        method: "PATCH",
        body: { name: renameFolderValue.trim() },
      });
      setRenamingFolder(null);
      await load();
      notify("Community renamed", `${renameFolderValue.trim()} was saved.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const deleteFolder = async (folder: GroupFolder) => {
    if (
      !(await confirm(
        "Delete Community",
        `Delete "${folder.name}"? Groups inside return to the main list — they are not deleted.`,
        "Delete",
      ))
    ) {
      return;
    }
    try {
      await api(`/groups/folders/${folder.id}`, { method: "DELETE" });
      await load();
      notify("Community deleted", `${folder.name} was removed. Groups are back in the main list.`);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const openMoveGroup = (g: Group) => {
    setMovingGroup(g);
    setMoveTargetFolderId(g.folderId ?? null);
  };

  const confirmMoveGroup = async () => {
    if (!movingGroup) return;
    const group = movingGroup;
    const folderId = moveTargetFolderId;
    const currentId = group.folderId ?? null;
    if (folderId === currentId) {
      setMovingGroup(null);
      return;
    }
    const destLabel = folderId
      ? folders.find((f) => f.id === folderId)?.name ?? "that Community"
      : "Outside Communities";
    // Close the sheet before the confirm dialog — nested Modals on web often leave the sheet stuck open.
    setMovingGroup(null);
    if (
      !(await confirm(
        "Move group",
        `Move "${group.name}" to ${destLabel}?`,
        "Move",
      ))
    ) {
      setMovingGroup(group);
      setMoveTargetFolderId(folderId);
      return;
    }
    setSaving(true);
    try {
      await api(`/groups/${group.id}`, {
        method: "PATCH",
        body: { folderId },
      });
      if (folderId) setExpandedFolders((prev) => new Set([...prev, folderId]));
      await load();
      await notify("Group moved", `${group.name} is now in ${destLabel}.`);
    } catch (e) {
      setError((e as Error).message);
      setMovingGroup(group);
      setMoveTargetFolderId(folderId);
    } finally {
      setSaving(false);
    }
  };

  const toggleFolder = (id: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openGroup = (g: Group) => {
    if (isDesktop) {
      setSelectedGroupId(g.id);
      setGroupTab("chats");
      setConversation(null);
      return;
    }
    router.push({
      pathname: "/group/[id]",
      params: { id: g.id, tab: "chats", unread: (g.unreadCount ?? 0) > 0 ? "1" : "0" },
    });
  };

  const selectedGroup =
    groups.find((g) => g.id === selectedGroupId) ?? archivedGroups.find((g) => g.id === selectedGroupId) ?? null;
  const showingChat = Boolean(isDesktop && conversationId && groupId && groupId === selectedGroupId);

  const ungroupedGroups = groups.filter((g) => !g.folderId);
  const listRows: ListRow[] = [];
  for (const folder of folders) {
    listRows.push({ kind: "folder", folder });
    if (expandedFolders.has(folder.id)) {
      for (const g of groups.filter((x) => x.folderId === folder.id)) {
        listRows.push({ kind: "group", group: g, indented: true });
      }
    }
  }
  if (folders.length && ungroupedGroups.length) {
    listRows.push({ kind: "ungrouped-label" });
  }
  for (const g of ungroupedGroups) {
    listRows.push({ kind: "group", group: g, indented: false });
  }

  const listPane = (
    <View
      style={
        isDesktop
          ? {
              width: 380,
              flexGrow: 0,
              flexShrink: 0,
              alignSelf: "stretch",
              backgroundColor: colors.card,
              borderRightWidth: 1,
              borderRightColor: colors.border,
            }
          : styles.panel
      }
    >
      {isDesktop && (
        <View style={[styles.panelHeader, { paddingBottom: 4 }]}>
          <Text style={{ fontSize: 22, fontWeight: "700", color: colors.text }}>
            {overseeStaff ? `${overseeStaff.name}'s groups` : "Groups"}
          </Text>
        </View>
      )}
      <NumberSwitcher onSwitched={() => { setSelectedGroupId(null); setConversation(null); }} />
      <OverseeBanner area="groups" />
      {noAccess ? <NoLineAccessState /> : null}
      {!overseeStaff && !noAccess ? (
        <View style={[styles.panelHeader, { paddingBottom: 12, flexDirection: "row", gap: 8, flexWrap: "wrap" }]}>
          <Button title="New group" icon="add" onPress={() => setCreating(true)} />
          <Button title="New Community" icon="layers-outline" variant="ghost" onPress={() => setCreatingFolder(true)} />
          {isManager ? (
            <Button
              title="Export All Groups (Excel)"
              icon="download-outline"
              variant="ghost"
              loading={exporting}
              onPress={async () => {
                setExporting(true);
                try {
                  const now = new Date();
                  const pad = (n: number) => String(n).padStart(2, "0");
                  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}`;
                  await apiDownload("/groups/export", `seysend_groups_backup_${stamp}.xlsx`);
                  notify("Groups Excel file downloaded");
                } catch (e) {
                  notify((e as Error).message || "Export failed");
                } finally {
                  setExporting(false);
                }
              }}
            />
          ) : null}
        </View>
      ) : null}
      <ErrorText>{error}</ErrorText>
      <FlatList
        style={{ flex: 1 }}
        data={listRows}
        keyExtractor={(row, i) =>
          row.kind === "folder"
            ? `folder-${row.folder.id}`
            : row.kind === "group"
              ? `group-${row.group.id}`
              : `label-${i}`
        }
        refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />}
        ListEmptyComponent={
          loading ? null : (
            <EmptyState
              icon="people-outline"
              title="No groups yet"
              subtitle={
                archivedGroups.length
                  ? "Active groups are empty. Open Archived groups below."
                  : "Create a group and add contacts to start messaging. Use Communities to organize groups."
              }
            />
          )
        }
        renderItem={({ item: row }) => {
          if (row.kind === "ungrouped-label") {
            return (
              <Text
                style={[
                  styles.subtitle,
                  { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4, fontWeight: "600", color: colors.text },
                ]}
              >
                Outside Communities
              </Text>
            );
          }
          if (row.kind === "folder") {
            const { folder } = row;
            const open = expandedFolders.has(folder.id);
            const count = groups.filter((g) => g.folderId === folder.id).length;
            return (
              <Pressable
                style={[styles.listItem, { backgroundColor: colors.bg }]}
                onPress={() => toggleFolder(folder.id)}
              >
                <Ionicons
                  name={open ? "chevron-down" : "chevron-forward"}
                  size={18}
                  color={colors.muted}
                  style={{ marginRight: 4 }}
                />
                <View style={[styles.avatar, { backgroundColor: "#FEF3C7" }]}>
                  <Ionicons name={open ? "folder-open" : "folder"} size={22} color="#B45309" />
                </View>
                <View style={styles.listContent}>
                  <Text style={styles.title} numberOfLines={1}>
                    {folder.name}
                  </Text>
                  <Text style={styles.subtitle}>
                    {count} group{count === 1 ? "" : "s"}
                  </Text>
                </View>
                {!overseeStaff ? (
                  <>
                    <IconButton
                      icon="create-outline"
                      label="Rename Community"
                      onPress={() => {
                        setRenamingFolder(folder);
                        setRenameFolderValue(folder.name);
                      }}
                    />
                    <IconButton
                      icon="trash-outline"
                      color={colors.danger}
                      label="Delete Community"
                      onPress={() => void deleteFolder(folder)}
                    />
                  </>
                ) : null}
                <View style={styles.listHairline} />
              </Pressable>
            );
          }

          const g = row.group;
          const selected = isDesktop && selectedGroupId === g.id;
          const unread = g.unreadCount ?? 0;
          return (
            <Pressable
              style={[
                styles.listItem,
                row.indented && { paddingLeft: 28 },
                unread > 0 && { backgroundColor: "#F0FDF9" },
                selected && { backgroundColor: "#E9EDEF" },
              ]}
              onPress={() => openGroup(g)}
            >
              <View style={[styles.avatar, { backgroundColor: "#E0F2EF" }]}>
                <Ionicons name="people" size={22} color={colors.primary} />
                {unread > 0 ? (
                  <View
                    style={{
                      position: "absolute",
                      top: -2,
                      right: -2,
                      width: 12,
                      height: 12,
                      borderRadius: 6,
                      backgroundColor: colors.accent,
                      borderWidth: 2,
                      borderColor: colors.card,
                    }}
                  />
                ) : null}
              </View>
              <View style={styles.listContent}>
                <View style={[styles.row, { justifyContent: "space-between", gap: 8, alignItems: "center" }]}>
                  <Text style={[styles.title, unread > 0 && { fontWeight: "700" }]} numberOfLines={1}>
                    {g.name}
                  </Text>
                  <Text style={[styles.subtitle, { marginTop: 0 }]}>{formatTime(g.updatedAt)}</Text>
                </View>
                <View style={[styles.row, { justifyContent: "space-between", gap: 8, alignItems: "center" }]}>
                  <Text style={[styles.subtitle, { flex: 1 }]} numberOfLines={2}>
                    {g.memberCount} members
                    {isManager && g.createdBy ? ` · by ${g.createdBy.name}` : ""}
                    {isOwner && g.department ? ` · ${g.department.name}` : ""}
                    {isOwner && g.waPhoneNumberId
                      ? ` · ${lines.find((l) => l.phoneNumberId === g.waPhoneNumberId)?.label || g.waPhoneNumberId}`
                      : ""}
                    {isOwner && g.assignedUsers?.length
                      ? ` · ${g.assignedUsers.length} assigned`
                      : ""}
                    {(g.unreadMembers ?? 0) > 0
                      ? ` · ${g.unreadMembers} waiting`
                      : g.description
                        ? ` · ${g.description}`
                        : ""}
                  </Text>
                  <Badge count={unread} />
                </View>
              </View>
              {!overseeStaff && (folders.length > 0 || g.folderId) ? (
                <IconButton
                  icon="layers-outline"
                  label="Move to Community"
                  onPress={() => openMoveGroup(g)}
                />
              ) : null}
              <View style={styles.listHairline} />
            </Pressable>
          );
        }}
      />
      <View style={{ backgroundColor: colors.card, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }}>
        {archivedOpen ? (
          <ScrollView style={{ maxHeight: 220 }} keyboardShouldPersistTaps="handled">
            {archivedGroups.length === 0 ? (
              <Text style={[styles.subtitle, { paddingHorizontal: 16, paddingVertical: 12 }]}>
                No archived groups. Archiving a group keeps its chats and lists it here.
              </Text>
            ) : (
              archivedGroups.map((g) => {
                const selected = isDesktop && selectedGroupId === g.id;
                return (
                  <Pressable
                    key={g.id}
                    style={[styles.listItem, selected && { backgroundColor: "#E9EDEF" }]}
                    onPress={() => openGroup(g)}
                  >
                    <View style={[styles.avatar, { backgroundColor: "#F3F4F6" }]}>
                      <Ionicons name="archive-outline" size={20} color={colors.muted} />
                    </View>
                    <View style={styles.listContent}>
                      <Text style={styles.title} numberOfLines={1}>
                        {g.name}
                      </Text>
                      <Text style={styles.subtitle} numberOfLines={1}>
                        {g.memberCount} members · Archived
                      </Text>
                    </View>
                  </Pressable>
                );
              })
            )}
          </ScrollView>
        ) : null}
        <Pressable
          onPress={() => setArchivedOpen((open) => !open)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 16,
            paddingVertical: 14,
            backgroundColor: colors.bg,
          }}
        >
          <Ionicons name={archivedOpen ? "chevron-down" : "chevron-forward"} size={18} color={colors.muted} />
          <Ionicons name="archive-outline" size={18} color={colors.muted} />
          <Text style={[styles.subtitle, { flex: 1, fontWeight: "600", color: colors.text }]}>
            Archived groups{archivedGroups.length ? ` (${archivedGroups.length})` : ""}
          </Text>
        </Pressable>
      </View>
    </View>
  );

  const editSheet = (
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
  );

  const folderSheets = (
    <>
      <Sheet
        visible={creatingFolder}
        title="New Community"
        onClose={() => {
          setCreatingFolder(false);
          setFolderName("");
        }}
      >
        <Text style={[styles.subtitle, { marginBottom: 12 }]}>
          Communities organize internal SeySend groups in your list. Groups stay the same — only where they appear changes.
        </Text>
        <Field
          label="Community name"
          value={folderName}
          onChangeText={setFolderName}
          placeholder="e.g. Qatar Project"
          autoFocus
        />
        <Button title="Create Community" onPress={createFolder} loading={saving} disabled={!folderName.trim()} />
      </Sheet>
      <Sheet
        visible={!!renamingFolder}
        title="Rename Community"
        onClose={() => setRenamingFolder(null)}
      >
        <Field
          label="Community name"
          value={renameFolderValue}
          onChangeText={setRenameFolderValue}
          placeholder="Community name"
          autoFocus
        />
        <Button
          title="Save"
          onPress={saveFolderRename}
          loading={saving}
          disabled={!renameFolderValue.trim()}
        />
      </Sheet>
      <Sheet
        visible={!!movingGroup}
        title="Move to Community"
        onClose={() => {
          if (saving) return;
          setMovingGroup(null);
        }}
      >
        <Text style={[styles.subtitle, { marginBottom: 12 }]}>
          {movingGroup ? `Choose which Community ${movingGroup.name} should appear in, then confirm.` : ""}
        </Text>
        <Pressable
          style={[
            styles.listItem,
            moveTargetFolderId === null && { backgroundColor: "#F0FDF9" },
          ]}
          onPress={() => setMoveTargetFolderId(null)}
          disabled={saving}
        >
          <Ionicons
            name={moveTargetFolderId === null ? "radio-button-on" : "radio-button-off"}
            size={22}
            color={colors.primary}
            style={{ marginRight: 10 }}
          />
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>Outside Communities</Text>
            <Text style={styles.subtitle}>Main groups list</Text>
          </View>
        </Pressable>
        {folders.map((f) => {
          const selected = moveTargetFolderId === f.id;
          return (
            <Pressable
              key={f.id}
              style={[styles.listItem, selected && { backgroundColor: "#F0FDF9" }]}
              onPress={() => setMoveTargetFolderId(f.id)}
              disabled={saving}
            >
              <Ionicons
                name={selected ? "radio-button-on" : "radio-button-off"}
                size={22}
                color={colors.primary}
                style={{ marginRight: 10 }}
              />
              <View style={[styles.avatar, { backgroundColor: "#FEF3C7", width: 36, height: 36 }]}>
                <Ionicons name="layers" size={18} color="#B45309" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.title}>{f.name}</Text>
                <Text style={styles.subtitle}>
                  {groups.filter((g) => g.folderId === f.id).length} groups
                </Text>
              </View>
            </Pressable>
          );
        })}
        {folders.length === 0 ? (
          <Text style={[styles.subtitle, { marginTop: 8, marginBottom: 12 }]}>
            Create a Community first, then move groups into it.
          </Text>
        ) : null}
        <Button
          title="Move"
          icon="layers-outline"
          onPress={() => void confirmMoveGroup()}
          loading={saving}
          disabled={
            !movingGroup || (movingGroup.folderId ?? null) === moveTargetFolderId
          }
          style={{ marginTop: 12 }}
        />
      </Sheet>
    </>
  );

  const createSheet = (
    <Sheet
      visible={creating}
      title="New group"
      onClose={() => {
        setCreating(false);
        setSelectedContactIds(new Set());
        setDirSearch("");
      }}
    >
      <Text style={[styles.subtitle, { marginBottom: 12 }]}>
        Members never see each other. Each person receives messages privately from the company WhatsApp number.
      </Text>
      <Field label="Group name" value={name} onChangeText={setName} placeholder="e.g. Colombo customers" />
      <Field label="Description (optional)" value={description} onChangeText={setDescription} />
      <Text style={[styles.subtitle, { marginBottom: 8, fontWeight: "600", color: colors.text }]}>
        Add members ({selectedContactIds.size} selected)
      </Text>
      <Field value={dirSearch} onChangeText={setDirSearch} placeholder="Search saved contacts" />
      <View
        style={{
          height: 220,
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
            No saved contacts yet. Create the group, then add people under Members.
          </Text>
        ) : (
          <FlatList
            data={directory}
            keyExtractor={(c) => c.id}
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
            style={{ flex: 1 }}
            renderItem={({ item: c }) => {
              const selected = selectedContactIds.has(c.id);
              const label = c.name ?? formatPhone(c.phone);
              return (
                <Pressable style={styles.listItem} onPress={() => toggleContact(c.id)}>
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
                  onPress={() => void loadMoreDirectory()}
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
      <Button title="Create group" onPress={create} loading={saving} disabled={!name.trim()} />
    </Sheet>
  );

  if (isDesktop) {
    return (
      <View style={{ flex: 1, flexDirection: "row", alignSelf: "stretch", backgroundColor: colors.bg }}>
        {listPane}
        <View style={{ flex: 1, minWidth: 0, alignSelf: "stretch" }}>
          {!selectedGroupId || !selectedGroup ? (
            <ChatEmptyState
              title="Groups"
              subtitle="Select a group to see member chats, or create a new group."
            />
          ) : showingChat && conversationId ? (
            <View style={{ flex: 1 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 8,
                  paddingVertical: 6,
                  borderBottomWidth: StyleSheet.hairlineWidth,
                  borderBottomColor: colors.border,
                  backgroundColor: colors.card,
                }}
              >
                <IconButton
                  icon="arrow-back"
                  label="Back to group"
                  onPress={() => setConversation(null)}
                />
                <Text style={[styles.subtitle, { flex: 1 }]} numberOfLines={1}>
                  {selectedGroup.name}
                </Text>
              </View>
              <ChatPane
                key={conversationId}
                conversationId={conversationId}
                groupId={selectedGroup.id}
                showHeader
                showBack={false}
                onMembershipChanged={() => void load()}
              />
            </View>
          ) : (
            <GroupDetailPane
              group={selectedGroup}
              tab={groupTab}
              onTabChange={setGroupTab}
              conversationId={conversationId}
              onGroupChanged={load}
              onEdit={() => openEdit(selectedGroup)}
            />
          )}
        </View>
        {createSheet}
        {editSheet}
        {folderSheets}
      </View>
    );
  }

  return (
    <Screen>
      {listPane}
      {createSheet}
      {editSheet}
      {folderSheets}
    </Screen>
  );
}

function GroupDetailPane({
  group,
  tab,
  onTabChange,
  conversationId,
  onGroupChanged,
  onEdit,
}: {
  group: Group;
  tab: GroupTab;
  onTabChange: (t: GroupTab) => void;
  conversationId: string | null;
  onGroupChanged: () => void;
  onEdit: () => void;
}) {
  return (
    <View style={{ flex: 1, backgroundColor: colors.card }}>
      <View style={[styles.panelHeader, { paddingBottom: 8, flexDirection: "row", alignItems: "center", gap: 8 }]}>
        <Text style={{ fontSize: 18, fontWeight: "700", color: colors.text, flex: 1 }} numberOfLines={1}>
          {group.name}
        </Text>
        <IconButton icon="create-outline" label="Edit group name" onPress={onEdit} />
      </View>
      {group.archivedAt ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
          <Banner tone="info">This group is archived. Chats are kept. Restore it to use it with the active groups.</Banner>
          <Button
            title="Restore group"
            icon="arrow-undo-outline"
            onPress={async () => {
              try {
                await api(`/groups/${group.id}/restore`, { method: "POST" });
                onGroupChanged();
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
        onChange={onTabChange}
      />
      {tab === "chats" && (
        <GroupChats
          groupId={group.id}
          preferUnread={(group.unreadCount ?? 0) > 0}
          selectedId={conversationId}
        />
      )}
      {tab === "members" && (
        <Members groupId={group.id} groupName={group.name} onChanged={onGroupChanged} />
      )}
      {tab === "broadcast" && <Broadcasts group={group} />}
    </View>
  );
}
