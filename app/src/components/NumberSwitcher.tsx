import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useWaLine } from "@/lib/waLineContext";
import { Badge, colors, Sheet, styles } from "./ui";

function statusColor(status?: string, isActive?: boolean) {
  if (!isActive || status === "DISCONNECTED") return colors.danger;
  if (status === "PENDING") return colors.warning;
  return "#16A34A";
}

function statusLabel(status?: string, isActive?: boolean) {
  if (!isActive || status === "DISCONNECTED") return "Disconnected";
  if (status === "PENDING") return "Pending";
  return "Connected";
}

/**
 * Compact WhatsApp Number Switcher for Desktop sidebar and Mobile screens.
 * - 1 assigned number: simple non-intrusive pill showing active number & status.
 * - 2+ assigned numbers: clickable switcher opening a clean selection sheet with unread counts.
 */
export function NumberSwitcher({ onSwitched }: { onSwitched?: (phoneNumberId: string) => void }) {
  const { lines, selectedLine, selectLine } = useWaLine();
  const [open, setOpen] = useState(false);

  if (!selectedLine) return null;
  const multi = lines.length > 1;
  const otherUnread = lines
    .filter((l) => l.phoneNumberId !== selectedLine.phoneNumberId)
    .reduce((sum, l) => sum + (l.unreadCount ?? 0), 0);

  return (
    <>
      <Pressable
        onPress={multi ? () => setOpen(true) : undefined}
        disabled={!multi}
        accessibilityRole={multi ? "button" : "text"}
        accessibilityLabel={`Active WhatsApp number ${selectedLine.label || selectedLine.displayPhone}`}
        style={({ pressed }) => [s.pill, multi && pressed && { opacity: 0.85 }]}
      >
        <View style={[s.dot, { backgroundColor: statusColor(selectedLine.status, selectedLine.isActive) }]} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text style={s.label} numberOfLines={1}>
              {selectedLine.label || selectedLine.displayPhone}
            </Text>
            {selectedLine.department ? (
              <Text style={s.deptTag} numberOfLines={1}>
                {selectedLine.department}
              </Text>
            ) : null}
          </View>
          <Text style={s.phone} numberOfLines={1}>
            {selectedLine.displayPhone}
          </Text>
        </View>
        {otherUnread > 0 ? (
          <View style={{ marginRight: 4 }}>
            <Badge count={otherUnread} />
          </View>
        ) : null}
        {multi ? <Ionicons name="chevron-down" size={18} color={colors.primaryDark} /> : null}
      </Pressable>

      <Sheet visible={open} title="Switch WhatsApp Number" onClose={() => setOpen(false)}>
        <Text style={[styles.subtitle, { marginBottom: 12 }]}>
          Select an authorized business number to switch your inbox, groups, communities, and broadcasts.
        </Text>
        {lines.map((line) => {
          const active = line.phoneNumberId === selectedLine.phoneNumberId;
          return (
            <Pressable
              key={line.id}
              onPress={() => {
                selectLine(line.phoneNumberId);
                onSwitched?.(line.phoneNumberId);
                setOpen(false);
              }}
              style={({ pressed }) => [
                s.option,
                active && s.optionActive,
                pressed && { opacity: 0.85 },
              ]}
            >
              <View style={[s.dot, { backgroundColor: statusColor(line.status, line.isActive) }]} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Text style={[s.optionTitle, active && { color: colors.primaryDark }]} numberOfLines={1}>
                    {line.label || line.displayPhone}
                  </Text>
                  {line.department ? <Text style={s.deptTag}>{line.department}</Text> : null}
                </View>
                <Text style={s.optionSub} numberOfLines={1}>
                  {line.displayPhone} · {statusLabel(line.status, line.isActive)}
                </Text>
              </View>
              {(line.unreadCount ?? 0) > 0 ? <Badge count={line.unreadCount ?? 0} /> : null}
              {active ? <Ionicons name="checkmark-circle" size={20} color={colors.primary} /> : null}
            </Pressable>
          );
        })}
      </Sheet>
    </>
  );
}

/** Clear no-access screen for employees with zero assigned WhatsApp numbers. */
export function NoLineAccessState() {
  return (
    <View style={s.noAccess}>
      <Ionicons name="lock-closed-outline" size={44} color={colors.muted} />
      <Text style={s.noAccessTitle}>No WhatsApp number assigned</Text>
      <Text style={s.noAccessBody}>
        Your account does not currently have access to any organization WhatsApp business number. Contact your
        Owner or Administrator to request access.
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "#EDF6F7",
    borderWidth: 1,
    borderColor: "#CBE4E7",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginHorizontal: 16,
    marginTop: 10,
    marginBottom: 4,
  },
  dot: { width: 8, height: 8, borderRadius: 4, flexShrink: 0 },
  label: { fontSize: 14, fontWeight: "700", color: colors.primaryDark },
  phone: { fontSize: 12, color: colors.muted, marginTop: 1 },
  deptTag: {
    fontSize: 11,
    fontWeight: "600",
    color: colors.primary,
    backgroundColor: "#DFF2F4",
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
    overflow: "hidden",
  },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: 8,
    backgroundColor: colors.card,
  },
  optionActive: {
    borderColor: colors.primary,
    backgroundColor: "#EFF9FA",
  },
  optionTitle: { fontSize: 15, fontWeight: "700", color: colors.text },
  optionSub: { fontSize: 12, color: colors.muted, marginTop: 2 },
  noAccess: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 32,
  },
  noAccessTitle: { fontSize: 17, fontWeight: "700", color: colors.primaryDark, marginTop: 12, textAlign: "center" },
  noAccessBody: {
    fontSize: 14,
    color: colors.muted,
    marginTop: 6,
    textAlign: "center",
    maxWidth: 360,
    lineHeight: 20,
  },
});
