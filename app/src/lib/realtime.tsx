import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { io, type Socket } from "socket.io-client";
import { API_URL } from "./config";
import { getAccessToken, refreshSession } from "./api";
import { useAuth } from "./auth";

const SocketContext = createContext<Socket | null>(null);

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [socket, setSocket] = useState<Socket | null>(null);

  useEffect(() => {
    if (!user) return;
    const s = io(API_URL, {
      path: "/api/socket.io",
      transports: ["websocket"],
      auth: (cb) => cb({ token: getAccessToken() }),
      reconnectionDelayMax: 10_000,
    });
    s.on("connect_error", async (err) => {
      // Access tokens are short-lived; refresh and let socket.io retry with the new one.
      if (err.message === "unauthorized" && (await refreshSession())) s.connect();
    });
    setSocket(s);
    return () => {
      s.disconnect();
      setSocket(null);
    };
  }, [user?.id]);

  return <SocketContext.Provider value={socket}>{children}</SocketContext.Provider>;
}

/** Subscribes to a server event for the lifetime of the component. */
export function useRealtime<T>(event: string, handler: (payload: T) => void) {
  const socket = useContext(SocketContext);
  const ref = useRef(handler);
  ref.current = handler;

  useEffect(() => {
    if (!socket) return;
    const listener = (payload: T) => ref.current(payload);
    socket.on(event, listener);
    return () => {
      socket.off(event, listener);
    };
  }, [socket, event]);
}
