import { Text, View, type ColorValue } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { colors } from "./ui";

/** Compact unread pill — sits outside the icon, works on dark rail and light tab bar. */
export function NavBadge({
  count,
  rimColor,
}: {
  count: number;
  /** Border color matching the nav background so the badge “pops”. */
  rimColor: string;
}) {
  if (!count) return null;
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        top: -5,
        right: -9,
        minWidth: 17,
        height: 17,
        borderRadius: 9,
        paddingHorizontal: 4,
        backgroundColor: "#25D366",
        borderWidth: 2,
        borderColor: rimColor,
        alignItems: "center",
        justifyContent: "center",
        zIndex: 2,
      }}
    >
      <Text style={{ color: "#fff", fontSize: 9, fontWeight: "800", lineHeight: 11 }}>
        {count > 99 ? "99+" : count}
      </Text>
    </View>
  );
}

/** Tab / rail icon with optional unread badge anchored to the top-right. */
export function NavIcon({
  name,
  color,
  size = 22,
  badge = 0,
  rimColor = colors.card,
}: {
  name: keyof typeof Ionicons.glyphMap;
  color: ColorValue;
  size?: number;
  badge?: number;
  rimColor?: string;
}) {
  return (
    <View style={{ width: size + 6, height: size + 4, alignItems: "center", justifyContent: "center" }}>
      <Ionicons name={name} size={size} color={color} />
      <NavBadge count={badge} rimColor={rimColor} />
    </View>
  );
}
