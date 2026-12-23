import type { ReactNode } from "react";
import { useWindowDimensions, View, type StyleProp, type ViewStyle } from "react-native";

/** Match WhatsApp Desktop: side rail + split panes from this width up. */
export const DESKTOP_MIN_WIDTH = 900;

/** Narrow forms (account, login-style panels). */
export const FORM_COLUMN_MAX = 420;

/** Contact / team style lists — readable, not full bleed. */
export const LIST_COLUMN_MAX = 560;

export function useIsDesktop() {
  const { width } = useWindowDimensions();
  return width >= DESKTOP_MIN_WIDTH;
}

/** Centers a capped-width column inside the main content area. */
export function ContentColumn({
  children,
  maxWidth = LIST_COLUMN_MAX,
  fill = true,
  style,
}: {
  children: ReactNode;
  maxWidth?: number;
  /** When false, height follows content (forms). When true, fills parent (lists). */
  fill?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[{ width: "100%", alignItems: "center" }, fill ? { flex: 1 } : null]}>
      <View style={[{ width: "100%", maxWidth }, fill ? { flex: 1 } : null, style]}>{children}</View>
    </View>
  );
}
