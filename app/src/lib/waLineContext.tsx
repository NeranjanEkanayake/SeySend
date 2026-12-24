import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import { api } from "./api";
import { useAuth } from "./auth";
import { useRealtime } from "./realtime";
import type { Conversation, WaPhoneLine } from "./types";

interface WaLineContextValue {
  lines: WaPhoneLine[];
  selectedLine: WaPhoneLine | null;
  selectedPhoneNumberId: string | null;
  loading: boolean;
  /** True when the signed-in user has finished loading lines and has zero authorized WhatsApp numbers. */
  noAccess: boolean;
  selectLine: (phoneNumberId: string) => void;
  refreshLines: () => Promise<void>;
}

const WaLineContext = createContext<WaLineContextValue | null>(null);

function storageKey(userId: string) {
  return `seysend.selectedLine.${userId}`;
}

async function readSavedLine(userId: string): Promise<string | null> {
  try {
    if (Platform.OS === "web" && typeof window !== "undefined") {
      return window.localStorage.getItem(storageKey(userId));
    }
    return await SecureStore.getItemAsync(storageKey(userId));
  } catch {
    return null;
  }
}

async function writeSavedLine(userId: string, phoneNumberId: string | null): Promise<void> {
  try {
    if (Platform.OS === "web" && typeof window !== "undefined") {
      if (phoneNumberId) window.localStorage.setItem(storageKey(userId), phoneNumberId);
      else window.localStorage.removeItem(storageKey(userId));
      return;
    }
    if (phoneNumberId) await SecureStore.setItemAsync(storageKey(userId), phoneNumberId);
    else await SecureStore.deleteItemAsync(storageKey(userId));
  } catch {
    /* non-fatal */
  }
}

export function WaLineProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [lines, setLines] = useState<WaPhoneLine[]>([]);
  const [selectedPhoneNumberId, setSelectedPhoneNumberId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const reqGen = useRef(0);

  const refreshLines = useCallback(async () => {
    const gen = ++reqGen.current;
    if (!user) {
      setLines([]);
      setSelectedPhoneNumberId(null);
      setLoading(false);
      return;
    }
    try {
      const { lines: next } = await api<{ lines: WaPhoneLine[] }>("/wa-lines/mine");
      if (gen !== reqGen.current) return;
      setLines(next);
      if (next.length === 0) {
        setSelectedPhoneNumberId(null);
        void writeSavedLine(user.id, null);
      } else {
        const saved = await readSavedLine(user.id);
        setSelectedPhoneNumberId((prev) => {
          if (prev && next.some((l) => l.phoneNumberId === prev)) return prev;
          if (saved && next.some((l) => l.phoneNumberId === saved)) return saved;
          const fallback = next[0].phoneNumberId;
          void writeSavedLine(user.id, fallback);
          return fallback;
        });
      }
    } catch {
      /* keep last known */
    } finally {
      if (gen === reqGen.current) setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    setLoading(true);
    void refreshLines();
  }, [refreshLines]);

  // Refresh per-line unread counters on realtime updates
  useRealtime<Conversation>("conversation:update", () => {
    void refreshLines();
  });

  const selectLine = useCallback(
    (phoneNumberId: string) => {
      if (!lines.some((l) => l.phoneNumberId === phoneNumberId)) return;
      setSelectedPhoneNumberId(phoneNumberId);
      if (user) void writeSavedLine(user.id, phoneNumberId);
    },
    [lines, user],
  );

  const selectedLine = useMemo(
    () => lines.find((l) => l.phoneNumberId === selectedPhoneNumberId) ?? null,
    [lines, selectedPhoneNumberId],
  );

  const value = useMemo(
    () => ({
      lines,
      selectedLine,
      selectedPhoneNumberId,
      loading,
      noAccess: !loading && !!user && lines.length === 0,
      selectLine,
      refreshLines,
    }),
    [lines, selectedLine, selectedPhoneNumberId, loading, user, selectLine, refreshLines],
  );

  return <WaLineContext.Provider value={value}>{children}</WaLineContext.Provider>;
}

export function useWaLine(): WaLineContextValue {
  const ctx = useContext(WaLineContext);
  if (!ctx) throw new Error("useWaLine must be used inside WaLineProvider");
  return ctx;
}
