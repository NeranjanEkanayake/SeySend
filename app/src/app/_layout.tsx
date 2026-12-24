import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AuthProvider } from "@/lib/auth";
import { RealtimeProvider } from "@/lib/realtime";
import { WaLineProvider } from "@/lib/waLineContext";
import { DesktopChatProvider } from "@/lib/desktopChat";
import { UnreadBadgesProvider } from "@/lib/unreadBadges";
import { AppDialogHost, colors } from "@/components/ui";

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <RealtimeProvider>
          <WaLineProvider>
            <UnreadBadgesProvider>
              <DesktopChatProvider>
                <StatusBar style="light" />
                <Stack
                  screenOptions={{
                    headerStyle: { backgroundColor: colors.primaryDark },
                    headerTintColor: "#fff",
                    headerTitleStyle: { fontWeight: "600" },
                    contentStyle: { backgroundColor: colors.bg },
                  }}
                >
                  <Stack.Screen name="(main)" options={{ headerShown: false }} />
                  <Stack.Screen name="login" options={{ headerShown: false }} />
                  <Stack.Screen name="new-chat" options={{ headerShown: false, title: "New chat" }} />
                  <Stack.Screen name="group/[id]" options={{ title: "Group" }} />
                  <Stack.Screen name="chat/[id]" options={{ title: "Chat" }} />
                </Stack>
                <AppDialogHost />
              </DesktopChatProvider>
            </UnreadBadgesProvider>
          </WaLineProvider>
        </RealtimeProvider>
      </AuthProvider>
    </SafeAreaProvider>
  );
}
