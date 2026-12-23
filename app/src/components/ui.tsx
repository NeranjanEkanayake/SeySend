import { useEffect, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useIsDesktop } from "@/lib/layout";

/**
 * Keeps the composer / inputs above the soft keyboard.
 * Android Expo Go often ignores KeyboardAvoidingView — we pad by keyboard height instead.
 */
export function KeyboardAvoid({
  children,
  style,
  offset = 0,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  offset?: number;
}) {
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  useEffect(() => {
    const showEvt = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvt = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const onShow = Keyboard.addListener(showEvt, (e) => {
      setKeyboardHeight(e.endCoordinates.height);
    });
    const onHide = Keyboard.addListener(hideEvt, () => setKeyboardHeight(0));
    return () => {
      onShow.remove();
      onHide.remove();
    };
  }, []);

  if (Platform.OS === "ios") {
    return (
      <KeyboardAvoidingView
        style={[{ flex: 1 }, style]}
        behavior="padding"
        keyboardVerticalOffset={offset}
      >
        {children}
      </KeyboardAvoidingView>
    );
  }

  // Android: lift content by the keyboard height (minus any parent offset already applied).
  const pad = keyboardHeight > 0 ? Math.max(0, keyboardHeight - offset) : 0;
  return <View style={[{ flex: 1, paddingBottom: pad }, style]}>{children}</View>;
}

export const colors = {
  primary: "#00838C",
  primaryDark: "#0D1B37",
  accent: "#00A7B1",
  bg: "#F3F5F7",
  card: "#FFFFFF",
  border: "#E1E5EA",
  text: "#1B1F24",
  muted: "#667085",
  danger: "#D92D20",
  warning: "#B54708",
  warningBg: "#FFFAEB",
  outBubble: "#E0F4F5",
  inBubble: "#FFFFFF",
};

/**
 * Page shell. On desktop, `sidebar` keeps list screens (Contacts/Groups/Team)
 * in a WhatsApp-style left column instead of stretching full width.
 */
export function Screen({
  children,
  style,
  sidebar = false,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  sidebar?: boolean;
}) {
  const isDesktop = useIsDesktop();
  if (sidebar && isDesktop) {
    return (
      <View style={[styles.screen, { flexDirection: "row" }]}>
        <View style={[styles.desktopSidebar, style]}>{children}</View>
        <View style={{ flex: 1, backgroundColor: colors.bg }} />
      </View>
    );
  }
  return (
    <View style={styles.screen}>
      <View style={[styles.screenInner, style]}>{children}</View>
    </View>
  );
}

/**
 * Floating action button (e.g. New chat on mobile).
 * Sit above the tab bar, bottom-right by default.
 */
export function Fab({
  icon,
  onPress,
  label,
  placement = "bottom-right",
}: {
  icon: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  label?: string;
  placement?: "bottom-right" | "bottom-left" | "top-right";
}) {
  // Fab lives inside the tab scene (above the tab bar), so only a small gap is needed.
  const gapAboveTabBar = 12;

  const pos =
    placement === "top-right"
      ? { top: 16, right: 20, left: undefined, bottom: undefined }
      : placement === "bottom-left"
        ? { left: 20, right: undefined, bottom: gapAboveTabBar, top: undefined }
        : { right: 16, left: undefined, bottom: gapAboveTabBar, top: undefined };

  return (
    <Pressable
      onPress={onPress}
      accessibilityLabel={label}
      style={({ pressed }) => [styles.fab, pos, { opacity: pressed ? 0.85 : 1 }]}
    >
      <Ionicons name={icon} size={26} color="#fff" />
    </Pressable>
  );
}

type ButtonProps = {
  title: string;
  onPress: () => void;
  variant?: "primary" | "secondary" | "danger" | "ghost";
  loading?: boolean;
  disabled?: boolean;
  icon?: keyof typeof Ionicons.glyphMap;
  style?: StyleProp<ViewStyle>;
};

export function Button({ title, onPress, variant = "primary", loading, disabled, icon, style }: ButtonProps) {
  const isDisabled = disabled || loading;
  const fg = variant === "primary" || variant === "danger" ? "#fff" : variant === "ghost" ? colors.primary : colors.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={isDisabled}
      style={({ pressed }) => [
        styles.button,
        styles[`button_${variant}`],
        (pressed || isDisabled) && { opacity: isDisabled ? 0.5 : 0.8 },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <View style={styles.row}>
          {icon && <Ionicons name={icon} size={18} color={fg} style={{ marginRight: 6 }} />}
          <Text style={[styles.buttonText, { color: fg }]}>{title}</Text>
        </View>
      )}
    </Pressable>
  );
}

export function IconButton({
  icon,
  onPress,
  color = colors.primary,
  size = 24,
  disabled,
  label,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  color?: string;
  size?: number;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityLabel={label}
      hitSlop={8}
      style={({ pressed }) => [styles.iconButton, (pressed || disabled) && { opacity: 0.5 }]}
    >
      <Ionicons name={icon} size={size} color={color} />
    </Pressable>
  );
}

export function Field({
  label,
  secureTextEntry,
  style,
  containerStyle,
  ...props
}: TextInputProps & { label?: string; containerStyle?: StyleProp<ViewStyle> }) {
  const [visible, setVisible] = useState(false);
  const isPassword = !!secureTextEntry;

  return (
    <View style={[{ marginBottom: 12 }, containerStyle]}>
      {label && <Text style={styles.label}>{label}</Text>}
      <View style={styles.inputWrap}>
        <TextInput
          placeholderTextColor={colors.muted}
          {...props}
          secureTextEntry={isPassword && !visible}
          style={[styles.input, isPassword && styles.inputWithToggle, style]}
        />
        {isPassword && (
          <Pressable
            onPress={() => setVisible((v) => !v)}
            accessibilityLabel={visible ? "Hide password" : "Show password"}
            hitSlop={8}
            style={styles.inputToggle}
          >
            <Ionicons name={visible ? "eye-off-outline" : "eye-outline"} size={22} color={colors.muted} />
          </Pressable>
        )}
      </View>
    </View>
  );
}

export function ErrorText({ children }: { children?: string | null }) {
  if (!children) return null;
  return <Text style={styles.error}>{children}</Text>;
}

export function Banner({ children, tone = "warning" }: { children: ReactNode; tone?: "warning" | "info" }) {
  return (
    <View style={[styles.banner, tone === "info" && { backgroundColor: "#EFF8FF", borderColor: "#B2DDFF" }]}>
      <Text style={{ color: tone === "info" ? "#175CD3" : colors.warning, fontSize: 13 }}>{children}</Text>
    </View>
  );
}

export function EmptyState({ icon, title, subtitle }: { icon: keyof typeof Ionicons.glyphMap; title: string; subtitle?: string }) {
  return (
    <View style={styles.empty}>
      <Ionicons name={icon} size={48} color={colors.border} />
      <Text style={styles.emptyTitle}>{title}</Text>
      {subtitle && <Text style={styles.emptySubtitle}>{subtitle}</Text>}
    </View>
  );
}

export function Loading() {
  return (
    <View style={styles.empty}>
      <ActivityIndicator color={colors.primary} size="large" />
    </View>
  );
}

export function Badge({ count }: { count: number }) {
  if (!count) return null;
  return (
    <View style={styles.badge}>
      <Text style={styles.badgeText}>{count > 99 ? "99+" : count}</Text>
    </View>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <View style={styles.segmented}>
      {options.map((o) => (
        <Pressable
          key={o.value}
          onPress={() => onChange(o.value)}
          style={[styles.segment, value === o.value && styles.segmentActive]}
        >
          <Text style={[styles.segmentText, value === o.value && styles.segmentTextActive]}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function Sheet({
  visible,
  title,
  onClose,
  children,
}: {
  visible: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <View style={[styles.sheetBackdrop, { paddingBottom: Math.max(insets.bottom, 12) }]}>
          <View style={styles.sheet}>
            <View style={[styles.row, { justifyContent: "space-between", marginBottom: 12 }]}>
              <Text style={styles.sheetTitle}>{title}</Text>
              <IconButton icon="close" onPress={onClose} color={colors.muted} label="Close" />
            </View>
            <ScrollView
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              nestedScrollEnabled
              contentContainerStyle={{ paddingBottom: 16 }}
            >
              {children}
            </ScrollView>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

type DialogRequest = {
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  resolve: (value: boolean) => void;
};

const dialogQueue: DialogRequest[] = [];
let dialogListener: ((current: DialogRequest | null) => void) | null = null;

function showDialog(request: DialogRequest) {
  dialogQueue.push(request);
  if (dialogQueue.length === 1) dialogListener?.(request);
}

function settleDialog(value: boolean) {
  const current = dialogQueue.shift();
  // Resume first. A follow-up notify/confirm may queue the next dialog in this same turn.
  // Update the screen after that, so a success message is not cleared by the dialog that just closed.
  current?.resolve(value);
  queueMicrotask(() => dialogListener?.(dialogQueue[0] ?? null));
}

/** In-app message. Stays on screen until OK — not a browser alert. */
export function notify(title: string, message?: string): Promise<void> {
  return new Promise((resolve) => {
    showDialog({
      title,
      message,
      confirmLabel: "OK",
      resolve: () => resolve(),
    });
  });
}

/** In-app yes/no. Resolves true only when the confirm button is pressed. */
export function confirm(title: string, message: string, confirmLabel = "OK"): Promise<boolean> {
  const danger = /delete|remove|archive/i.test(confirmLabel);
  return new Promise((resolve) => {
    showDialog({
      title,
      message,
      confirmLabel,
      cancelLabel: "Cancel",
      danger,
      resolve,
    });
  });
}

/** Mount once at the app root so notify/confirm work on web and native. */
export function AppDialogHost() {
  const [current, setCurrent] = useState<DialogRequest | null>(null);

  useEffect(() => {
    dialogListener = setCurrent;
    setCurrent(dialogQueue[0] ?? null);
    return () => {
      dialogListener = null;
    };
  }, []);

  return (
    <Modal visible={!!current} transparent animationType="fade" onRequestClose={() => settleDialog(false)}>
      <View style={styles.dialogBackdrop}>
        <View style={styles.dialogCard}>
          <Text style={styles.dialogTitle}>{current?.title}</Text>
          {current?.message ? <Text style={styles.dialogBody}>{current.message}</Text> : null}
          <View style={[styles.row, { justifyContent: "flex-end", gap: 8, marginTop: 16 }]}>
            {current?.cancelLabel ? (
              <Button title={current.cancelLabel} variant="secondary" onPress={() => settleDialog(false)} />
            ) : null}
            <Button
              title={current?.confirmLabel ?? "OK"}
              variant={current?.danger ? "danger" : "primary"}
              onPress={() => settleDialog(true)}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  screenInner: { flex: 1, width: "100%" },
  desktopSidebar: {
    width: 420,
    maxWidth: "100%",
    flexGrow: 0,
    flexShrink: 0,
    alignSelf: "stretch",
    backgroundColor: colors.card,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.border,
  },
  /** White content column that fills Screen — keeps search + list flush together. */
  panel: { flex: 1, backgroundColor: colors.card, width: "100%" },
  panelHeader: { paddingHorizontal: 16, paddingTop: 12 },
  fab: {
    position: "absolute",
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 20,
    elevation: 6,
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
  },
  row: { flexDirection: "row", alignItems: "center" },
  button: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  button_primary: { backgroundColor: colors.primary },
  button_secondary: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  button_danger: { backgroundColor: colors.danger },
  button_ghost: { backgroundColor: "transparent" },
  buttonText: { fontWeight: "600", fontSize: 15 },
  iconButton: { padding: 6 },
  label: { fontSize: 13, color: colors.muted, marginBottom: 6, fontWeight: "500" },
  inputWrap: { position: "relative", justifyContent: "center" },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    color: colors.text,
  },
  inputWithToggle: { paddingRight: 44 },
  inputToggle: { position: "absolute", right: 10, top: 0, bottom: 0, justifyContent: "center" },
  error: { color: colors.danger, marginVertical: 8 },
  banner: {
    backgroundColor: colors.warningBg,
    borderWidth: 1,
    borderColor: "#FEDF89",
    padding: 10,
    borderRadius: 8,
    margin: 8,
  },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
  emptyTitle: { fontSize: 16, fontWeight: "600", color: colors.text, marginTop: 12 },
  emptySubtitle: { fontSize: 14, color: colors.muted, marginTop: 4, textAlign: "center" },
  badge: {
    backgroundColor: colors.accent,
    borderRadius: 10,
    minWidth: 20,
    height: 20,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { color: "#fff", fontSize: 12, fontWeight: "700" },
  segmented: {
    flexDirection: "row",
    backgroundColor: "#E0F2F4",
    borderRadius: 10,
    padding: 3,
    marginHorizontal: 16,
    marginVertical: 8,
  },
  segment: { flex: 1, paddingVertical: 8, borderRadius: 8, alignItems: "center" },
  segmentActive: {
    backgroundColor: colors.primary,
    shadowColor: "#000",
    shadowOpacity: 0.12,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
  segmentText: { color: colors.primaryDark, fontWeight: "600", fontSize: 13 },
  segmentTextActive: { color: "#fff", fontWeight: "700" },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.4)",
    justifyContent: "center",
    alignItems: "center",
    padding: 16,
  },
  sheet: {
    backgroundColor: colors.card,
    borderRadius: 14,
    padding: 16,
    width: "100%",
    maxWidth: 560,
    maxHeight: "88%",
    overflow: "hidden",
  },
  sheetTitle: { fontSize: 18, fontWeight: "700", color: colors.text },
  dialogBackdrop: {
    flex: 1,
    backgroundColor: "rgba(16,24,32,0.45)",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  dialogCard: {
    width: "100%",
    maxWidth: 420,
    backgroundColor: colors.card,
    borderRadius: 14,
    padding: 20,
  },
  dialogTitle: { fontSize: 18, fontWeight: "700", color: colors.text },
  dialogBody: { marginTop: 8, fontSize: 15, lineHeight: 22, color: colors.muted },
  listItem: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "stretch",
    backgroundColor: colors.card,
    paddingHorizontal: 16,
    paddingVertical: 12,
    position: "relative",
  },
  /**
   * Text column beside the avatar. Keep vertical padding out of here so the
   * avatar stays optically centered with the title/subtitle block.
   */
  listContent: {
    flex: 1,
    minWidth: 0,
    justifyContent: "center",
    minHeight: 44,
  },
  /**
   * Soft hairline with equal side insets so the rule looks balanced
   * (not flush on the right while open on the left).
   */
  listHairline: {
    position: "absolute",
    left: 16,
    right: 16,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: "rgba(17, 27, 33, 0.07)",
  },
  /** @deprecated Prefer listHairline; kept empty so old usages don't draw a bar. */
  listSeparator: {
    height: 0,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#D9EEF2",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
    flexShrink: 0,
  },
  avatarText: { color: colors.primaryDark, fontWeight: "700", fontSize: 16 },
  title: { fontSize: 16, fontWeight: "600", color: colors.text, lineHeight: 20 },
  subtitle: { fontSize: 13, color: colors.muted, marginTop: 2, lineHeight: 17 },
});

export function Avatar({ name }: { name: string }) {
  const initials = name
    .replace(/[^\p{L}\p{N} ]/gu, "")
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");
  return (
    <View style={styles.avatar}>
      <Text style={styles.avatarText}>{initials || "#"}</Text>
    </View>
  );
}
