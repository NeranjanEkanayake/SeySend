import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import { api } from "./api";
import { useAuth } from "./auth";
import { useRealtime } from "./realtime";
import { useWaLine } from "./waLineContext";
import { playMessageTone } from "./notifySound";
import type { Conversation, Group } from "./types";

type UnreadBadgesValue = {
  inboxUnread: number;
  groupsUnread: number;
  refresh: () => Promise<void>;
};

const UnreadBadgesContext = createContext<UnreadBadgesValue | null>(null);

export function UnreadBadgesProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const { selectedPhoneNumberId, noAccess } = useWaLine();
  const [inboxUnread, setInboxUnread] = useState(0);
  const [groupsUnread, setGroupsUnread] = useState(0);

  const refresh = useCallback(async () => {
    if (!user || noAccess) {
      setInboxUnread(0);
      setGroupsUnread(0);
      return;
    }
    try {
      const qs = selectedPhoneNumberId ? `&phoneNumberId=${encodeURIComponent(selectedPhoneNumberId)}` : "";
      const gqs = selectedPhoneNumberId ? `?phoneNumberId=${encodeURIComponent(selectedPhoneNumberId)}` : "";
      const [{ conversations }, { groups }] = await Promise.all([
        api<{ conversations: Conversation[] }>(`/conversations?unreadOnly=true${qs}`),
        api<{ groups: Group[] }>(`/groups${gqs}`),
      ]);
      setInboxUnread(conversations.reduce((sum, c) => sum + (c.unreadCount || 0), 0));
      setGroupsUnread(groups.reduce((sum, g) => sum + (g.unreadCount || 0), 0));
    } catch {
      /* keep last known */
    }
  }, [user, selectedPhoneNumberId, noAccess]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  useRealtime<Conversation>("conversation:update", (c) => {
    void refresh();
    if (c.unreadCount > 0 && c.lastMessage?.direction === "INBOUND") {
      playMessageTone();
    }
  });

  const value = useMemo(
    () => ({ inboxUnread, groupsUnread, refresh }),
    [inboxUnread, groupsUnread, refresh],
  );

  return <UnreadBadgesContext.Provider value={value}>{children}</UnreadBadgesContext.Provider>;
}

export function useUnreadBadges() {
  const ctx = useContext(UnreadBadgesContext);
  if (!ctx) throw new Error("useUnreadBadges requires UnreadBadgesProvider");
  return ctx;
}
