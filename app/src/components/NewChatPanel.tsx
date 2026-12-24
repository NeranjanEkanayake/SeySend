import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Platform, Pressable, ScrollView, StatusBar, Text, View } from "react-native";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar as ExpoStatusBar } from "expo-status-bar";
import { ApiError, api } from "@/lib/api";
import { useDesktopChat } from "@/lib/desktopChat";
import { useWaLine } from "@/lib/waLineContext";
import { ContentColumn, FORM_COLUMN_MAX, useIsDesktop } from "@/lib/layout";
import { formatPhone } from "@/lib/format";
import type { Conversation, SavedContact } from "@/lib/types";
import {
  Avatar,
  Banner,
  Button,
  ErrorText,
  Field,
  KeyboardAvoid,
  colors,
  confirm,
  notify,
  styles,
} from "@/components/ui";

type Mode = "picker" | "new-contact";

type ExistsDetails = {
  code?: string;
  contact?: SavedContact;
};

const PAGE_SIZE = 50;

/**
 * WhatsApp-style New chat / Select contact:
 * pick an existing contact, or open a New contact form (name + phone).
 */
export function NewChatPanel({
  embedded = false,
  initialMode = "picker",
  returnTo = "/",
  onClose,
}: {
  embedded?: boolean;
  initialMode?: Mode;
  /** Where Back goes when leaving this screen (e.g. /contacts from New contact). */
  returnTo?: "/" | "/contacts" | "/groups";
  onClose?: () => void;
}) {
  const isDesktop = useIsDesktop();
  const insets = useSafeAreaInsets();
  const { openChat } = useDesktopChat();
  const { selectedPhoneNumberId } = useWaLine();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [contacts, setContacts] = useState<SavedContact[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadMoreLock = useRef(false);
  /** Bumped on each fresh load so an older "load more" cannot append onto a new search. */
  const requestGen = useRef(0);

  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  /** When set, form edits an existing contact instead of creating. */
  const [editing, setEditing] = useState<SavedContact | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  const fetchPage = useCallback(async (skip: number) => {
    const qs = new URLSearchParams({ limit: String(PAGE_SIZE), skip: String(skip) });
    if (query) qs.set("search", query);
    if (selectedPhoneNumberId) qs.set("phoneNumberId", selectedPhoneNumberId);
    return api<{ contacts: SavedContact[]; total?: number; hasMore: boolean }>(`/contacts?${qs}`);
  }, [query]);

  const load = useCallback(async () => {
    const gen = ++requestGen.current;
    setLoading(true);
    try {
      const page = await fetchPage(0);
      if (gen !== requestGen.current) return;
      setContacts(page.contacts);
      if (typeof page.total === "number") setTotal(page.total);
      setHasMore(page.hasMore);
      setError(null);
    } catch (e) {
      if (gen !== requestGen.current) return;
      setError((e as Error).message);
    } finally {
      if (gen === requestGen.current) setLoading(false);
    }
  }, [fetchPage]);

  const loadMore = useCallback(async () => {
    if (!hasMore || loadMoreLock.current || loading) return;
    const gen = requestGen.current;
    const skip = contacts.length;
    loadMoreLock.current = true;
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
      loadMoreLock.current = false;
    }
  }, [hasMore, loading, fetchPage, contacts.length]);

  useEffect(() => {
    load();
  }, [load]);

  const close = () => {
    if (onClose) onClose();
    else if (router.canGoBack() && returnTo !== "/") router.back();
    else router.replace(returnTo);
  };

  const goToChat = (conversationId: string) => {
    if (isDesktop || embedded) {
      openChat(conversationId);
      onClose?.();
      return;
    }
    router.replace({ pathname: "/chat/[id]", params: { id: conversationId } });
  };

  const openExisting = async (c: SavedContact) => {
    setOpeningId(c.id);
    setError(null);
    try {
      if (c.conversationId) {
        goToChat(c.conversationId);
        return;
      }
      const { conversation } = await api<{ conversation: Conversation }>("/conversations/start", {
        body: { contactId: c.id, phoneNumberId: selectedPhoneNumberId ?? undefined },
      });
      goToChat(conversation.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setOpeningId(null);
    }
  };

  const beginEdit = (c: SavedContact) => {
    setEditing(c);
    setName(c.name ?? "");
    setPhone(formatPhone(c.phone));
    setError(null);
  };

  const saveNewContact = async () => {
    setSaving(true);
    setError(null);
    try {
      if (editing) {
        const { contact } = await api<{ contact: SavedContact }>(`/contacts/${editing.id}`, {
          method: "PATCH",
          body: { name: name.trim() },
        });
        setContacts((prev) => prev.map((c) => (c.id === contact.id ? contact : c)));
        const open = await confirm(
          "Contact updated",
          `${contact.name ?? formatPhone(contact.phone)} was saved. Open their chat?`,
          "Open chat",
        );
        if (open) {
          if (contact.conversationId) goToChat(contact.conversationId);
          else await openExisting(contact);
        } else {
          setEditing(null);
          setName("");
          setPhone("");
          if (initialMode === "new-contact") close();
          else setMode("picker");
        }
        return;
      }

      const { contact, conversation } = await api<{ contact: SavedContact; conversation: Conversation }>(
        "/contacts/start",
        {
          body: {
            phone: phone.trim(),
            name: name.trim() || undefined,
            phoneNumberId: selectedPhoneNumberId ?? undefined,
          },
        },
      );
      await notify(
        "Contact saved",
        `${contact.name ?? formatPhone(contact.phone)} was added. Opening their chat.`,
      );
      goToChat(conversation.id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const details = e.details as ExistsDetails | undefined;
        const existing = details?.contact;
        const label = existing?.name ?? (existing ? formatPhone(existing.phone) : "this contact");
        setError(`This number is already saved as ${label}.`);
        const edit = await confirm(
          "Contact already exists",
          `This number is already saved as ${label}. Same names are allowed, but each phone number can only be saved once. Edit that contact?`,
          "Edit contact",
        );
        if (edit && existing) beginEdit(existing);
      } else {
        setError((e as Error).message);
      }
    } finally {
      setSaving(false);
    }
  };

  const title =
    mode === "new-contact" ? (editing ? "Edit contact" : "New contact") : isDesktop ? "New chat" : "Select contact";

  const topInset = Math.max(insets.top, Platform.OS === "android" ? StatusBar.currentHeight ?? 0 : 0);

  const header = (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 12,
        paddingTop: embedded ? 12 : topInset + 8,
        paddingBottom: 10,
        backgroundColor: colors.card,
      }}
    >
      <Pressable
        onPress={() => {
          if (mode === "new-contact" && editing) {
            setEditing(null);
            setName("");
            setPhone("");
            setError(null);
            return;
          }
          if (mode === "new-contact" && initialMode === "picker") setMode("picker");
          else close();
        }}
        accessibilityLabel="Back"
        hitSlop={8}
        style={({ pressed }) => [{ padding: 6, opacity: pressed ? 0.6 : 1 }]}
      >
        <Ionicons name="arrow-back" size={22} color={colors.text} />
      </Pressable>
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 18, fontWeight: "700", color: colors.text }}>{title}</Text>
        {mode === "picker" ? (
          <Text style={styles.subtitle}>
            {loading ? "Loading…" : `${contacts.length} contact${contacts.length === 1 ? "" : "s"}`}
          </Text>
        ) : null}
      </View>
    </View>
  );

  if (mode === "new-contact") {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        {!embedded ? <ExpoStatusBar style="dark" /> : null}
        {header}
        <KeyboardAvoid offset={embedded ? 0 : 56} style={{ flex: 1 }}>
          <ScrollView
            contentContainerStyle={{ flexGrow: 1, padding: 16, alignItems: "center" }}
            keyboardShouldPersistTaps="handled"
          >
            <ContentColumn maxWidth={FORM_COLUMN_MAX} fill={false}>
              <View
                style={{
                  backgroundColor: colors.card,
                  borderRadius: 12,
                  padding: 16,
                }}
              >
                <Banner tone="info">
                  {editing
                    ? "This number is already in your contacts. You can update the name below."
                    : "Save a phone number to your directory. Numbers without + are Sri Lanka (+94). Other countries must start with + and the country code (e.g. +971…)."}
                </Banner>
                <Field
                  label="Name"
                  value={name}
                  onChangeText={setName}
                  placeholder="Customer name"
                  autoCapitalize="words"
                  autoFocus
                />
                <Field
                  label="Phone number"
                  value={phone}
                  onChangeText={setPhone}
                  placeholder="+94771234567"
                  keyboardType="phone-pad"
                  editable={!editing}
                  style={editing ? { opacity: 0.6 } : undefined}
                />
                <ErrorText>{error}</ErrorText>
                <View style={{ marginTop: 8 }}>
                  <Button
                    title={editing ? "Save changes" : "Save & open chat"}
                    onPress={saveNewContact}
                    loading={saving}
                    disabled={editing ? !name.trim() : !phone.trim()}
                    icon={editing ? "checkmark-outline" : "person-add-outline"}
                  />
                </View>
                {editing ? (
                  <Button
                    title="Open chat instead"
                    variant="secondary"
                    style={{ marginTop: 8 }}
                    onPress={() => openExisting(editing)}
                  />
                ) : null}
              </View>
            </ContentColumn>
          </ScrollView>
        </KeyboardAvoid>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.card }}>
      {!embedded ? <ExpoStatusBar style="dark" /> : null}
      {header}
      <View style={[styles.panelHeader, { paddingTop: 0, paddingBottom: 8 }]}>
        <Field value={search} onChangeText={setSearch} placeholder="Search name or phone" />
      </View>
      <ErrorText>{error}</ErrorText>
      <FlatList
        data={contacts}
        keyExtractor={(c) => c.id}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View>
            <ActionRow
              icon="people"
              label="New group"
              onPress={() => {
                close();
                router.push("/groups");
              }}
            />
            <ActionRow
              icon="person-add"
              label="New contact"
              onPress={() => {
                setEditing(null);
                setName("");
                setPhone("");
                setError(null);
                setMode("new-contact");
              }}
            />
            <Text style={[styles.subtitle, { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 }]}>
              Contacts{total ? ` · ${total}` : ""}
            </Text>
          </View>
        }
        onEndReached={() => void loadMore()}
        onEndReachedThreshold={0.4}
        ListFooterComponent={
          loadingMore ? (
            <ActivityIndicator style={{ marginVertical: 16 }} color={colors.primary} />
          ) : hasMore ? (
            <Pressable onPress={() => void loadMore()} style={{ paddingVertical: 14, alignItems: "center" }}>
              <Text style={{ color: colors.primary, fontWeight: "600" }}>Load more</Text>
            </Pressable>
          ) : null
        }
        ListEmptyComponent={
          loading ? (
            <ActivityIndicator style={{ marginTop: 24 }} color={colors.primary} />
          ) : (
            <Text style={[styles.subtitle, { padding: 16 }]}>
              No contacts yet. Tap New contact to add a phone number.
            </Text>
          )
        }
        renderItem={({ item: c }) => {
          const label = c.name ?? formatPhone(c.phone);
          const busy = openingId === c.id;
          return (
            <Pressable
              style={[styles.listItem, busy && { opacity: 0.6 }]}
              onPress={() => openExisting(c)}
              disabled={!!openingId}
            >
              <Avatar name={label} />
              <View style={styles.listContent}>
                <View style={[styles.row, { justifyContent: "space-between", gap: 8, alignItems: "center" }]}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.title} numberOfLines={1}>
                      {label}
                    </Text>
                    <Text style={styles.subtitle} numberOfLines={1}>
                      {c.name ? formatPhone(c.phone) : c.optedOut ? "Opted out" : "Tap to message"}
                      {c.optedOut && c.name ? " · Opted out" : ""}
                    </Text>
                  </View>
                  {busy ? <ActivityIndicator color={colors.primary} /> : null}
                </View>
              </View>
              <View style={styles.listHairline} />
            </Pressable>
          );
        }}
      />
    </View>
  );
}

function ActionRow({
  icon,
  label,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.listItem, pressed && { backgroundColor: "#F0F4F3" }]}
    >
      <View
        style={{
          width: 44,
          height: 44,
          borderRadius: 22,
          backgroundColor: colors.primary,
          alignItems: "center",
          justifyContent: "center",
          marginRight: 12,
        }}
      >
        <Ionicons name={icon} size={22} color="#fff" />
      </View>
      <Text style={[styles.title, { flex: 1 }]}>{label}</Text>
    </Pressable>
  );
}
