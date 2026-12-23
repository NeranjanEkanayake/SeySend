import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, Linking, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { api, setSession } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { API_URL } from "@/lib/config";
import { ContentColumn, FORM_COLUMN_MAX, useIsDesktop } from "@/lib/layout";
import {
  compareVersions,
  currentAndroidVersionCode,
  currentAppVersion,
  currentDesktopShellVersion,
  fetchReleases,
  isElectronShell,
  openReleaseUrl,
  reloadDesktopWebUi,
  type AppReleases,
} from "@/lib/releases";
import { Button, colors, confirm, ErrorText, Field, KeyboardAvoid, Screen, styles } from "@/components/ui";

const DESKTOP_ACCOUNT_MAX = 720;

type UpdatePhase =
  | "idle"
  | "checking"
  | "uptodate"
  | "available"
  | "downloading"
  | "ready"
  | "error";

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export default function AccountScreen() {
  const isDesktop = useIsDesktop();
  const { user, signOut } = useAuth();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const [releases, setReleases] = useState<AppReleases | null>(null);
  const [shellVersion, setShellVersion] = useState<string | null>(null);
  const [updatePhase, setUpdatePhase] = useState<UpdatePhase>("idle");
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const progressTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    currentDesktopShellVersion().then(setShellVersion);
  }, []);

  useEffect(() => {
    return () => {
      if (progressTimer.current) clearInterval(progressTimer.current);
    };
  }, []);

  const clearProgressTimer = () => {
    if (progressTimer.current) {
      clearInterval(progressTimer.current);
      progressTimer.current = null;
    }
  };

  const runProgress = (from: number, to: number, ms: number) => {
    clearProgressTimer();
    setProgress(from);
    const steps = Math.max(8, Math.floor(ms / 40));
    let i = 0;
    progressTimer.current = setInterval(() => {
      i += 1;
      const nextVal = from + ((to - from) * i) / steps;
      setProgress(Math.min(to, nextVal));
      if (i >= steps) clearProgressTimer();
    }, ms / steps);
  };

  const changePassword = async () => {
    setSaving(true);
    setError(null);
    setDone(false);
    try {
      const tokens = await api<{ accessToken: string; refreshToken: string }>("/auth/change-password", {
        body: { currentPassword: current, newPassword: next },
      });
      await setSession(tokens);
      setCurrent("");
      setNext("");
      setDone(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  /** Installed client — not a browser tab (even in landscape “desktop” layout). */
  const client: "android" | "electron" | "browser" =
    Platform.OS === "android" ? "android" : isElectronShell() ? "electron" : "browser";

  const checkUpdates = useCallback(async () => {
    setUpdatePhase("checking");
    setUpdateMsg("Checking for updates…");
    runProgress(8, 88, 900);
    try {
      const latest = await fetchReleases();
      setReleases(latest);
      await sleep(350);
      clearProgressTimer();
      setProgress(100);

      if (!latest) {
        setUpdatePhase("error");
        setUpdateMsg("Could not reach the update server. Try again in a moment.");
        return;
      }

      if (Platform.OS === "android") {
        if (!latest.android) {
          setUpdatePhase("error");
          setUpdateMsg("No Android release has been published yet.");
          return;
        }
        const mine = currentAndroidVersionCode();
        if (latest.android.versionCode > mine) {
          setUpdatePhase("available");
          setUpdateMsg(
            `Update available: Android ${latest.android.version} (you have ${currentAppVersion()}). Tap Install update to download.`,
          );
        } else {
          setUpdatePhase("uptodate");
          setUpdateMsg(`Current version is up to date (${currentAppVersion()}).`);
        }
        return;
      }

      if (isElectronShell()) {
        if (!latest.desktop) {
          setUpdatePhase("error");
          setUpdateMsg("No Windows release has been published yet.");
          return;
        }
        const mine = shellVersion ?? (await currentDesktopShellVersion()) ?? "0.0.0";
        setShellVersion(mine);
        if (compareVersions(latest.desktop.version, mine) > 0) {
          setUpdatePhase("available");
          setUpdateMsg(
            `Update available: Desktop shell ${latest.desktop.version} (you have ${mine}). Tap Install update for a new Setup EXE. For website/chat UI changes after a deploy, use Refresh app UI.`,
          );
        } else {
          setUpdatePhase("uptodate");
          setUpdateMsg(`Current version is up to date (desktop ${mine}).`);
        }
        return;
      }

      setUpdatePhase("uptodate");
      setUpdateMsg("Current version is up to date.");
    } catch {
      clearProgressTimer();
      setProgress(0);
      setUpdatePhase("error");
      setUpdateMsg("Update check failed. Check your connection and try again.");
    }
  }, [shellVersion]);

  // Run once on mount — do not depend on checkUpdates (shellVersion updates would re-fire).
  useEffect(() => {
    void checkUpdates();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional one-shot
  }, []);

  const desktopUpdateAvailable =
    client === "electron" &&
    !!releases?.desktop &&
    !!shellVersion &&
    compareVersions(releases.desktop.version, shellVersion) > 0;

  const androidUpdateAvailable =
    client === "android" &&
    !!releases?.android &&
    releases.android.versionCode > currentAndroidVersionCode();

  const startInstallDownload = async (kind: "desktop" | "android") => {
    const target =
      kind === "desktop" ? releases?.desktop?.setupUrl : releases?.android?.apkUrl;
    const label =
      kind === "desktop"
        ? `Desktop ${releases?.desktop?.version ?? ""}`
        : `Android ${releases?.android?.version ?? ""}`;
    if (!target) return;

    setUpdatePhase("downloading");
    setUpdateMsg(`Opening download for ${label.trim()}…`);
    runProgress(5, 92, 900);
    try {
      await sleep(500);
      await openReleaseUrl(target);
      clearProgressTimer();
      setProgress(100);
      setUpdatePhase("ready");
      setUpdateMsg(
        kind === "desktop"
          ? "Update successful. Run the Setup file, then reopen SeySend."
          : "Update successful. Install the APK when the download finishes, then reopen the app.",
      );
    } catch {
      clearProgressTimer();
      setProgress(0);
      setUpdatePhase("error");
      setUpdateMsg("Could not start the download. Try again or ask an admin for the installer link.");
    }
  };

  const updatesBlurb =
    client === "android"
      ? "This Android app only needs a new APK when the native shell changes. Chats and screens still update from the server after deploy."
      : client === "electron"
        ? "This Windows app loads the live website. Use Refresh app UI after a deploy if the screen looks old. Install a new Setup only when the desktop shell version itself is newer."
        : "You are using the web app. Features update automatically after deploy. Check below if a newer Windows or Android installer was published for your team.";

  const statusTone =
    updatePhase === "uptodate" || updatePhase === "ready"
      ? colors.primary
      : updatePhase === "available"
        ? colors.warning
        : updatePhase === "error"
          ? colors.danger
          : colors.muted;

  const statusIcon: keyof typeof Ionicons.glyphMap =
    updatePhase === "checking" || updatePhase === "downloading"
      ? "sync-outline"
      : updatePhase === "uptodate"
        ? "checkmark-circle"
        : updatePhase === "available"
          ? "cloud-download-outline"
          : updatePhase === "ready"
            ? "download-outline"
            : updatePhase === "error"
              ? "alert-circle"
              : "information-circle-outline";

  const showProgressBar = updatePhase === "checking" || updatePhase === "downloading";

  const profileCard = (
    <View style={[card, isDesktop && cardHalf]}>
      <Text style={styles.title}>{user?.name}</Text>
      <Text style={styles.subtitle}>{user?.email}</Text>
      <Text style={styles.subtitle}>Role: {user?.role}</Text>
      <Text style={[styles.subtitle, { fontSize: 12, marginTop: 8 }]}>Server: {API_URL}</Text>
      {shellVersion ? (
        <Text style={[styles.subtitle, { fontSize: 12 }]}>Desktop shell: {shellVersion}</Text>
      ) : null}
      {Platform.OS === "android" ? (
        <Text style={[styles.subtitle, { fontSize: 12 }]}>
          App: {currentAppVersion()} ({currentAndroidVersionCode()})
        </Text>
      ) : null}
      {!isDesktop && user?.templateManagement && user.role !== "STAFF" && (
        <Button title="Templates" icon="documents-outline" variant="secondary" style={{ marginTop: 16 }}
          onPress={() => router.push("/templates")} />
      )}
      <Button
        title="Sign out"
        variant="danger"
        icon="log-out-outline"
        style={{ marginTop: 16 }}
        onPress={async () => {
          if (await confirm("Sign out", "Sign out of SeySend on this device?", "Sign out")) {
            await signOut();
          }
        }}
      />
    </View>
  );

  const passwordCard = (
    <View style={[card, isDesktop && cardHalf]}>
      <Text style={[styles.title, { marginBottom: 12 }]}>Change password</Text>
      <Field label="Current password" value={current} onChangeText={setCurrent} secureTextEntry />
      <Field
        label="New password"
        value={next}
        onChangeText={setNext}
        secureTextEntry
        placeholder="Min 10 characters, letters and numbers"
      />
      <ErrorText>{error}</ErrorText>
      {done && (
        <Text style={{ color: colors.primary, marginBottom: 8 }}>
          Password changed. Other devices were signed out.
        </Text>
      )}
      <Button title="Update password" onPress={changePassword} loading={saving} disabled={!current || !next} />
    </View>
  );

  const updatesCard = (
    <View style={[card, isDesktop && { flex: 1, marginBottom: 0 }]}>
      <Text style={[styles.title, { marginBottom: 8 }]}>App updates</Text>
      <Text style={[styles.subtitle, { marginBottom: 12 }]}>{updatesBlurb}</Text>

      <View
        style={{
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: "#F8FAF9",
          borderRadius: 10,
          padding: 12,
          marginBottom: 12,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
          {updatePhase === "checking" || updatePhase === "downloading" ? (
            <ActivityIndicator color={colors.primary} style={{ marginTop: 2 }} />
          ) : (
            <Ionicons name={statusIcon} size={22} color={statusTone} style={{ marginTop: 1 }} />
          )}
          <Text style={{ flex: 1, fontSize: 14, color: statusTone, fontWeight: "600", lineHeight: 20 }}>
            {updateMsg ?? "Tap Check for updates to see if a newer installer is available."}
          </Text>
        </View>
        {showProgressBar ? (
          <View
            style={{
              height: 6,
              borderRadius: 3,
              backgroundColor: colors.border,
              overflow: "hidden",
              marginTop: 12,
            }}
          >
            <View
              style={{
                height: 6,
                width: `${Math.max(4, Math.min(100, progress))}%`,
                backgroundColor: colors.primary,
                borderRadius: 3,
              }}
            />
          </View>
        ) : null}
        {updatePhase === "ready" ? (
          <Text style={[styles.subtitle, { marginTop: 8, color: colors.primary }]}>
            Update successful. Finish the installer, then reopen the app.
          </Text>
        ) : null}
      </View>

      <Button
        title={
          updatePhase === "checking"
            ? "Checking…"
            : updatePhase === "downloading"
              ? "Opening download…"
              : "Check for updates"
        }
        variant="secondary"
        onPress={checkUpdates}
        loading={updatePhase === "checking" || updatePhase === "downloading"}
        disabled={updatePhase === "checking" || updatePhase === "downloading"}
      />

      {client === "electron" ? (
        <Button
          title="Refresh app UI"
          variant="secondary"
          onPress={async () => {
            setUpdatePhase("checking");
            setUpdateMsg("Refreshing from the live site…");
            const ok = await reloadDesktopWebUi();
            setUpdatePhase(ok ? "uptodate" : "error");
            setUpdateMsg(
              ok
                ? "Update successful."
                : "Could not refresh. Fully quit the app and open it again.",
            );
          }}
          style={{ marginTop: 8 }}
          disabled={updatePhase === "checking" || updatePhase === "downloading"}
        />
      ) : null}

      {client === "android" && androidUpdateAvailable && releases?.android ? (
        <Button
          title={`Install update ${releases.android.version}`}
          onPress={() => void startInstallDownload("android")}
          style={{ marginTop: 8 }}
          disabled={updatePhase === "downloading"}
        />
      ) : null}

      {client === "electron" && desktopUpdateAvailable && releases?.desktop ? (
        <Button
          title={`Install shell update ${releases.desktop.version}`}
          onPress={() => void startInstallDownload("desktop")}
          style={{ marginTop: 8 }}
          disabled={updatePhase === "downloading"}
        />
      ) : null}
    </View>
  );

  const aboutCard = (
    <View style={[card, isDesktop && { flex: 1, marginBottom: 0 }]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 8 }}>
        <Image
          source={require("../../../assets/brand/seysend-app-light-512.png")}
          style={{ width: 36, height: 36 }}
          resizeMode="contain"
          accessibilityLabel="SeySend logo"
        />
        <View>
          <Text style={styles.title}>About SeySend</Text>
          <Text style={styles.subtitle}>Seyquanta Labs (Pvt) Ltd</Text>
        </View>
      </View>
      <Text style={[styles.subtitle, { marginBottom: 10 }]}>
        Commercial business messaging platform. Contact: hello@seyquantalabs.com
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 14 }}>
        <Pressable onPress={() => void Linking.openURL("https://seyquantalabs.com")}>
          <Text style={{ color: colors.primary, fontSize: 13, fontWeight: "600" }}>Website</Text>
        </Pressable>
        <Pressable onPress={() => void Linking.openURL("https://seyquantalabs.com/seysend/privacy")}>
          <Text style={{ color: colors.primary, fontSize: 13, fontWeight: "600" }}>Privacy Policy</Text>
        </Pressable>
        <Pressable onPress={() => void Linking.openURL("https://seyquantalabs.com/seysend/terms")}>
          <Text style={{ color: colors.primary, fontSize: 13, fontWeight: "600" }}>Terms of Service</Text>
        </Pressable>
        <Pressable onPress={() => void Linking.openURL("https://seyquantalabs.com/seysend/data-deletion")}>
          <Text style={{ color: colors.primary, fontSize: 13, fontWeight: "600" }}>Data Deletion</Text>
        </Pressable>
      </View>
    </View>
  );

  return (
    <Screen>
      <KeyboardAvoid>
        <ScrollView
          contentContainerStyle={{
            flexGrow: 1,
            padding: 16,
            alignItems: "center",
            justifyContent: isDesktop ? "center" : "flex-start",
          }}
          keyboardShouldPersistTaps="handled"
        >
          <ContentColumn maxWidth={isDesktop ? DESKTOP_ACCOUNT_MAX : FORM_COLUMN_MAX} fill={false}>
            {isDesktop ? (
              <>
                <View style={row}>
                  {profileCard}
                  {passwordCard}
                </View>
                <View style={row}>{updatesCard}</View>
                <View style={row}>{aboutCard}</View>
              </>
            ) : (
              <>
                {profileCard}
                {passwordCard}
                {updatesCard}
                {aboutCard}
              </>
            )}
          </ContentColumn>
        </ScrollView>
      </KeyboardAvoid>
    </Screen>
  );
}

const card = {
  backgroundColor: colors.card,
  borderRadius: 12,
  padding: 16,
  marginBottom: 16,
};

const cardHalf = {
  flex: 1,
  minWidth: 280,
  marginBottom: 0,
};

const row = {
  flexDirection: "row" as const,
  flexWrap: "wrap" as const,
  gap: 16,
  width: "100%" as const,
  marginBottom: 16,
  alignItems: "stretch" as const,
};
