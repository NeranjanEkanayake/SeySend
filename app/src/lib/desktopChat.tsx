import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { router } from "expo-router";
import { useIsDesktop } from "./layout";

export type OverseeStaff = { id: string; name: string };

type DesktopChatValue = {
  conversationId: string | null;
  groupId?: string;
  overseeStaff: OverseeStaff | null;
  setConversation: (id: string | null, groupId?: string) => void;
  setOverseeStaff: (staff: OverseeStaff | null) => void;
  openChat: (id: string, groupId?: string) => void;
  openStaffInbox: (staff: OverseeStaff) => void;
};

const DesktopChatContext = createContext<DesktopChatValue | null>(null);

export function DesktopChatProvider({ children }: { children: ReactNode }) {
  const isDesktop = useIsDesktop();
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [groupId, setGroupId] = useState<string | undefined>();
  const [overseeStaff, setOverseeStaffState] = useState<OverseeStaff | null>(null);

  const setConversation = useCallback((id: string | null, nextGroupId?: string) => {
    setConversationId(id);
    setGroupId(nextGroupId);
  }, []);

  const setOverseeStaff = useCallback((staff: OverseeStaff | null) => {
    setOverseeStaffState(staff);
    setConversationId(null);
    setGroupId(undefined);
  }, []);

  const openChat = useCallback(
    (id: string, nextGroupId?: string) => {
      if (isDesktop) {
        setConversationId(id);
        setGroupId(nextGroupId);
        // Group threads stay on Groups (master-detail); inbox threads on Inbox.
        router.replace(nextGroupId ? "/groups" : "/");
      } else {
        router.push({
          pathname: "/chat/[id]",
          params: { id, ...(nextGroupId ? { groupId: nextGroupId } : {}) },
        });
      }
    },
    [isDesktop],
  );

  const openStaffInbox = useCallback((staff: OverseeStaff) => {
    // Caller should already be Owner; still reset chat selection when entering oversee.
    setOverseeStaffState(staff);
    setConversationId(null);
    setGroupId(undefined);
    router.replace("/");
  }, []);

  const value = useMemo(
    () => ({
      conversationId,
      groupId,
      overseeStaff,
      setConversation,
      setOverseeStaff,
      openChat,
      openStaffInbox,
    }),
    [conversationId, groupId, overseeStaff, setConversation, setOverseeStaff, openChat, openStaffInbox],
  );

  return <DesktopChatContext.Provider value={value}>{children}</DesktopChatContext.Provider>;
}

export function useDesktopChat() {
  const ctx = useContext(DesktopChatContext);
  if (!ctx) throw new Error("useDesktopChat requires DesktopChatProvider");
  return ctx;
}
