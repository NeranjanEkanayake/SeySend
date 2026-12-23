import { View } from "react-native";
import { Redirect, Tabs } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "@/lib/auth";
import { useIsDesktop } from "@/lib/layout";
import { useUnreadBadges } from "@/lib/unreadBadges";
import { DesktopRail } from "@/components/DesktopRail";
import { NavIcon } from "@/components/NavBadge";
import { colors, Loading } from "@/components/ui";

export default function MainLayout() {
  const { user, loading, isManager } = useAuth();
  const isDesktop = useIsDesktop();
  const insets = useSafeAreaInsets();
  const { inboxUnread, groupsUnread } = useUnreadBadges();

  if (loading) return <Loading />;
  if (!user) return <Redirect href="/login" />;

  const tabBarPad = Math.max(insets.bottom, 10);
  const tabBarHeight = 60 + tabBarPad;

  return (
    <View style={{ flex: 1, flexDirection: isDesktop ? "row" : "column", backgroundColor: colors.bg }}>
      {isDesktop && <DesktopRail />}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Tabs
          tabBar={isDesktop ? () => null : undefined}
          screenOptions={{
            headerStyle: { backgroundColor: colors.primaryDark },
            headerTintColor: "#fff",
            tabBarActiveTintColor: colors.primary,
            tabBarInactiveTintColor: colors.muted,
            headerShown: !isDesktop,
            sceneStyle: { flex: 1, backgroundColor: colors.bg },
            tabBarShowLabel: true,
            // Keep all main tabs mounted so switching does not remount + flash loaders.
            lazy: false,
            freezeOnBlur: true,
            tabBarStyle: isDesktop
              ? undefined
              : {
                  height: tabBarHeight,
                  paddingBottom: tabBarPad,
                  paddingTop: 4,
                  borderTopColor: colors.border,
                  backgroundColor: colors.card,
                },
            tabBarLabelStyle: {
              fontSize: 11,
              fontWeight: "600",
              marginBottom: 2,
            },
            tabBarIconStyle: { marginTop: 2 },
            tabBarItemStyle: { paddingTop: 0 },
          }}
        >
          <Tabs.Screen
            name="index"
            options={{
              title: "Inbox",
              tabBarLabel: "Inbox",
              tabBarIcon: ({ color }) => (
                <NavIcon name="chatbubbles-outline" color={color} badge={inboxUnread} rimColor={colors.card} />
              ),
            }}
          />
          <Tabs.Screen
            name="contacts"
            options={{
              title: "Contacts",
              tabBarLabel: "Contacts",
              tabBarIcon: ({ color }) => <NavIcon name="person-outline" color={color} />,
            }}
          />
          <Tabs.Screen
            name="groups"
            options={{
              title: "Groups",
              tabBarLabel: "Groups",
              tabBarIcon: ({ color }) => (
                <NavIcon name="people-outline" color={color} badge={groupsUnread} rimColor={colors.card} />
              ),
            }}
          />
          <Tabs.Screen name="templates" options={{ title: "Templates", href: null, lazy: true }} />
          <Tabs.Screen
            name="team"
            options={{
              title: "Team",
              tabBarLabel: "Team",
              href: isManager ? undefined : null,
              tabBarIcon: ({ color }) => <NavIcon name="shield-checkmark-outline" color={color} />,
            }}
          />
          <Tabs.Screen
            name="account"
            options={{
              title: "Account",
              tabBarLabel: "Account",
              tabBarIcon: ({ color }) => <NavIcon name="person-circle-outline" color={color} />,
            }}
          />
        </Tabs>
      </View>
    </View>
  );
}
