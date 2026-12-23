import { useCallback, useEffect, useRef, useState } from "react";
import { FlatList, Pressable, RefreshControl, Text, View } from "react-native";
import { Redirect, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useDesktopChat } from "@/lib/desktopChat";
import type { Role, TeamUser, WaPhoneLine } from "@/lib/types";
import { formatDateTime } from "@/lib/format";
import { ContentColumn, LIST_COLUMN_MAX } from "@/lib/layout";
import {
  Avatar,
  Button,
  colors,
  confirm,
  ErrorText,
  notify,
  Field,
  Screen,
  Sheet,
  styles,
} from "@/components/ui";

const ROLE_LABEL: Record<Role, string> = { OWNER: "Owner", ADMIN: "Admin", STAFF: "Staff" };

export default function TeamScreen() {
  const { user: me, isManager, isOwner } = useAuth();
  const { openStaffInbox } = useDesktopChat();
  const [users, setUsers] = useState<TeamUser[]>([]);
  const [waLines, setWaLines] = useState<WaPhoneLine[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<TeamUser | "new" | null>(null);
  const hasData = useRef(false);

  const load = useCallback(async () => {
    if (!hasData.current) setLoading(true);
    try {
      const [{ users: nextUsers }, { lines }] = await Promise.all([
        api<{ users: TeamUser[] }>("/users"),
        api<{ lines: WaPhoneLine[] }>("/users/wa-lines"),
      ]);
      setUsers(nextUsers);
      setWaLines(lines);
      hasData.current = true;
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  if (!isManager) return <Redirect href="/" />;

  return (
    <Screen>
      <ContentColumn maxWidth={LIST_COLUMN_MAX}>
        <View style={[styles.panel, { borderRadius: 12, overflow: "hidden", marginVertical: 12 }]}>
          <View
            style={[
              styles.panelHeader,
              {
                flexDirection: "row",
                alignItems: "flex-start",
                gap: 12,
                paddingBottom: 8,
              },
            ]}
          >
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ fontSize: 22, fontWeight: "700", color: colors.text }}>Team</Text>
              <Text style={styles.subtitle}>
                Edit accounts and assign WhatsApp numbers.
                {isOwner ? " As owner, you can Oversee a staff member's Inbox, Contacts, and Groups." : ""}
              </Text>
            </View>
            <Pressable
              onPress={() => setEditing("new")}
              accessibilityLabel="Add team member"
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
                  marginTop: 2,
                },
              ]}
            >
              <Ionicons name="person-add-outline" size={18} color="#fff" />
              <Text style={{ color: "#fff", fontWeight: "600", fontSize: 13 }}>Add</Text>
            </Pressable>
          </View>
          <ErrorText>{error}</ErrorText>
          <FlatList
            style={{ flex: 1 }}
            data={users}
            keyExtractor={(u) => u.id}
            refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />}
            contentContainerStyle={{ paddingBottom: 24 }}
            renderItem={({ item: u }) => {
              const isSelf = u.id === me?.id;
              return (
                <View style={[styles.listItem, !u.isActive && { opacity: 0.5 }, { alignItems: "flex-start" }]}>
                  <Avatar name={u.name} />
                  <View style={[styles.listContent, { minHeight: undefined }]}>
                    <Text style={styles.title}>
                      {u.name} {isSelf ? "(you)" : ""}
                    </Text>
                    <Text style={styles.subtitle}>
                      {u.email} · {ROLE_LABEL[u.role]} · {u._count.groups} groups
                      {u.isActive ? "" : " · Disabled"}
                    </Text>
                    <Text style={styles.subtitle}>
                      {u.waLines?.length
                        ? `Numbers: ${u.waLines.map((l) => l.displayPhone).join(", ")}`
                        : u.role === "STAFF"
                          ? "No WhatsApp number assigned"
                          : "All WhatsApp numbers"}
                    </Text>
                    <Text style={styles.subtitle}>
                      {u.lastLoginAt ? `Last login ${formatDateTime(u.lastLoginAt)}` : "Never logged in"}
                    </Text>
                    <View style={[styles.row, { gap: 8, marginTop: 10, flexWrap: "wrap" }]}>
                      <Button
                        title="Edit"
                        variant="secondary"
                        icon="create-outline"
                        onPress={() => setEditing(u)}
                        style={{ minHeight: 36, paddingHorizontal: 12 }}
                      />
                      {!isSelf && isOwner && (
                        <Button
                          title="Oversee"
                          variant="secondary"
                          icon="eye-outline"
                          onPress={() => openStaffInbox({ id: u.id, name: u.name })}
                          style={{
                            minHeight: 36,
                            paddingHorizontal: 12,
                            backgroundColor: "#FFFAEB",
                            borderColor: "#FDB022",
                          }}
                        />
                      )}
                    </View>
                  </View>
                  <View style={styles.listHairline} />
                </View>
              );
            }}
          />
        </View>
      </ContentColumn>
      {editing && (
        <UserSheet
          user={editing === "new" ? null : editing}
          waLines={waLines}
          canManageAdmins={me?.role === "OWNER"}
          isSelf={editing !== "new" && editing.id === me?.id}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </Screen>
  );
}

function UserSheet({
  user,
  waLines,
  canManageAdmins,
  isSelf,
  onClose,
  onSaved,
}: {
  user: TeamUser | null;
  waLines: WaPhoneLine[];
  canManageAdmins: boolean;
  isSelf: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(user?.name ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role>(user?.role ?? "STAFF");
  const [selectedLines, setSelectedLines] = useState<Set<string>>(
    () => new Set(user?.waLines?.map((l) => l.id) ?? (waLines.length === 1 ? [waLines[0].id] : [])),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const roles: Role[] = canManageAdmins ? ["STAFF", "ADMIN", "OWNER"] : ["STAFF"];

  useEffect(() => {
    if (!user && waLines.length === 1) setSelectedLines(new Set([waLines[0].id]));
  }, [user, waLines]);

  const toggleLine = (id: string) => {
    setSelectedLines((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const save = async (extra: Partial<{ isActive: boolean }> = {}) => {
    setSaving(true);
    setError(null);
    try {
      const waPhoneLineIds = [...selectedLines];
      if (user) {
        await api(`/users/${user.id}`, {
          method: "PATCH",
          body: {
            name: name.trim(),
            ...(isSelf ? {} : { role }),
            ...(password ? { password } : {}),
            waPhoneLineIds,
            ...extra,
          },
        });
      } else {
        await api("/users", {
          body: { name: name.trim(), email: email.trim(), password, role, waPhoneLineIds },
        });
      }
      notify(
        user ? "Team member updated" : "Team member added",
        user
          ? `${name.trim()} was saved.`
          : `${name.trim()} was added. They can sign in with ${email.trim()}.`,
      );
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!user || isSelf) return;
    const ok = await confirm(
      "Delete team member",
      `Permanently delete ${user.name}? Their groups and contacts stay with you. This cannot be undone.`,
      "Delete",
    );
    if (!ok) return;
    setSaving(true);
    setError(null);
    try {
      await api(`/users/${user.id}`, { method: "DELETE" });
      notify("Team member removed", `${user.name} was deleted. Their groups and contacts stay with you.`);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet visible title={user ? `Edit ${user.name}` : "Add team member"} onClose={onClose}>
      <Field label="Full name" value={name} onChangeText={setName} />
      {!user && (
        <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
      )}
      <Field
        label={user ? "Reset password (leave empty to keep)" : "Temporary password"}
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        placeholder="Min 10 characters, letters and numbers"
      />
      {!isSelf && (
        <>
          <Text style={styles.label}>Role</Text>
          <View style={[styles.row, { gap: 8, marginBottom: 12, flexWrap: "wrap" }]}>
            {roles.map((r) => (
              <Pressable
                key={r}
                onPress={() => setRole(r)}
                style={{
                  paddingVertical: 8,
                  paddingHorizontal: 14,
                  borderRadius: 20,
                  borderWidth: 1,
                  borderColor: role === r ? colors.primary : colors.border,
                  backgroundColor: role === r ? "#E0F2EF" : colors.card,
                }}
              >
                <Text style={{ color: role === r ? colors.primary : colors.text, fontWeight: "600" }}>{ROLE_LABEL[r]}</Text>
              </Pressable>
            ))}
          </View>
        </>
      )}

      <Text style={styles.label}>WhatsApp numbers they can use</Text>
      <Text style={[styles.subtitle, { marginBottom: 8 }]}>
        Staff only see groups, contacts, and chats for the numbers you assign. Admins and owners can use every number.
      </Text>
      {waLines.length === 0 ? (
        <Text style={[styles.subtitle, { marginBottom: 12 }]}>
          No WhatsApp number is configured yet. Set WA_PHONE_NUMBER_ID (and optionally WA_DISPLAY_PHONE) on the server.
        </Text>
      ) : (
        <View style={{ gap: 8, marginBottom: 12 }}>
          {waLines.map((line) => {
            const on = selectedLines.has(line.id);
            return (
              <Pressable
                key={line.id}
                onPress={() => toggleLine(line.id)}
                style={{
                  padding: 12,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: on ? colors.primary : colors.border,
                  backgroundColor: on ? "#E0F2EF" : colors.card,
                }}
              >
                <Text style={{ fontWeight: "600", color: colors.text }}>
                  {line.label ? `${line.label} · ` : ""}
                  {line.displayPhone}
                </Text>
                <Text style={styles.subtitle}>ID {line.phoneNumberId}</Text>
              </Pressable>
            );
          })}
        </View>
      )}

      <ErrorText>{error}</ErrorText>
      <Button title={user ? "Save changes" : "Create account"} onPress={() => save()} loading={saving} />
      {user && !isSelf && (
        <>
          <Button
            title={user.isActive ? "Disable account" : "Re-enable account"}
            variant={user.isActive ? "secondary" : "secondary"}
            onPress={() => save({ isActive: !user.isActive })}
            style={{ marginTop: 8 }}
          />
          <Button title="Delete member" variant="danger" onPress={remove} style={{ marginTop: 8 }} />
        </>
      )}
    </Sheet>
  );
}
