import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useDesktopChat } from "@/lib/desktopChat";
import { useWaLine } from "@/lib/waLineContext";
import type { Conversation, SavedContact } from "@/lib/types";
import { formatPhone } from "@/lib/format";
import { NoLineAccessState, NumberSwitcher } from "@/components/NumberSwitcher";
import { OverseeBanner } from "@/components/OverseeBanner";
import { ContentColumn, LIST_COLUMN_MAX } from "@/lib/layout";
import {
  Avatar,
  Button,
  colors,
  EmptyState,
  ErrorText,
  Field,
  Screen,
  Sheet,
  confirm,
  notify,
  styles,
} from "@/components/ui";

const PAGE_SIZE = 50;

type ContactsPage = {
  contacts: SavedContact[];
  /** Present on the first page only — later pages omit it so recount stays fast at large scale. */
  total?: number;
  hasMore: boolean;
};

export default function ContactsScreen() {
  const { isManager } = useAuth();
  const { openChat, overseeStaff } = useDesktopChat();
  const { selectedPhoneNumberId, noAccess } = useWaLine();
  const [contacts, setContacts] = useState<SavedContact[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [editing, setEditing] = useState<SavedContact | null>(null);
  const [editName, setEditName] = useState("");
  const [saving, setSaving] = useState(false);
  const hasData = useRef(false);
  const loadingMoreLock = useRef(false);
  /** Bumped on each fresh load so an older "load more" cannot append onto a new search. */
  const requestGen = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const fetchPage = useCallback(
    async (skip: number) => {
      const qs = new URLSearchParams({
        limit: String(PAGE_SIZE),
        skip: String(skip),
      });
      if (query) qs.set("search", query);
      if (overseeStaff) qs.set("staffId", overseeStaff.id);
      if (selectedPhoneNumberId) qs.set("phoneNumberId", selectedPhoneNumberId);
      return api<ContactsPage>(`/contacts?${qs}`);
    },
    [query, overseeStaff, selectedPhoneNumberId],
  );

  const load = useCallback(async () => {
    const gen = ++requestGen.current;
    if (noAccess) {
      setContacts([]);
      setTotal(0);
      setHasMore(false);
      setLoading(false);
      return;
    }
    if (!hasData.current) setLoading(true);
    try {
      const page = await fetchPage(0);
      if (gen !== requestGen.current) return;
      setContacts(page.contacts);
      if (typeof page.total === "number") setTotal(page.total);
      setHasMore(page.hasMore);
      hasData.current = true;
      setError(null);
    } catch (e) {
      if (gen !== requestGen.current) return;
      setError((e as Error).message);
    } finally {
      if (gen === requestGen.current) setLoading(false);
    }
  }, [fetchPage]);

  const loadMore = useCallback(async () => {
    if (!hasMore || loadingMoreLock.current || loading) return;
    const gen = requestGen.current;
    const skip = contacts.length;
    loadingMoreLock.current = true;
    setLoadingMore(true);
    try {
      const page = await fetchPage(skip);
      if (gen !== requestGen.current) return;
      setContacts((prev) => {
        if (prev.length !== skip) return prev;
        const seen = new Set(prev.map((c) => c.id));
        return [...prev, ...page.contacts.filter((c) => !seen.has(c.id))];
      });
      if (typeof page.total === "number") setTotal(page.total);
      setHasMore(page.hasMore);
    } catch (e) {
      if (gen !== requestGen.current) return;
      setError((e as Error).message);
    } finally {
      setLoadingMore(false);
      loadingMoreLock.current = false;
    }
  }, [hasMore, loading, fetchPage, contacts.length]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  async function openContact(c: SavedContact) {
    setOpeningId(c.id);
    try {
      if (c.conversationId) {
        openChat(c.conversationId);
        return;
      }
      const { conversation } = await api<{ conversation: Conversation }>("/conversations/start", {
        body: { contactId: c.id, phoneNumberId: selectedPhoneNumberId ?? undefined },
      });
      openChat(conversation.id);
    } catch (e) {
      notify("Could not open chat", (e as Error).message);
    } finally {
      setOpeningId(null);
    }
  }

  async function removeContact(c: SavedContact) {
    const label = c.name ?? formatPhone(c.phone);
    const ok = await confirm(
      "Delete contact",
      `Delete ${label}? This removes their chat history for this number. This cannot be undone.`,
      "Delete",
    );
    if (!ok) return;
    try {
      await api(`/contacts/${c.id}`, { method: "DELETE" });
      setContacts((prev) => prev.filter((x) => x.id !== c.id));
      setTotal((n) => Math.max(0, n - 1));
      if (editing?.id === c.id) setEditing(null);
      notify("Contact deleted", `${label} and their chat history were removed.`);
    } catch (e) {
      notify("Could not delete contact", (e as Error).message);
    }
  }

  async function saveEdit() {
    if (!editing || !editName.trim()) return;
    setSaving(true);
    try {
      const { contact } = await api<{ contact: SavedContact }>(`/contacts/${editing.id}`, {
        method: "PATCH",
        body: { name: editName.trim() },
      });
      setContacts((prev) => prev.map((c) => (c.id === contact.id ? contact : c)));
      setEditing(null);
      notify("Contact updated", `${contact.name ?? formatPhone(contact.phone)} was saved.`);
    } catch (e) {
      notify("Could not update contact", (e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const countLabel = loading && !hasData.current
    ? "Loading contacts…"
    : query
      ? `${total} match${total === 1 ? "" : "es"} · showing ${contacts.length}`
      : `${total} saved contact${total === 1 ? "" : "s"}${
          hasMore || contacts.length < total ? ` · showing ${contacts.length}` : ""
        }`;

  return (
    <Screen>
      <ContentColumn maxWidth={LIST_COLUMN_MAX}>
        <View style={[styles.panel, { borderRadius: 12, overflow: "hidden", marginVertical: 12 }]}>
          <View
            style={[
              styles.panelHeader,
              {
                flexDirection: "row",
                alignItems: "center",
                gap: 12,
                paddingBottom: 8,
              },
            ]}
          >
            <View style={{ flex: 1, minWidth: 0 }}>
              <Field
                value={search}
                onChangeText={setSearch}
                placeholder={
                  overseeStaff
                    ? `Search ${overseeStaff.name}'s contacts`
                    : "Search saved contacts by name or phone"
                }
                containerStyle={{ marginBottom: 0 }}
              />
            </View>
            {!overseeStaff ? (
              <Pressable
                onPress={() =>
                  router.push({ pathname: "/new-chat", params: { mode: "new-contact", returnTo: "contacts" } })
                }
                accessibilityLabel="New contact"
                style={({ pressed }) => [
                  {
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                    height: 42,
                    paddingHorizontal: 14,
                    borderRadius: 10,
                    backgroundColor: colors.primary,
                    opacity: pressed ? 0.85 : 1,
                    flexShrink: 0,
                  },
                ]}
              >
                <Ionicons name="person-add-outline" size={18} color="#fff" />
                <Text style={{ color: "#fff", fontWeight: "600", fontSize: 13 }}>New</Text>
              </Pressable>
            ) : null}
          </View>

          <Text style={[styles.subtitle, { paddingHorizontal: 16, paddingBottom: 4 }]}>{countLabel}</Text>
          {!isManager && !overseeStaff ? (
            <Text style={[styles.subtitle, { paddingHorizontal: 16, paddingBottom: 8, fontSize: 12 }]}>
              People who are not in a group are shared with the whole team, so you can add them to a group. You also see contacts you saved and people already in your groups.
            </Text>
          ) : (
            <View style={{ height: 4 }} />
          )}

          <NumberSwitcher />
      <OverseeBanner area="contacts" />
      {noAccess ? <NoLineAccessState /> : null}
          <ErrorText>{error}</ErrorText>
          <FlatList
            style={{ flex: 1 }}
            data={contacts}
            keyExtractor={(c) => c.id}
            refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />}
            onEndReached={() => void loadMore()}
            onEndReachedThreshold={0.4}
            ListEmptyComponent={
              loading ? null : (
                <EmptyState
                  icon="person-outline"
                  title="No saved contacts yet"
                  subtitle={
                    isManager
                      ? "Message a new number or add people to a group — they appear here by name."
                      : "Save a contact or add members to your groups. People who only message WhatsApp may not appear until you save them."
                  }
                />
              )
            }
            ListFooterComponent={
              loadingMore ? (
                <View style={{ paddingVertical: 16, alignItems: "center" }}>
                  <ActivityIndicator color={colors.primary} />
                  <Text style={[styles.subtitle, { marginTop: 8 }]}>Loading more…</Text>
                </View>
              ) : hasMore ? (
                <Pressable onPress={() => void loadMore()} style={{ paddingVertical: 14, alignItems: "center" }}>
                  <Text style={{ color: colors.primary, fontWeight: "600" }}>Load more contacts</Text>
                </Pressable>
              ) : contacts.length > 0 ? (
                <Text style={[styles.subtitle, { textAlign: "center", paddingVertical: 12 }]}>
                  All {total} contact{total === 1 ? "" : "s"} loaded
                </Text>
              ) : null
            }
            renderItem={({ item: c }) => {
              const label = c.name ?? formatPhone(c.phone);
              return (
                <Pressable
                  style={styles.listItem}
                  onPress={() => openContact(c)}
                  onLongPress={() => {
                    setEditing(c);
                    setEditName(c.name ?? "");
                  }}
                  disabled={openingId === c.id}
                >
                  <Avatar name={label} />
                  <View style={styles.listContent}>
                    <View style={[styles.row, { justifyContent: "space-between", gap: 8, alignItems: "center" }]}>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={styles.title} numberOfLines={1}>
                          {label}
                        </Text>
                        <Text style={styles.subtitle}>
                          {formatPhone(c.phone)}
                          {c.optedOut ? " · Opted out" : ""}
                        </Text>
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                        {isManager ? (
                          <Pressable hitSlop={8} onPress={() => void removeContact(c)}>
                            <Text style={[styles.subtitle, { marginTop: 0, color: colors.danger, fontWeight: "600" }]}>
                              Delete
                            </Text>
                          </Pressable>
                        ) : null}
                        <Pressable
                          hitSlop={8}
                          onPress={() => {
                            setEditing(c);
                            setEditName(c.name ?? "");
                          }}
                        >
                          <Text style={[styles.subtitle, { marginTop: 0, color: colors.primary, fontWeight: "600" }]}>
                            Edit
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  </View>
                  <View style={styles.listHairline} />
                </Pressable>
              );
            }}
          />
        </View>
      </ContentColumn>

      <Sheet visible={!!editing} title="Edit contact" onClose={() => setEditing(null)}>
        <Text style={styles.subtitle}>
          Saved name is only for your team — WhatsApp recipients do not see it. Phone number cannot be changed.
        </Text>
        {editing ? (
          <Text style={[styles.subtitle, { marginBottom: 8 }]}>{formatPhone(editing.phone)}</Text>
        ) : null}
        <Field label="Name" value={editName} onChangeText={setEditName} autoFocus />
        <Button title="Save changes" onPress={saveEdit} loading={saving} disabled={!editName.trim()} />
        {isManager && editing ? (
          <Button
            title="Delete contact"
            variant="danger"
            onPress={() => void removeContact(editing)}
            style={{ marginTop: 8 }}
          />
        ) : null}
      </Sheet>
    </Screen>
  );
}
