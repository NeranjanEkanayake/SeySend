# App installers (EXE + APK)

Caddy serves this folder at `https://<domain>/downloads/…`.

## Publish a new build

1. Copy the new files here on the droplet (or into `deploy/downloads` before deploy):
   - `SeySend-Setup-1.0.x.exe`
   - `SeySend-1.0.x.apk`
2. Edit `version.json` — bump `desktop.version` and/or `android.version` + `android.versionCode`, and point the URLs at the new filenames.
3. Restart / reload Caddy (`docker compose up -d caddy` in the deploy dir) if the volume was empty before.

The Windows shell checks this file on launch (at most once per day). The Account → **App updates** screen also reads it for Windows and Android.
