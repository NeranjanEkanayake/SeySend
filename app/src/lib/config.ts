import { Platform } from "react-native";
import Constants from "expo-constants";

function lanHostFromExpo(): string | null {
  // e.g. "192.168.8.189:8081" from Expo Go / Metro
  const extras = Constants as { debuggerHost?: string; expoGoConfig?: { debuggerHost?: string } };
  const hostUri =
    Constants.expoConfig?.hostUri ?? extras.expoGoConfig?.debuggerHost ?? extras.debuggerHost;
  if (!hostUri || typeof hostUri !== "string") return null;
  const host = hostUri.split(":")[0]?.trim();
  if (!host || host === "localhost" || host === "127.0.0.1") return null;
  return host;
}

function isLoopback(url: string): boolean {
  try {
    const u = new URL(url);
    return u.hostname === "localhost" || u.hostname === "127.0.0.1";
  } catch {
    return /localhost|127\.0\.0\.1/.test(url);
  }
}

function resolveApiUrl(): string {
  const fromEnv = process.env.EXPO_PUBLIC_API_URL?.replace(/\/+$/, "");

  // On a physical phone, localhost is the phone itself — rewrite to the Metro machine's LAN IP.
  if (Platform.OS !== "web") {
    if (fromEnv && !isLoopback(fromEnv)) return fromEnv;
    const lan = lanHostFromExpo();
    if (lan) return `http://${lan}:4000`;
    if (fromEnv) return fromEnv;
    return "http://localhost:4000";
  }

  if (fromEnv) return fromEnv;
  // Web build served by Caddy on the same domain as the API.
  if (typeof window !== "undefined") return window.location.origin;
  return "http://localhost:4000";
}

export const API_URL = resolveApiUrl();
