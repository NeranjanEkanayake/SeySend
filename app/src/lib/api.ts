import { API_URL } from "./config";
import { secureStorage } from "./secureStorage";
import type { User } from "./types";

const REFRESH_KEY = "cm.refreshToken";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public details?: unknown,
  ) {
    super(message);
  }
}

let accessToken: string | null = null;
let refreshToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
let onSessionExpired: (() => void) | null = null;

export const getAccessToken = () => accessToken;

export function setSessionExpiredHandler(handler: () => void) {
  onSessionExpired = handler;
}

export async function setSession(tokens: { accessToken: string; refreshToken: string } | null) {
  accessToken = tokens?.accessToken ?? null;
  refreshToken = tokens?.refreshToken ?? null;
  if (tokens) await secureStorage.set(REFRESH_KEY, tokens.refreshToken);
  else await secureStorage.remove(REFRESH_KEY);
}

/** Rotates the refresh token. Concurrent callers share one in-flight request. */
export function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      refreshToken ??= await secureStorage.get(REFRESH_KEY);
      if (!refreshToken) return false;
      const res = await fetch(`${API_URL}/api/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken }),
      });
      if (!res.ok) {
        await setSession(null);
        return false;
      }
      const data = await res.json();
      await setSession(data);
      return true;
    } catch {
      return false;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** Restores a session on app start. Returns the user if a valid refresh token was stored. */
export async function restoreSession(): Promise<User | null> {
  if (!(await refreshSession())) return null;
  const { user } = await api<{ user: User }>("/auth/me");
  return user;
}

type Options = { method?: string; body?: unknown; form?: FormData };

const NO_REFRESH_PATHS = new Set(["/auth/login", "/auth/refresh", "/auth/logout"]);

export async function api<T = unknown>(path: string, options: Options = {}): Promise<T> {
  const doFetch = () => {
    const headers: Record<string, string> = {};
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    return fetch(`${API_URL}/api${path}`, {
      method: options.method ?? (options.body !== undefined || options.form ? "POST" : "GET"),
      headers,
      body: options.form ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
    });
  };

  let res = await doFetch();
  if (res.status === 401 && !NO_REFRESH_PATHS.has(path)) {
    if (await refreshSession()) res = await doFetch();
    else onSessionExpired?.();
  }
  if (res.status === 204) return undefined as T;

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const fieldErrors = data?.details?.fieldErrors as Record<string, string[]> | undefined;
    const firstField = fieldErrors && Object.values(fieldErrors).flat()[0];
    throw new ApiError(firstField ?? data?.error ?? `Request failed (${res.status})`, res.status, data?.details);
  }
  return data as T;
}

/** Authenticated binary download (e.g. Excel export). Triggers a browser save on web. */
export async function apiDownload(path: string, fallbackFilename: string): Promise<void> {
  const doFetch = () => {
    const headers: Record<string, string> = {};
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    return fetch(`${API_URL}/api${path}`, { method: "GET", headers });
  };

  let res = await doFetch();
  if (res.status === 401 && !NO_REFRESH_PATHS.has(path)) {
    if (await refreshSession()) res = await doFetch();
    else onSessionExpired?.();
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data?.error ?? `Download failed (${res.status})`, res.status, data?.details);
  }

  const disposition = res.headers.get("Content-Disposition") ?? "";
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  const filename = match?.[1] ?? fallbackFilename;
  const blob = await res.blob();

  if (typeof document !== "undefined") {
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objectUrl;
    a.download = filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objectUrl);
    return;
  }

  throw new ApiError("File download is only available in the desktop/web app", 501);
}

export async function login(email: string, password: string): Promise<User> {
  const data = await api<{ accessToken: string; refreshToken: string; user: User }>("/auth/login", {
    body: { email, password },
  });
  await setSession(data);
  return data.user;
}

export async function logout(): Promise<void> {
  const token = refreshToken ?? (await secureStorage.get(REFRESH_KEY));
  if (token) await api("/auth/logout", { body: { refreshToken: token } }).catch(() => undefined);
  await setSession(null);
}
