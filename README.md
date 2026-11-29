# SecureVault

A DigiLocker-style private document vault. Sign up, store identity and personal documents (Aadhaar, PAN, certificates, marksheets…), organise them in folders, preview them in the browser, and share them through expiring, revocable links. Every file is encrypted at rest.

> SecureVault is a **private vault**. It is not DigiLocker, is not connected to any government system, and does not issue or verify government documents.

## Features

| Area | What you get |
|---|---|
| **Accounts** | Register, email OTP verification, login, refresh-token rotation, forgot/reset password, account lockout, optional authenticator-app 2FA (TOTP), device/session list with remote sign-out, delete-account (wipes everything) |
| **Vault** | Drag-and-drop multi-upload with progress, PDF/JPG/PNG up to 10 MB (checked by file *content*, not extension), folders (6 defaults + custom), search, sort, pagination, grid/list view, bulk move/trash |
| **Document details** | Title, type, issuer, issue/expiry dates, tags, notes, **document number stored encrypted and masked in the UI** (reveal on demand, audited) |
| **Preview / download** | In-browser PDF and image preview, downloads through 60-second signed URLs |
| **Sharing** | Links valid 1 h / 24 h / 7 d, optional PIN, view-only or download, revoke any time, per-link access log (time, IP, device) |
| **Reminders** | Dashboard "expiring soon" + automatic emails 30 and 7 days before expiry |
| **Trash** | Soft delete, restore, permanent delete, automatic purge after 30 days |
| **Audit trail** | Sign-ins, uploads, views, downloads, shares, reveals, deletions, with IP and device |
| **Quota** | 100 MB per user with a usage bar |
| **Admin** | Aggregate usage numbers only; no route exists that exposes documents or their metadata |
| **UI** | Responsive, dark mode, keyboard accessible, toasts, loading / empty / error states |

## Quick start

Requires **Node.js 22.5+**. The API has **zero npm dependencies** (it uses Node's built-in `node:sqlite`, `crypto` and `http`).

```bash
# 1. build the web app once (needs internet for npm)
npm run setup
npm run build

# 2. run everything (API + built UI) on http://localhost:4000
npm start
```

Open <http://localhost:4000>, create an account, and **read the 6-digit verification code from the server console**: in development, emails are printed there instead of being sent.

Development with hot reload (two terminals):

```bash
npm run dev:server     # API on :4000
npm run dev:client     # UI on :5173, proxies /api to :4000
```

In development a random master key is generated in `server/data/.master.key`. In production you must provide your own (see below).

### Docker

```bash
cp .env.example .env            # set MASTER_KEY (see the file for how to generate it)
docker compose up --build       # http://localhost:4000
```

Data lives in the `vault-data` volume. The compose file sets `COOKIE_SECURE=false` so it works over plain http on localhost; **remove that line when you put it behind HTTPS.**

## Tests

```bash
npm test      # 32 API integration tests (auth, encryption, IDOR, sharing, quotas, rate limits…)
npm run e2e   # 25 real-browser checks with Chrome + Playwright (register → upload → share → revoke → 2FA → mobile)
```

`npm run e2e` needs `playwright` and a Chrome/Chromium at `/usr/bin/google-chrome` (edit the path in `client/tools/e2e.mjs` if yours differs).

## Architecture

```mermaid
flowchart LR
  B[Browser: React SPA] -- "HTTPS, JSON + bearer access token" --> API
  B -- "httpOnly refresh cookie" --> API
  subgraph Server [Node process]
    API[HTTP router + middleware<br/>rate limit · CSRF · headers] --> R[Route handlers<br/>auth · vault · shares · admin]
    R --> DB[(SQLite<br/>metadata, sessions, audit)]
    R --> ENC[Envelope encryption<br/>AES-256-GCM]
    ENC --> FS[(Encrypted files<br/>on disk / volume)]
    J[Jobs: expiry reminders,<br/>trash purge] --> DB
    J --> M[Mailer]
  end
  M -. "HTTP mail gateway" .-> Mail[(Email provider)]
```

**Encryption design.** Each upload gets its own random 256-bit data key. The file is encrypted with AES-256-GCM using that key; the data key is then wrapped with the master key (also AES-256-GCM) and stored in the database. File ids are bound into both ciphertexts as authenticated data, so a blob cannot be swapped onto another record. The master key is read from `MASTER_KEY`, and independent sub-keys for JWTs, field encryption and signed URLs are derived from it with HKDF. Document numbers and TOTP secrets are encrypted the same way, bound to the owner's id.

**Sessions.** A 15-minute JWT access token is kept only in JavaScript memory. A 30-day refresh token lives in an `httpOnly`, `SameSite=Strict` cookie, is stored hashed, and rotates on every use. Replaying an old refresh token revokes that session.

### Project layout

```
securevault/
  server/            Node API (no dependencies)
    src/app.js         server, middleware, routing
    src/routes/        auth.js · vault.js · misc.js
    src/secure.js      passwords (scrypt), JWT, envelope encryption, TOTP
    src/storage.js     encrypted-blob storage (local disk; swap for S3 here)
    src/mailer.js      mail delivery (console in dev, HTTP gateway in prod)
    src/jobs.js        reminders + trash purge
    test/              integration tests
  client/            React 19 + Vite
    src/pages/         Login, Vault, Dashboard, Shares, Activity, Settings, Admin, PublicShare…
    src/components/    DocDrawer, ShareDialog
    tools/             offline-build.mjs (no-Vite fallback bundler) · e2e.mjs (browser tests)
  Dockerfile · docker-compose.yml · .github/workflows/ci.yml
```

## Configuration

See `.env.example`. The important ones:

| Variable | Purpose |
|---|---|
| `MASTER_KEY` | **Required in production.** 64 hex chars. Back it up separately; losing it makes every document unrecoverable. |
| `DATA_DIR` | Database + encrypted files location (persistent volume). |
| `ADMIN_EMAIL` | The user registering with this email becomes admin. |
| `MAIL_WEBHOOK_URL` / `_TOKEN` | HTTP email gateway for OTP and reminder emails. |
| `TRUST_PROXY` | `true` behind a reverse proxy that sets `X-Forwarded-For`. |
| `CORS_ORIGINS` | Only if the UI is served from a different origin. |

## API overview

All routes are under `/api`. Errors look like `{ "error": { "code", "message" } }`. Authenticated routes need `Authorization: Bearer <accessToken>`.

| Method & path | Purpose |
|---|---|
| `POST /auth/register` · `/auth/verify-email` · `/auth/resend-otp` | Sign-up and email verification |
| `POST /auth/login` (`totp` if 2FA is on) · `/auth/refresh` · `/auth/logout` | Sessions |
| `POST /auth/forgot` · `/auth/reset` | Password reset by emailed code |
| `GET /me` · `POST /me/password` · `DELETE /me` | Profile, change password, delete account |
| `GET /me/sessions` · `DELETE /me/sessions/:id` | Devices |
| `POST /me/2fa/setup` · `/enable` · `/disable` | Authenticator app |
| `GET/POST /folders` · `PATCH/DELETE /folders/:id` | Folders |
| `GET /documents` (`q, folderId, tag, sort, order, page, limit, trash=1`) | List and search |
| `POST /documents` (raw body, `X-File-Name` header, optional `?folderId=`) | Upload |
| `GET/PATCH /documents/:id` · `GET /documents/:id/number` | Details, edit, reveal number |
| `POST /documents/:id/trash` · `/restore` · `DELETE /documents/:id` | Trash lifecycle |
| `POST /documents/bulk` (`trash, restore, delete, move`) | Bulk actions |
| `POST /documents/:id/file-url` → `GET /files/:token` | 60-second signed preview/download URL |
| `POST /documents/:id/shares` · `GET /shares` · `DELETE /shares/:id` · `GET /shares/:id/log` | Sharing |
| `GET/POST /public/share/:token` | Public share viewer (no login) |
| `GET /documents/expiring` · `GET /stats` · `GET /activity` | Dashboard and audit log |
| `GET /admin/stats` | Aggregate stats (admin only) |
| `GET /health` | Liveness |

## Honest notes: how this differs from the original Copilot prompt

I built a complete, working system, but made a few deliberate choices so it runs anywhere with nothing to install:

- **SQLite (`node:sqlite`) instead of PostgreSQL + Prisma**, and **plain JavaScript instead of TypeScript**. This keeps the API dependency-free. Moving to Postgres means reimplementing the queries in `src/routes` (they are plain SQL).
- **Encrypted files on local disk instead of MinIO/S3.** `src/storage.js` is a three-method interface (`put/get/remove`); an S3 version drops in without touching routes. Files are already encrypted before they reach storage.
- **TOTP authenticator 2FA instead of email-OTP 2FA** (stronger, and works offline). Email OTP is used for verification and password reset.
- **Email goes through an HTTP gateway** (`MAIL_WEBHOOK_URL`) instead of SMTP; in development it prints to the console. A scheduled `setInterval` job replaces node-cron.
- **Tailwind, React Router and TanStack Query were not used**; the UI uses hand-written CSS and a tiny router. Same features, fewer moving parts.
- Not included: OpenAPI/Swagger page, and the Dockerfile and GitHub workflow were written but **not executed** in the build environment (no Docker there).
- The React app was verified using the bundled fallback builder (`client/tools/offline-build.mjs`) because Vite could not be installed in the build sandbox. `vite.config.js` is the standard React setup, but run `npm run build` once on your machine and report any issue.

## Before real-world use

This code has automated tests, but it has not had an independent security review or penetration test. Before storing real people's documents: put it behind HTTPS, set a strong `MASTER_KEY` held in a secrets manager, configure real email delivery, set up backups of both `DATA_DIR` and the key, and review the obligations that apply to personal data in your jurisdiction (in India, the DPDP Act 2023). See [SECURITY.md](SECURITY.md).
