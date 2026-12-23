import { Linking, Platform } from "react-native";
import Constants from "expo-constants";
import { API_URL } from "@/lib/config";

export type AppReleases = {
  desktop?: { version: string; setupUrl: string; notes?: string };
  android?: { version: string; versionCode: number; apkUrl: string; notes?: string };
};

type DesktopBridge = {
  getVersion: () => Promise<string>;
  openExternal: (url: string) => Promise<void>;
  /** Clear Chromium HTTP cache and reload live site (login kept). */
  reloadWebUi?: () => Promise<void>;
};

export async function reloadDesktopWebUi(): Promise<boolean> {
  if (!isElectronShell() || !window.seysendDesktop?.reloadWebUi) return false;
  try {
    await window.seysendDesktop.reloadWebUi();
    return true;
  } catch {
    return false;
  }
}

declare global {
  interface Window {
    seysendDesktop?: DesktopBridge;
  }
}

function absoluteUrl(pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  const base = API_URL.replace(/\/+$/, "");
  return `${base}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
}

export function isElectronShell(): boolean {
  return Platform.OS === "web" && typeof window !== "undefined" && !!window.seysendDesktop;
}

export async function fetchReleases(): Promise<AppReleases | null> {
  try {
    const base = API_URL.replace(/\/+$/, "");
    const res = await fetch(`${base}/downloads/version.json`, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as AppReleases;
  } catch {
    return null;
  }
}

/** Semver-ish compare: 1.0.1 > 1.0.0. Returns positive if a > b. */
export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(/[.+-]/).map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(/[.+-]/).map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export function currentAndroidVersionCode(): number {
  return Constants.expoConfig?.android?.versionCode ?? 1;
}

export function currentAppVersion(): string {
  return Constants.expoConfig?.version ?? "1.0.0";
}

export async function currentDesktopShellVersion(): Promise<string | null> {
  if (!isElectronShell() || !window.seysendDesktop) return null;
  try {
    return await window.seysendDesktop.getVersion();
  } catch {
    return null;
  }
}

export async function openReleaseUrl(pathOrUrl: string): Promise<void> {
  const url = absoluteUrl(pathOrUrl);
  if (isElectronShell() && window.seysendDesktop) {
    await window.seysendDesktop.openExternal(url);
    return;
  }
  await Linking.openURL(url);
}
