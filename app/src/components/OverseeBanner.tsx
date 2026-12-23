import { useEffect } from "react";
import { Pressable, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useAuth } from "@/lib/auth";
import { useDesktopChat } from "@/lib/desktopChat";

/** Shown on Inbox / Contacts / Groups while the Owner is overseeing a staff member. */
export function OverseeBanner({ area }: { area: "inbox" | "contacts" | "groups" }) {
  const { isOwner } = useAuth();
  const { overseeStaff, setOverseeStaff } = useDesktopChat();

  // Oversee is Owner-only — clear stale state if a non-owner somehow has it.
  useEffect(() => {
    if (overseeStaff && !isOwner) setOverseeStaff(null);
  }, [overseeStaff, isOwner, setOverseeStaff]);

  if (!overseeStaff || !isOwner) return null;

  const label =
    area === "inbox" ? "conversations" : area === "contacts" ? "contacts" : "groups";

  return (
    <View
      style={{
        marginHorizontal: 8,
        marginTop: 8,
        marginBottom: 4,
        padding: 12,
        borderRadius: 12,
        backgroundColor: "#B54708",
        borderWidth: 2,
        borderColor: "#F79009",
        gap: 10,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
        <View
          style={{
            width: 36,
            height: 36,
            borderRadius: 18,
            backgroundColor: "rgba(255,255,255,0.2)",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Ionicons name="eye" size={20} color="#fff" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: "#FFF7ED", fontWeight: "800", fontSize: 13, letterSpacing: 0.6 }}>
            OVERSEEING MODE
          </Text>
          <Text style={{ color: "#fff", fontWeight: "700", fontSize: 15, marginTop: 2 }}>
            {overseeStaff.name}'s {label}
          </Text>
          <Text style={{ color: "#FFEDD5", fontSize: 12, marginTop: 2 }}>
            You are viewing their data, not your own account.
          </Text>
        </View>
      </View>
      <Pressable
        onPress={() => setOverseeStaff(null)}
        accessibilityLabel="Exit oversee and return to my account"
        style={({ pressed }) => [
          {
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            minHeight: 48,
            paddingHorizontal: 14,
            borderRadius: 10,
            backgroundColor: "#fff",
            borderWidth: 2,
            borderColor: "#FDBA74",
            opacity: pressed ? 0.9 : 1,
          },
        ]}
      >
        <Ionicons name="exit-outline" size={20} color="#B54708" />
        <Text style={{ color: "#B54708", fontWeight: "800", fontSize: 15 }}>
          Exit oversee — back to my account
        </Text>
      </Pressable>
    </View>
  );
}
