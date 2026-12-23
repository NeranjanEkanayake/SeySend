const { app, BrowserWindow, Menu, dialog, ipcMain, shell, session } = require("electron");
const fs = require("fs");
const path = require("path");

/** Live SeySend web app — UI/API updates deploy to the server without rebuilding this EXE. */
const APP_URL = process.env.SEYSEND_APP_URL || "https://seysend.seyquantalabs.com";

function releasesUrl() {
  try {
    return new URL("/downloads/version.json", APP_URL).toString();
  } catch {
    return "https://seysend.seyquantalabs.com/downloads/version.json";
  }
}

function compareVersions(a, b) {
  const pa = String(a)
    .replace(/^v/i, "")
    .split(/[.+-]/)
    .map((n) => parseInt(n, 10) || 0);
  const pb = String(b)
    .replace(/^v/i, "")
    .split(/[.+-]/)
    .map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

function absoluteUrl(pathOrUrl) {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  try {
    return new URL(pathOrUrl, APP_URL).toString();
  } catch {
    return pathOrUrl;
  }
}

/**
 * Drop Chromium HTTP cache only (keeps login / localStorage).
 * Old EXEs cached index.html and never picked up deploys from main.
 */
async function clearHttpCache() {
  try {
    await session.defaultSession.clearCache();
  } catch {
    // Non-fatal
  }
}

/** Prompt once per day when a newer Setup EXE is published. */
async function checkDesktopShellUpdate() {
  if (!app.isPackaged) return;
  try {
    const res = await fetch(releasesUrl(), { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    const latest = data?.desktop;
    if (!latest?.version || !latest?.setupUrl) return;
    if (compareVersions(latest.version, app.getVersion()) <= 0) return;

    const stampPath = path.join(app.getPath("userData"), ".update-prompt-day");
    const today = new Date().toISOString().slice(0, 10);
    if (fs.existsSync(stampPath) && fs.readFileSync(stampPath, "utf8").trim() === today) return;

    const { response } = await dialog.showMessageBox({
      type: "info",
      buttons: ["Download update", "Later"],
      defaultId: 0,
      cancelId: 1,
      title: "SeySend update",
      message: `Version ${latest.version} is available`,
      detail:
        latest.notes ||
        "A new Windows installer is ready. Chats and screens normally update from the website; this Setup updates the desktop shell (cache refresh, shortcuts, icon).",
    });
    fs.writeFileSync(stampPath, today);
    if (response === 0) await shell.openExternal(absoluteUrl(latest.setupUrl));
  } catch {
    // Offline / missing manifest — ignore.
  }
}

/** One-time desktop shortcut so Setup and Portable both get easy access. */
function ensureDesktopShortcut() {
  if (process.platform !== "win32" || !app.isPackaged) return;

  const flagPath = path.join(app.getPath("userData"), ".desktop-shortcut-v1");
  if (fs.existsSync(flagPath)) return;

  try {
    const shortcutPath = path.join(app.getPath("desktop"), "SeySend.lnk");
    if (!fs.existsSync(shortcutPath)) {
      shell.writeShortcutLink(shortcutPath, "create", {
        target: process.execPath,
        cwd: path.dirname(process.execPath),
        args: "",
        description: "SeySend",
        icon: process.execPath,
        iconIndex: 0,
        appUserModelId: "com.seyquantalabs.seysend",
      });
    }
    fs.writeFileSync(flagPath, "1");
  } catch {
    // Non-fatal — installer NSIS shortcut still covers normal Setup installs.
  }
}

function appUrlWithBust() {
  try {
    const u = new URL(APP_URL);
    u.searchParams.set("_cm", String(Date.now()));
    return u.toString();
  } catch {
    return APP_URL;
  }
}

async function createWindow() {
  await clearHttpCache();

  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    title: "SeySend",
    icon: path.join(__dirname, "assets", "icon.png"),
    backgroundColor: "#F3F5F7",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Cache-bust the document request so Electron does not reuse a stale index.html.
  await win.loadURL(appUrlWithBust());

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
}

ipcMain.handle("app:getVersion", () => app.getVersion());
ipcMain.handle("shell:openExternal", async (_event, url) => {
  if (typeof url === "string" && /^https?:\/\//i.test(url)) {
    await shell.openExternal(url);
  }
});
/** Force-fetch latest web UI after a deploy (does not clear login). */
ipcMain.handle("app:reloadWebUi", async (event) => {
  await clearHttpCache();
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed()) {
    await win.loadURL(appUrlWithBust());
  }
});

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  ensureDesktopShortcut();
  await createWindow();
  void checkDesktopShellUpdate();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
