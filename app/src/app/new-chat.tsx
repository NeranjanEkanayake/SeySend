import { useLocalSearchParams } from "expo-router";
import { Screen } from "@/components/ui";
import { NewChatPanel } from "@/components/NewChatPanel";

export default function NewChatScreen() {
  const { mode, returnTo } = useLocalSearchParams<{ mode?: string; returnTo?: string }>();
  const initialMode = mode === "new-contact" ? "new-contact" : "picker";
  const backHref = returnTo === "contacts" ? "/contacts" : returnTo === "groups" ? "/groups" : "/";

  return (
    <Screen>
      <NewChatPanel initialMode={initialMode} returnTo={backHref} />
    </Screen>
  );
}
