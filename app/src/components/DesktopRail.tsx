import { Image, Pressable, Text, View } from "react-native";
import { router, usePathname } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useAuth } from "@/lib/auth";
import { useUnreadBadges } from "@/lib/unreadBadges";
import { NavIcon } from "./NavBadge";
import { colors } from "./ui";

type NavItem = {
  href: "/" | "/contacts" | "/groups" | "/templates" | "/team" | "/account";
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  managerOnly?: boolean;
  badgeKey?: "inbox" | "groups";
};

const ITEMS: NavItem[] = [
  { href: "/", label: "Inbox", icon: "chatbubbles", badgeKey: "inbox" },
  { href: "/contacts", label: "Contacts", icon: "person" },
  { href: "/groups", label: "Groups", icon: "people", badgeKey: "groups" },
  { href: "/templates", label: "Templates", icon: "documents", managerOnly: true },
  { href: "/team", label: "Team", icon: "shield-checkmark", managerOnly: true },
  { href: "/account", label: "Account", icon: "person-circle" },
];

function isActive(pathname: string, href: NavItem["href"]) {
  if (href === "/") return pathname === "/" || pathname === "" || pathname === "/index";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function DesktopRail() {
  const pathname = usePathname();
  const { isManager, user } = useAuth();
  const { inboxUnread, groupsUnread } = useUnreadBadges();
  const items = ITEMS.filter((i) => (!i.managerOnly || isManager) && (i.href !== "/templates" || user?.templateManagement));
  const main = items.filter((i) => i.href !== "/account");
  const account = items.find((i) => i.href === "/account");

  const badgeFor = (key?: "inbox" | "groups") => {
    if (key === "inbox") return inboxUnread;
    if (key === "groups") return groupsUnread;
    return 0;
  };

  const renderItem = (item: NavItem) => {
    const focused = isActive(pathname, item.href);
    const badge = badgeFor(item.badgeKey);
    return (
      <Pressable
        key={item.href}
        accessibilityRole="button"
        accessibilityState={focused ? { selected: true } : {}}
        accessibilityLabel={badge ? `${item.label}, ${badge} unread` : item.label}
        onPress={() => router.navigate(item.href)}
        style={({ pressed }) => [
          {
            width: 56,
            height: 56,
            borderRadius: 16,
            alignItems: "center",
            justifyContent: "center",
            marginVertical: 4,
            backgroundColor: focused ? "rgba(255,255,255,0.18)" : "transparent",
            opacity: pressed ? 0.75 : 1,
          },
        ]}
      >
        <NavIcon name={item.icon} color="#fff" size={24} badge={badge} rimColor={colors.primaryDark} />
        <Text style={{ color: "#fff", fontSize: 9, marginTop: 2, fontWeight: focused ? "700" : "500" }} numberOfLines={1}>
          {item.label}
        </Text>
      </Pressable>
    );
  };

  return (
    <View
      style={{
        width: 78,
        backgroundColor: colors.primaryDark,
        paddingTop: 16,
        paddingBottom: 16,
        alignItems: "center",
        justifyContent: "space-between",
      }}
    >
      <View style={{ alignItems: "center" }}>
        <Image
          source={require("../../assets/brand/seysend-app-dark-512.png")}
          style={{ width: 38, height: 38, marginBottom: 12 }}
          resizeMode="contain"
          accessibilityLabel="SeySend"
        />
        {main.map(renderItem)}
      </View>
      {account ? renderItem(account) : null}
    </View>
  );
}
