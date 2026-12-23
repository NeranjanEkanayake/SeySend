# SeySend

**SeySend** is a standalone commercial WhatsApp business messaging platform developed and operated by **Seyquanta Labs (Pvt) Ltd**.

- **Website:** https://seyquantalabs.com
- **Application domain:** https://seysend.seyquantalabs.com
- **Contact:** hello@seyquantalabs.com
- **Privacy Policy:** https://seyquantalabs.com/seysend/privacy
- **Terms of Service:** https://seyquantalabs.com/seysend/terms
- **Data Deletion:** https://seyquantalabs.com/seysend/data-deletion

> **Proprietary Software:** Copyright © Seyquanta Labs (Pvt) Ltd. All rights reserved. This repository contains proprietary commercial software and is not licensed under an open-source license. Third-party dependencies remain subject to their respective licenses.

---

## Architecture & Technology Stack

- **Backend (`backend/`):** Node.js 22+, TypeScript, Express 5, Prisma ORM (PostgreSQL 17), Redis 7, BullMQ background workers, Socket.IO (with Redis adapter/emitter), Multer, ExcelJS, Nodemailer, Meta WhatsApp Cloud API (`v26.0`), local disk or S3-compatible object storage (DigitalOcean Spaces / Cloudflare R2 / AWS S3).
- **Frontend (`app/`):** Expo (React Native + Expo Router + React Native Web) supporting Web, Android, and iOS from a single codebase.
- **Desktop Shell (`desktop/`):** Electron wrapper for Windows (`NSIS` installer + portable build) loading the live SeySend web application.
- **Deployment (`deploy/`):** Docker Compose (`seysend` production stack and `seysend-uat` synthetic UAT stack), Caddy 2 reverse proxy with automatic TLS, reproducible release packaging, backup, and non-destructive rollback scripts.

### Core Capabilities

- Role-based access control (`OWNER`, `ADMIN`, `STAFF`) with JWT access tokens and rotating refresh sessions.
- Inbound and outbound WhatsApp Cloud API messaging (text, image, audio, video, document, templates) with delivery and read receipts.
- Contact directory, Excel contact import, groups, group folders, and scheduled/on-demand Excel group backups.
- Broadcast messaging with personalized variables (`{{name}}`, date, time, venue, manual parameters) and opt-out protection.
- Built-in template management: English, Tamil (`ta`), and Sinhala (`si_LK`) support, Unicode character limits, Meta submission with mandatory 12-hour TTL, status synchronization, external deletion detection, Redis picker cache invalidation, and durable audit history.
- Real-time inbox and unread badge updates via Socket.IO.

---

## Development Prerequisites (Windows)

- **Node.js** 22+ (with `npm`)
- **Docker Desktop** (Linux containers mode) for local PostgreSQL 17 and Redis 7
- **Git**

---

## Local Setup (Windows PowerShell)

### 1. Start Local PostgreSQL & Redis

The local Compose file uses an isolated project (`seysend-dev`), dedicated volume (`seysend-pgdata-dev`), and dedicated loopback ports (`55433` for PostgreSQL, `6380` for Redis) so it does not conflict with other local projects.

```powershell
docker compose -f docker-compose.dev.yml up -d
```

### 2. Configure Environment Files

Copy the example templates and review values as needed (never commit real `.env` files):

```powershell
Copy-Item backend\.env.example backend\.env
Copy-Item app\.env.example app\.env
```

Key local defaults in `backend/.env`:
- `DATABASE_URL=postgresql://seysend:seysend@localhost:55433/seysend?schema=public`
- `REDIS_URL=redis://localhost:6380`
- `WA_DRY_RUN=true` (safe local mode — no calls to Meta Graph API)
- `STORAGE_DRIVER=local` (`MEDIA_DIR=./data/media`)

### 3. Install Dependencies

```powershell
npm.cmd --prefix backend ci
npm.cmd --prefix app ci
```

### 4. Database Setup & Seed

```powershell
npm.cmd --prefix backend run prisma:generate
npm.cmd --prefix backend run prisma:deploy
npm.cmd --prefix backend run seed
```

### 5. Run in Development

Open three PowerShell terminals:

```powershell
# Terminal 1 — API server (http://localhost:4000)
npm.cmd --prefix backend run dev

# Terminal 2 — Background worker (outbound, broadcasts, webhooks, media, exports)
npm.cmd --prefix backend run dev:worker

# Terminal 3 — Web frontend (http://localhost:8081)
npm.cmd --prefix app run web
```

---

## Build Commands

```powershell
# Backend typecheck and production build
npm.cmd --prefix backend run typecheck
npm.cmd --prefix backend run build

# Frontend typecheck and static web export (app/dist)
$env:CI="1"; $env:EXPO_NO_DOTENV="1"; $env:EXPO_NO_TELEMETRY="1"
npm.cmd --prefix app run typecheck
npm.cmd --prefix app run build:web
```

---

## Test Commands

All automated tests run against isolated, ephemeral Docker containers (`seysend_synthetic`) with mock Meta Graph transports and zero network egress:

```powershell
# Release policy, Compose isolation, and safeguard checks
node backend/lab/release.mjs

# Full Docker-backed API, worker, migration, messaging, and template management suite
node backend/lab/run.mjs test

# Headless desktop (1280x820) and mobile (390x844) UI test suite
node backend/lab/run.mjs ui
```

---

## Branding Asset Locations

Official SeySend vector and raster assets (Navy `#0D1B37`, Teal `#00A7B1`, Dark-theme Teal `#12C4CB`):

- Master asset bundle: `app/assets/brand/` (`seysend-*.svg`, `seysend-app-*-512.png`, `seysend-app-*.ico`)
- Expo / Mobile icons & splash: `app/assets/` (`icon.png`, `splash-icon.png`, `favicon.png`, `android-icon-foreground.png`, `android-icon-background.png`, `android-icon-monochrome.png`)
- Web / PWA public assets: `app/public/` (`favicon.ico`, `favicon.png`, `icon.png`, `manifest.json`)
- Windows desktop icons: `desktop/assets/` (`icon.ico`, `icon.png`, `icon-256.png`)

---

## Future Meta & Production Integration Requirements

Before deploying SeySend to production with live WhatsApp messaging:

1. **Meta App & Business Verification:** Register a dedicated SeySend Meta App under Seyquanta Labs (Pvt) Ltd, configure `WA_GRAPH_VERSION=v26.0`, webhook URL (`https://seysend.seyquantalabs.com/api/webhooks/whatsapp`), and independent System User tokens (`whatsapp_business_messaging`, `whatsapp_business_management`).
2. **Legal URLs:** Publish Privacy Policy, Terms of Service, and Data Deletion Instructions at the `seyquantalabs.com/seysend/*` URLs referenced in the login and account screens.
3. **Storage & Infrastructure:** Provision independent production PostgreSQL, Redis, and DigitalOcean Spaces bucket (`seysend-media`), and configure `deploy/.env` and `deploy/backend.env` on the target server (see `deploy/CI.md`).
4. **Mobile & Desktop Signing:** Create independent Expo/EAS project, Android upload keystore, iOS provisioning profile (if applicable), and Windows code-signing certificate — never reuse credentials from any other application.
