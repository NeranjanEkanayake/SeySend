import { useEffect } from "react";
import { Stack, useLocalSearchParams, router } from "expo-router";
import { useIsDesktop } from "@/lib/layout";
import { useDesktopChat } from "@/lib/desktopChat";
import { ChatPane } from "@/components/ChatPane";
import { Screen } from "@/components/ui";

export default function ChatScreen() {
  const { id, groupId } = useLocalSearchParams<{ id: string; groupId?: string }>();
  const isDesktop = useIsDesktop();
  const { setConversation } = useDesktopChat();

  useEffect(() => {
    if (!id) return;
    if (isDesktop) {
      setConversation(id, groupId);
      router.replace(groupId ? "/groups" : "/");
    }
  }, [id, groupId, isDesktop, setConversation]);

  if (isDesktop || !id) return null;

  return (
    <Screen>
      <Stack.Screen options={{ headerShown: false }} />
      <ChatPane conversationId={id} groupId={groupId} showHeader showBack />
    </Screen>
  );
}
