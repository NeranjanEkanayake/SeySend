import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { Redirect, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useDesktopChat } from "@/lib/desktopChat";
import { useWaLine } from "@/lib/waLineContext";
import type { Department, PackageLimits, Role, TeamSummary, TeamUser, WaPhoneLine } from "@/lib/types";
import { formatDateTime } from "@/lib/format";
import { ContentColumn, LIST_COLUMN_MAX } from "@/lib/layout";
import {
  Avatar,
  Button,
  colors,
  confirm,
  ErrorText,
  Field,
  notify,
  Screen,
  Segmented,
  Sheet,
  styles,
} from "@/components/ui";

const ROLE_LABEL: Record<Role, string> = {
  OWNER: "Owner",
  ADMIN: "Administrator",
  STAFF: "Employee",
};

const ROLE_TONE: Record<Role, { bg: string; fg: string }> = {
  OWNER: { bg: "#0D1B37", fg: "#FFFFFF" },
  ADMIN: { bg: "#E0F4F5", fg: "#00666E" },
  STAFF: { bg: "#F1F5F9", fg: "#334155" },
};

type TeamSection = "hierarchy" | "numbers" | "departments";

export default function TeamScreen() {
  const { user: me, isManager, isOwner } = useAuth();
  const { openStaffInbox } = useDesktopChat();
  const { refreshLines } = useWaLine();

  const [section, setSection] = useState<TeamSection>("hierarchy");
  const [users, setUsers] = useState<TeamUser[]>([]);
  const [summary, setSummary] = useState<TeamSummary | null>(null);
  const [limits, setLimits] = useState<PackageLimits | null>(null);
  const [waLines, setWaLines] = useState<WaPhoneLine[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [search, setSearch] = useState("");
  const [deptFilter, setDeptFilter] = useState<string>("ALL");
  const [expandedRoles, setExpandedRoles] = useState<Record<Role, boolean>>({
    OWNER: true,
    ADMIN: true,
    STAFF: true,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingUser, setEditingUser] = useState<TeamUser | "new" | null>(null);
  const [editingLine, setEditingLine] = useState<WaPhoneLine | "new" | null>(null);
  const [newDeptName, setNewDeptName] = useState("");
  const [newDeptKind, setNewDeptKind] = useState<"DEPARTMENT" | "PROJECT">("DEPARTMENT");
  const [deptSaving, setDeptSaving] = useState(false);
  const hasData = useRef(false);

  const load = useCallback(async () => {
    if (!hasData.current) setLoading(true);
    try {
      const [usersRes, linesRes, deptsRes] = await Promise.all([
        api<{ users: TeamUser[]; summary?: TeamSummary; packageLimits?: PackageLimits }>("/users"),
        api<{ lines: WaPhoneLine[]; packageLimits?: PackageLimits }>("/wa-lines"),
        api<{ departments: Department[] }>("/departments"),
      ]);
      setUsers(usersRes.users);
      setSummary(usersRes.summary ?? null);
      setLimits(usersRes.packageLimits ?? linesRes.packageLimits ?? null);
      setWaLines(linesRes.lines);
      setDepartments(deptsRes.departments);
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
      void load();
    }, [load]),
  );

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (deptFilter !== "ALL" && !u.departments?.some((d) => d.id === deptFilter)) {
        return false;
      }
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.departments?.some((d) => d.name.toLowerCase().includes(q)) ||
        u.waLines.some((l) => (l.label ?? l.displayPhone).toLowerCase().includes(q))
      );
    });
  }, [users, search, deptFilter]);

  const byRole = useMemo(() => {
    return {
      OWNER: filteredUsers.filter((u) => u.role === "OWNER"),
      ADMIN: filteredUsers.filter((u) => u.role === "ADMIN"),
      STAFF: filteredUsers.filter((u) => u.role === "STAFF"),
    };
  }, [filteredUsers]);

  if (!isManager) return <Redirect href="/" />;

  const toggleRoleSection = (role: Role) => {
    setExpandedRoles((prev) => ({ ...prev, [role]: !prev[role] }));
  };

  const createDepartment = async () => {
    if (!newDeptName.trim()) return;
    setDeptSaving(true);
    try {
      await api("/departments", { body: { name: newDeptName.trim(), kind: newDeptKind } });
      setNewDeptName("");
      await load();
      notify("Saved", "Department/project created.");
    } catch (e) {
      notify("Error", (e as Error).message);
    } finally {
      setDeptSaving(false);
    }
  };

  const deleteDepartment = async (d: Department) => {
    if (!(await confirm("Delete department", `Delete "${d.name}"? Staff and groups remain intact.`, "Delete"))) {
      return;
    }
    try {
      await api(`/departments/${d.id}`, { method: "DELETE" });
      await load();
    } catch (e) {
      notify("Error", (e as Error).message);
    }
  };

  const seatFull = limits ? (limits.usedSeats ?? users.length) >= limits.maxUsers : false;
  const activeLinesCount = limits?.activeWaLines ?? waLines.filter((l) => l.isActive).length;

  return (
    <Screen>
      <ContentColumn maxWidth={LIST_COLUMN_MAX}>
        <View style={[styles.panel, { borderRadius: 12, overflow: "hidden", marginVertical: 12 }]}>
          <View style={[styles.panelHeader, { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingBottom: 8 }]}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ fontSize: 22, fontWeight: "700", color: colors.primaryDark }}>Team & Numbers</Text>
              <Text style={styles.subtitle}>
                {limits
                  ? `${limits.name} · ${limits.usedSeats ?? users.length} / ${limits.maxUsers} user accounts · ${activeLinesCount} / ${limits.maxActiveWaLines} active WhatsApp numbers`
                  : "Manage authority levels, WhatsApp numbers, and departments."}
              </Text>
            </View>
            {section === "hierarchy" ? (
              <Pressable
                onPress={() => setEditingUser("new")}
                accessibilityLabel="Add team member"
                style={({ pressed }) => [
                  ts.addBtn,
                  seatFull && { backgroundColor: colors.muted },
                  pressed && { opacity: 0.85 },
                ]}
              >
                <Ionicons name="person-add-outline" size={18} color="#fff" />
                <Text style={ts.addBtnText}>Add User</Text>
              </Pressable>
            ) : section === "numbers" && isOwner ? (
              <Pressable
                onPress={() => setEditingLine("new")}
                accessibilityLabel="Add WhatsApp number"
                style={({ pressed }) => [ts.addBtn, pressed && { opacity: 0.85 }]}
              >
                <Ionicons name="add" size={18} color="#fff" />
                <Text style={ts.addBtnText}>Add Number</Text>
              </Pressable>
            ) : null}
          </View>

          {summary ? (
            <View style={ts.kpiRow}>
              <KpiChip label="Owners" value={summary.owners} />
              <KpiChip label="Admins" value={summary.admins} />
              <KpiChip label="Employees" value={summary.staff} />
              <KpiChip label="Active" value={summary.active} tone="#16A34A" />
              <KpiChip label="Disabled" value={summary.disabled} tone={colors.warning} />
            </View>
          ) : null}

          <Segmented<TeamSection>
            options={[
              { value: "hierarchy", label: "Hierarchy" },
              { value: "numbers", label: "WhatsApp Numbers" },
              { value: "departments", label: "Departments" },
            ]}
            value={section}
            onChange={setSection}
          />

          <ErrorText>{error}</ErrorText>

          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingBottom: 28 }}
            refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
          >
            {section === "hierarchy" ? (
              <View>
                <View style={{ paddingHorizontal: 16, paddingTop: 6, paddingBottom: 8 }}>
                  <Field
                    value={search}
                    onChangeText={setSearch}
                    placeholder="Search name, email, number, or department"
                    containerStyle={{ marginBottom: 8 }}
                  />
                  {departments.length > 0 ? (
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                      <FilterPill
                        label="All departments"
                        active={deptFilter === "ALL"}
                        onPress={() => setDeptFilter("ALL")}
                      />
                      {departments.map((d) => (
                        <FilterPill
                          key={d.id}
                          label={d.name}
                          active={deptFilter === d.id}
                          onPress={() => setDeptFilter(d.id)}
                        />
                      ))}
                    </ScrollView>
                  ) : null}
                </View>

                {(["OWNER", "ADMIN", "STAFF"] as Role[]).map((role) => {
                  const list = byRole[role];
                  const open = expandedRoles[role];
                  const tone = ROLE_TONE[role];
                  return (
                    <View key={role} style={ts.roleSection}>
                      <Pressable style={ts.roleHeader} onPress={() => toggleRoleSection(role)}>
                        <Ionicons
                          name={open ? "chevron-down" : "chevron-forward"}
                          size={18}
                          color={colors.primaryDark}
                        />
                        <View style={[ts.roleBadge, { backgroundColor: tone.bg }]}>
                          <Text style={[ts.roleBadgeText, { color: tone.fg }]}>{ROLE_LABEL[role]}s</Text>
                        </View>
                        <Text style={[styles.subtitle, { marginTop: 0 }]}>
                          {list.length} account{list.length === 1 ? "" : "s"}
                        </Text>
                      </Pressable>

                      {open
                        ? list.map((u) => {
                            const isSelf = u.id === me?.id;
                            return (
                              <View
                                key={u.id}
                                style={[
                                  styles.listItem,
                                  !u.isActive && { opacity: 0.6 },
                                  { alignItems: "flex-start" },
                                ]}
                              >
                                <Avatar name={u.name} />
                                <View style={[styles.listContent, { minHeight: undefined }]}>
                                  <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                                    <Text style={styles.title}>
                                      {u.name}
                                      {isSelf ? " (you)" : ""}
                                    </Text>
                                    {!u.isActive ? (
                                      <Text style={ts.disabledTag}>Disabled (seat retained)</Text>
                                    ) : null}
                                  </View>
                                  <Text style={styles.subtitle}>{u.email}</Text>
                                  <Text style={[styles.subtitle, { fontSize: 12 }]}>
                                    {u.role === "OWNER"
                                      ? "WhatsApp: All organization numbers"
                                      : u.waLines.length
                                        ? `WhatsApp: ${u.waLines.map((l) => l.label || l.displayPhone).join(", ")}`
                                        : "WhatsApp: No number assigned"}
                                  </Text>
                                  {u.departments?.length ? (
                                    <Text style={[styles.subtitle, { fontSize: 12 }]}>
                                      Dept/Project: {u.departments.map((d) => d.name).join(", ")}
                                    </Text>
                                  ) : null}
                                  {u.assignedGroups?.length ? (
                                    <Text style={[styles.subtitle, { fontSize: 12 }]}>
                                      Assigned groups: {u.assignedGroups.map((g) => g.name).join(", ")}
                                    </Text>
                                  ) : null}
                                  {u.lastLoginAt ? (
                                    <Text style={[styles.subtitle, { fontSize: 11 }]}>
                                      Last login {formatDateTime(u.lastLoginAt)}
                                    </Text>
                                  ) : null}
                                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
                                    {isOwner && u.role === "STAFF" && u.isActive ? (
                                      <Button
                                        title="Oversee"
                                        variant="secondary"
                                        onPress={() => openStaffInbox({ id: u.id, name: u.name })}
                                        style={ts.smallBtn}
                                      />
                                    ) : null}
                                    {(isOwner || u.role === "STAFF") && !isSelf ? (
                                      <Button
                                        title="Edit"
                                        variant="secondary"
                                        onPress={() => setEditingUser(u)}
                                        style={ts.smallBtn}
                                      />
                                    ) : null}
                                  </View>
                                </View>
                                <View style={styles.listHairline} />
                              </View>
                            );
                          })
                        : null}
                    </View>
                  );
                })}
              </View>
            ) : null}

            {section === "numbers" ? (
              <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
                <Text style={[styles.subtitle, { marginBottom: 12 }]}>
                  {limits
                    ? `${activeLinesCount} of ${limits.maxActiveWaLines} active WhatsApp numbers in use (${limits.name}). Historical numbers are disabled rather than deleted to preserve message history.`
                    : "Manage configured WhatsApp Business numbers and employee access."}
                </Text>
                {waLines.map((line) => (
                  <View key={line.id} style={[ts.lineCard, !line.isActive && { opacity: 0.65 }]}>
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.title}>{line.label || line.displayPhone}</Text>
                        <Text style={styles.subtitle}>
                          {line.displayPhone} · ID: {line.phoneNumberId}
                        </Text>
                        {line.wabaId ? (
                          <Text style={[styles.subtitle, { fontSize: 12 }]}>WABA: {line.wabaId}</Text>
                        ) : null}
                        {line.department ? (
                          <Text style={[styles.subtitle, { fontSize: 12 }]}>Department/Project: {line.department}</Text>
                        ) : null}
                        <Text style={[styles.subtitle, { fontSize: 12 }]}>
                          Status: {line.isActive ? line.status || "CONNECTED" : "DISCONNECTED (Disabled)"} ·{" "}
                          {line.assignedUsers?.length ?? 0} assigned
                        </Text>
                      </View>
                      <Button
                        title="Manage"
                        variant="secondary"
                        onPress={() => setEditingLine(line)}
                        style={ts.smallBtn}
                      />
                    </View>
                  </View>
                ))}
              </View>
            ) : null}

            {section === "departments" ? (
              <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
                <Text style={[styles.subtitle, { marginBottom: 12 }]}>
                  Define organization departments and projects to organize employees and groups. Departments aid
                  organization and visibility without granting implicit number access.
                </Text>
                <Field
                  label="New Department or Project"
                  value={newDeptName}
                  onChangeText={setNewDeptName}
                  placeholder="e.g. Operations, Qatar Project, Customer Support"
                />
                <View style={{ flexDirection: "row", gap: 8, marginBottom: 12 }}>
                  <FilterPill
                    label="Department"
                    active={newDeptKind === "DEPARTMENT"}
                    onPress={() => setNewDeptKind("DEPARTMENT")}
                  />
                  <FilterPill
                    label="Project"
                    active={newDeptKind === "PROJECT"}
                    onPress={() => setNewDeptKind("PROJECT")}
                  />
                </View>
                <Button
                  title="Add Department / Project"
                  onPress={() => void createDepartment()}
                  loading={deptSaving}
                  disabled={!newDeptName.trim()}
                  style={{ marginBottom: 16 }}
                />

                {departments.map((d) => (
                  <View key={d.id} style={ts.lineCard}>
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                      <View>
                        <Text style={styles.title}>{d.name}</Text>
                        <Text style={styles.subtitle}>
                          {d.kind === "PROJECT" ? "Project" : "Department"} · {d.memberCount ?? 0} employees ·{" "}
                          {d.groupCount ?? 0} groups
                        </Text>
                      </View>
                      {isOwner ? (
                        <Button
                          title="Delete"
                          variant="danger"
                          onPress={() => void deleteDepartment(d)}
                          style={ts.smallBtn}
                        />
                      ) : null}
                    </View>
                  </View>
                ))}
              </View>
            ) : null}
          </ScrollView>
        </View>
      </ContentColumn>

      <UserEditorSheet
        target={editingUser}
        isOwner={isOwner}
        waLines={waLines.filter((l) => l.isActive)}
        departments={departments}
        onClose={() => setEditingUser(null)}
        onSaved={async () => {
          setEditingUser(null);
          await load();
          await refreshLines();
        }}
      />

      <WaLineEditorSheet
        target={editingLine}
        isOwner={isOwner}
        users={users.filter((u) => u.role !== "OWNER")}
        onClose={() => setEditingLine(null)}
        onSaved={async () => {
          setEditingLine(null);
          await load();
          await refreshLines();
        }}
      />
    </Screen>
  );
}

function KpiChip({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <View style={ts.kpiChip}>
      <Text style={[ts.kpiValue, tone ? { color: tone } : null]}>{value}</Text>
      <Text style={ts.kpiLabel}>{label}</Text>
    </View>
  );
}

function FilterPill({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[ts.pill, active && ts.pillActive]}>
      <Text style={[ts.pillText, active && ts.pillTextActive]}>{label}</Text>
    </Pressable>
  );
}

function UserEditorSheet({
  target,
  isOwner,
  waLines,
  departments,
  onClose,
  onSaved,
}: {
  target: TeamUser | "new" | null;
  isOwner: boolean;
  waLines: WaPhoneLine[];
  departments: Department[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const isNew = target === "new";
  const user = target && target !== "new" ? target : null;
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role>("STAFF");
  const [isActive, setIsActive] = useState(true);
  const [selectedLines, setSelectedLines] = useState<string[]>([]);
  const [selectedDepts, setSelectedDepts] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    setError(null);
    setPassword("");
    if (user) {
      setName(user.name);
      setEmail(user.email);
      setRole(user.role);
      setIsActive(user.isActive);
      setSelectedLines(user.waLines.map((l) => l.id));
      setSelectedDepts(user.departments?.map((d) => d.id) ?? []);
    } else {
      setName("");
      setEmail("");
      setRole("STAFF");
      setIsActive(true);
      setSelectedLines([]);
      setSelectedDepts([]);
    }
  }, [target, user]);

  const toggleId = (list: string[], id: string, setter: (v: string[]) => void) => {
    setter(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      if (isNew) {
        await api("/users", {
          body: {
            name: name.trim(),
            email: email.trim(),
            password,
            role,
            waPhoneLineIds: role === "OWNER" ? undefined : selectedLines,
            departmentIds: selectedDepts,
          },
        });
      } else if (user) {
        await api(`/users/${user.id}`, {
          method: "PATCH",
          body: {
            name: name.trim(),
            role: isOwner ? role : undefined,
            isActive,
            password: password || undefined,
            waPhoneLineIds: role === "OWNER" ? undefined : selectedLines,
            departmentIds: selectedDepts,
          },
        });
      }
      await onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const offboard = async () => {
    if (!user) return;
    const ok = await confirm(
      "Offboard employee",
      `Offboard ${user.name}? This revokes access, removes active assignments, and frees 1 Enterprise 40 Plus seat while preserving all messages, broadcasts, groups, and audit history.`,
      "Offboard",
    );
    if (!ok) return;
    setSaving(true);
    setError(null);
    try {
      await api(`/users/${user.id}`, { method: "DELETE" });
      await onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet visible={!!target} title={isNew ? "Add team member" : `Edit ${user?.name ?? ""}`} onClose={onClose}>
      <Field label="Full name" value={name} onChangeText={setName} placeholder="Employee name" />
      {isNew ? (
        <Field
          label="Email"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          keyboardType="email-address"
          placeholder="employee@company.com"
        />
      ) : null}
      <Field
        label={isNew ? "Password" : "Reset password (optional)"}
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        placeholder="Min 10 characters with letters and numbers"
      />

      {isOwner ? (
        <View style={{ marginBottom: 12 }}>
          <Text style={styles.label}>Authority Level</Text>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            {(["STAFF", "ADMIN", "OWNER"] as Role[]).map((r) => (
              <FilterPill key={r} label={ROLE_LABEL[r]} active={role === r} onPress={() => setRole(r)} />
            ))}
          </View>
        </View>
      ) : null}

      {role !== "OWNER" ? (
        <View style={{ marginBottom: 12 }}>
          <Text style={styles.label}>Assigned WhatsApp Numbers (explicit access)</Text>
          {waLines.length === 0 ? (
            <Text style={styles.subtitle}>No active WhatsApp numbers configured.</Text>
          ) : (
            <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
              {waLines.map((l) => (
                <FilterPill
                  key={l.id}
                  label={l.label || l.displayPhone}
                  active={selectedLines.includes(l.id)}
                  onPress={() => toggleId(selectedLines, l.id, setSelectedLines)}
                />
              ))}
            </View>
          )}
        </View>
      ) : null}

      {departments.length > 0 ? (
        <View style={{ marginBottom: 12 }}>
          <Text style={styles.label}>Departments & Projects</Text>
          <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
            {departments.map((d) => (
              <FilterPill
                key={d.id}
                label={d.name}
                active={selectedDepts.includes(d.id)}
                onPress={() => toggleId(selectedDepts, d.id, setSelectedDepts)}
              />
            ))}
          </View>
        </View>
      ) : null}

      {user ? (
        <View style={{ marginBottom: 12 }}>
          <Text style={styles.label}>Account Status (Disabling retains subscription seat)</Text>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <FilterPill label="Active" active={isActive} onPress={() => setIsActive(true)} />
            <FilterPill label="Disabled" active={!isActive} onPress={() => setIsActive(false)} />
          </View>
        </View>
      ) : null}

      <ErrorText>{error}</ErrorText>
      <Button
        title={isNew ? "Create Account" : "Save Changes"}
        onPress={() => void save()}
        loading={saving}
        disabled={!name.trim() || (isNew && (!email.trim() || !password))}
      />
      {user ? (
        <Button
          title="Offboard Account (Release Seat)"
          variant="danger"
          onPress={() => void offboard()}
          disabled={saving}
          style={{ marginTop: 10 }}
        />
      ) : null}
    </Sheet>
  );
}

function WaLineEditorSheet({
  target,
  isOwner,
  users,
  onClose,
  onSaved,
}: {
  target: WaPhoneLine | "new" | null;
  isOwner: boolean;
  users: TeamUser[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const isNew = target === "new";
  const line = target && target !== "new" ? target : null;
  const [phoneNumberId, setPhoneNumberId] = useState("");
  const [wabaId, setWabaId] = useState("");
  const [displayPhone, setDisplayPhone] = useState("");
  const [label, setLabel] = useState("");
  const [department, setDepartment] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [assignedUserIds, setAssignedUserIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    setError(null);
    if (line) {
      setPhoneNumberId(line.phoneNumberId);
      setWabaId(line.wabaId ?? "");
      setDisplayPhone(line.displayPhone);
      setLabel(line.label ?? "");
      setDepartment(line.department ?? "");
      setIsActive(line.isActive);
      setAssignedUserIds(line.assignedUsers?.map((u) => u.id) ?? []);
    } else {
      setPhoneNumberId("");
      setWabaId("");
      setDisplayPhone("");
      setLabel("");
      setDepartment("");
      setIsActive(true);
      setAssignedUserIds([]);
    }
  }, [target, line]);

  const toggleUser = (uid: string) => {
    setAssignedUserIds((prev) => (prev.includes(uid) ? prev.filter((x) => x !== uid) : [...prev, uid]));
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      if (isNew) {
        await api("/wa-lines", {
          body: {
            phoneNumberId: phoneNumberId.trim(),
            wabaId: wabaId.trim() || null,
            displayPhone: displayPhone.trim(),
            label: label.trim() || null,
            department: department.trim() || null,
            isActive,
          },
        });
      } else if (line) {
        await api(`/wa-lines/${line.id}`, {
          method: "PATCH",
          body: {
            displayPhone: displayPhone.trim(),
            wabaId: isOwner ? wabaId.trim() || null : undefined,
            label: label.trim() || null,
            department: department.trim() || null,
            isActive: isOwner ? isActive : undefined,
            userIds: assignedUserIds,
          },
        });
      }
      await onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet
      visible={!!target}
      title={isNew ? "Configure WhatsApp Number" : `Manage ${line?.label || line?.displayPhone || ""}`}
      onClose={onClose}
    >
      {isNew ? (
        <Field
          label="Meta Phone Number ID"
          value={phoneNumberId}
          onChangeText={setPhoneNumberId}
          placeholder="e.g. 109876543210"
        />
      ) : null}
      <Field label="Formatted Phone Number" value={displayPhone} onChangeText={setDisplayPhone} placeholder="+94771234567" />
      <Field label="Friendly Label" value={label} onChangeText={setLabel} placeholder="e.g. Sales Line A" />
      <Field
        label="Department / Project Label"
        value={department}
        onChangeText={setDepartment}
        placeholder="e.g. Qatar Operations"
      />
      {isOwner ? (
        <Field label="WhatsApp Business Account (WABA) ID" value={wabaId} onChangeText={setWabaId} placeholder="Optional WABA ID" />
      ) : null}
      {isOwner ? (
        <View style={{ marginBottom: 12 }}>
          <Text style={styles.label}>Line Status (Max 3 active under Enterprise 40 Plus)</Text>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <FilterPill label="Active (Connected)" active={isActive} onPress={() => setIsActive(true)} />
            <FilterPill label="Disabled (Disconnected)" active={!isActive} onPress={() => setIsActive(false)} />
          </View>
        </View>
      ) : null}
      {!isNew ? (
        <View style={{ marginBottom: 12 }}>
          <Text style={styles.label}>Assigned Employees & Administrators</Text>
          <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
            {users.map((u) => (
              <FilterPill
                key={u.id}
                label={`${u.name} (${ROLE_LABEL[u.role]})`}
                active={assignedUserIds.includes(u.id)}
                onPress={() => toggleUser(u.id)}
              />
            ))}
          </View>
        </View>
      ) : null}
      <ErrorText>{error}</ErrorText>
      <Button
        title={isNew ? "Save Number" : "Update Number"}
        onPress={() => void save()}
        loading={saving}
        disabled={!displayPhone.trim() || (isNew && !phoneNumberId.trim())}
      />
    </Sheet>
  );
}

const ts = StyleSheet.create({
  addBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 40,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: colors.primary,
    flexShrink: 0,
    marginTop: 2,
  },
  addBtnText: { color: "#fff", fontWeight: "600", fontSize: 13 },
  kpiRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 6,
  },
  kpiChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: "#F1F5F9",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  kpiValue: { fontSize: 13, fontWeight: "700", color: colors.primaryDark },
  kpiLabel: { fontSize: 12, color: colors.muted },
  roleSection: { marginTop: 8 },
  roleHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: "#F8FAFC",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  roleBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 },
  roleBadgeText: { fontSize: 12, fontWeight: "700" },
  disabledTag: {
    fontSize: 11,
    fontWeight: "600",
    color: colors.warning,
    backgroundColor: colors.warningBg,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
  },
  smallBtn: { minHeight: 34, paddingHorizontal: 12, paddingVertical: 6 },
  lineCard: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    padding: 12,
    marginBottom: 10,
    backgroundColor: colors.card,
  },
  pill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  pillActive: {
    borderColor: colors.primary,
    backgroundColor: "#E0F4F5",
  },
  pillText: { fontSize: 12, fontWeight: "600", color: colors.text },
  pillTextActive: { color: colors.primaryDark },
});
