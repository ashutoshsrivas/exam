# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

ExamPanel — invigilation duty management for academic exams. A port of an older PHP app (`../exam`) that still runs against **the same MySQL `exam` database and legacy table names** (`users`, `duties`, `slot`, `preferences`, `rooms`). Two independent apps, no monorepo tooling:

- `backend/` — Express 4 API on `:4000` (ESM, plain JS, no build step, no tests, no linter)
- `frontend/` — Next.js 14 App Router + TypeScript + Tailwind on `:3000`

Note: `README.md` predates the current tree — it calls the directories `server/` and `web/` and omits the `cohorts`, `allocations`, `attendance`, and `stats` route groups. Trust the code over the README.

## Commands

```bash
cd backend && npm install && npm run dev     # node --watch src/index.js → :4000
cd frontend && npm install && npm run dev    # next dev → :3000
```

Production: `npm start` in both (`next build` first in `frontend`).

Env files are per-app and copied from the checked-in examples: `backend/.env` (DB creds, `JWT_SECRET`, `CORS_ORIGIN`, `TRUST_PROXY`) and `frontend/.env.local` (`NEXT_PUBLIC_API_URL`, plus `NEXT_PUBLIC_ORG_NAME`/`NEXT_PUBLIC_ORG_UNIT` for the sign-in branding). `NEXT_PUBLIC_*` values are inlined at `next build` time, so changing them means rebuilding the frontend.

The backend **refuses to start** unless `JWT_SECRET` is set, at least the minimum length, and not the `.env.example` placeholder (`jwtSecretProblem()` in `auth.js`). `npm run dev` sets `NODE_ENV=development`, which turns that into a warning. `TRUST_PROXY` must be set behind a reverse proxy, or the login rate limiter buckets every client under the proxy's IP.

`.claude/launch.json` defines `backend` and `frontend` preview servers.

## Deployment

Production is **https://exam-slot.geu.ac.in**. This port went live on 2026-09-21 and replaced the legacy PHP app. Host details:

- AWS EC2 (ap-south-1), **`3.110.55.173`** since the 2026-09-22 resize (it was `3.110.121.43`; the IP changes whenever the instance is stopped, because there is no Elastic IP). Ubuntu 24.04, 2 vCPU / ~4 GB RAM + 1 GB swap, **disk ~87% full**. SSH is `ssh -i exam-slot.pem ubuntu@<ip>`. The key sits in the repo root and is gitignored by `*.pem`, so never commit it.
- **Deploy with `bash deploy/deploy.sh [ip]`.** It builds the frontend locally (the box is too small for `next build`), rsyncs, swaps `.next` atomically and runs `pm2 startOrReload ecosystem.config.cjs`. `deploy/harden.sh` is the idempotent server setup: MySQL sizing, Apache event MPM + php-fpm, the proxy vhost, pm2, logrotate and the watchdog. Re-run it after a rebuild or resize.
- **pm2** (`ecosystem.config.cjs`) runs `exam-backend` as **2 cluster instances**, so `pm2 reload` is zero-downtime: `index.js` sends `ready` and drains on SIGINT. `exam-frontend` is a single fork (`next start` is unreliable under cluster mode). The login rate limiter is in-memory, so each backend instance keeps its own counts. A cron watchdog (`/usr/local/bin/exam-watchdog`) reloads a process that is alive but not answering.
- **Apache 2.4 (event MPM)** terminates TLS (Let's Encrypt cert from certbot). `/etc/apache2/sites-available/exam-slot-le-ssl.conf` proxies `/api/` → :4000 and everything else → :3000 with `retry=0`. It 301s old PHP URLs, and those redirects must be `RewriteRule`s: `RedirectMatch` loses to `ProxyPass`. It serves `/__busy/busy.html`, an auto-refreshing page, on 502/503. `/phpmyadmin` goes through php-fpm. Node's `keepAliveTimeout` must stay above Apache's connection reuse, or Apache gets `Connection reset by peer` 502s.
- **MySQL 8.0** runs on localhost with the shared `exam` DB. The backend connects as the least-privilege `exam_app` user, and its credentials plus `JWT_SECRET` are in the server-only `~/exam-next/backend/.env`.
- **Traffic shape**: when bookings open, hundreds of faculty hit the site in minutes, and most of them come through a few campus NAT IPs. `14.139.239.130` alone sent more than half of one rush hour. So never rate-limit by IP alone; the login limiter keys on IP + identifier and has a high per-IP ceiling. Password hashing uses native `bcrypt` (thread pool) and falls back to `bcryptjs`.
- Backups, the pre-cutover PHP app and the Apache config are in `~/backups`.

## Architecture

### Schema evolution lives in code, not migrations

`backend/src/db.js` → `ensureSchema()` runs on every boot and is the only schema authority for anything the PHP app didn't have. It adds columns (`users.phone`, `slot.hidden`, `duties.cohort_id`, `cohorts.system_default`), `CREATE TABLE IF NOT EXISTS`es the new tables (`cohorts`, `cohort_members`, `allocations`, `attendance`), and runs a one-time backfill that creates the "All users" cohort on a fresh install. **New schema changes go here**, written idempotently (`SHOW COLUMNS … LIKE`, `IF NOT EXISTS`). A failure is logged and the server still starts.

The legacy tables have **no foreign keys**, so deletes must cascade by hand inside a transaction. Every destructive handler does this: deleting a user, duty, or slot clears its dependent `preferences` / `allocations` / `attendance` rows first. Deleting a room instead nulls `allocations.room_id` (those people fall back to the reserved tray) and is **refused** while any `attendance` row references it, since that roll-call cannot be reconstructed. Adding a new delete path means extending this list.

### Auth

JWT, stateless. `POST /api/auth/login` accepts an `identifier` matched against `name`, `email`, *or* `employeeid`. `backend/src/auth.js#verifyPassword` accepts both legacy PHP sha256 hashes and bcrypt, returning `needsUpgrade` so the login handler transparently re-hashes to bcrypt on first successful legacy login — don't break this dual path. Unknown-user and wrong-password failures deliberately return the same message, and the unknown-user branch burns a `dummyVerify()` bcrypt compare so the two can't be told apart by timing either. Keep both properties.

Every route module does `router.use(requireAuth)` (and `requireAdmin` where admin-only) at the top rather than per-handler. Async handlers are wrapped in `asyncHandler` from `backend/src/middleware.js` so throws reach the single error middleware in `index.js`, which returns `{ error }` with `err.status || 500`.

Role check is always `String(role).toLowerCase() === 'admin'`; everyone else is faculty. `src/utils/access.js` holds the cohort gate — `canSeeDuty(user, dutyId)` (admins pass; faculty must belong to the duty's cohort, and `cohort_id IS NULL` means admin-only). **Any faculty-reachable route that names a duty, directly or via a slot, must go through it**, or the model that `/api/duties` enforces can be sidestepped by asking for the duty's slots instead. The canonical role list (`Professor`, `Assistant Professor`, `Associate Professor`, `Research Scholar`, `Special Role 1–4`, `Admin`) is duplicated in `routes/users.js` and `routes/cohorts.js` (the latter also carries an alias map for spreadsheet imports) — keep them in sync.

### The domain flow

1. **Cohorts** group users. Exactly one cohort carries `system_default = 1`; it cannot be deleted and every user created through any path is auto-added via `addToSystemCohort()`.
2. **Duties** target one cohort. Visibility for non-admins is entirely cohort-driven: `cohort_id IS NULL` means admin-only, otherwise the user must be a member *and* `accepting_bookings = 1`. `GET /api/duties/:id` repeats that membership check.
3. **Slots** belong to a duty. `slot.hidden = 1` removes it from non-admin listings and blocks new bookings. `POST /api/slots/generate` is a dates × templates cross product.
4. **Preferences** are faculty slot picks. `POST /api/preferences` enforces a per-role count taken from the duty row (`ROLE_LIMIT_COLUMN` maps role name → duty column; a role with no column has **no** quota — it must not fall back to another role's), per-slot capacity against `slot.requirement`, and is **write-once** — once a user has any preference for a duty it cannot be changed. Booking is a stampede workload, so the whole check-and-insert runs in one transaction with `FOR UPDATE`, takes slot locks in ascending id order, and retries twice on `ER_LOCK_DEADLOCK`/`ER_LOCK_WAIT_TIMEOUT` — a losing racer then gets "slot is already full" rather than a driver error. `uniq_pref (slotid, userid)` backs this up at the schema level.
5. **Allocations** (`routes/allocations.js`) assign who invigilates where. `allocateSlot()` sorts faculty by lifetime reserved count *descending* so previously-reserved people get rooms first, spills the tail into `room_id = NULL` ("reserved"/backup), then interleaves by role across a round-robin of room capacity so rooms get a mixed roster. Regenerating reads the reserved history *before* deleting the duty's old rows.
6. **Attendance** (`routes/attendance.js`) is the separate ground-truth roll-call, keyed `(slot_id, room_id, seat_index)` with a second unique key preventing a user from appearing twice in a slot (returns 409 naming the conflicting seat).

### QR lookups

`routes/qr.js` is self-contained and **outside the cohort/duty model** — it is a spreadsheet published behind a QR code. It exports two routers, mounted as `/api/qr` (admin only) and `/api/qr/public` (no auth), and owns four tables created by `ensureSchema()`: `qr_datasets`, `qr_rows` (one JSON blob per row), `qr_row_keys` (the normalised lookup index) and `qr_scans` (the tracking log).

- A row is stored once as JSON; `qr_row_keys` holds one normalised (trimmed, lower-cased) entry per key column per row, so lookups hit `idx_qr_lookup (dataset_id, key_value)` instead of scanning JSON. **Changing `key_cols` must rebuild that index inside the same transaction** — `PATCH /:id` does.
- `hidden_cols` are stripped server-side in the lookup response; they are never sent to a scanner. A key column can never be hidden (both create and patch enforce it).
- `requires_login` is chosen per QR at creation. `published = 0` retires a code without deleting data.
- Tracking is per QR and off by default: `track_location` records a position and the haversine distance from `(ref_lat, ref_lng)`, `track_device` counts a random id the scan page keeps in `localStorage`, `require_location` refuses a lookup with no fix, and `radius_m` refuses one that is too far (403, with the distance). Clearing the reference point clears the radius — never a radius around nowhere. `coord()` must keep rejecting `null`/`''`/booleans: `Number(null)` is 0, which would silently pin the reference point to 0°,0°.
- Every lookup is logged whatever its outcome (`found`, `not_found`, `outside`, `no_location`), and a failed log write never costs someone their lookup.
- mysql2 returns JSON columns **already parsed**, so `parseJson()` returns an object as-is rather than calling `JSON.parse` on it.
- Data is editable after upload: `PATCH /:id/rows/:rowId` rewrites one row and rebuilds **that row's** index entries in the same transaction, `DELETE /:id/rows/:rowId` drops a row (leaving a gap in `row_index` rather than renumbering), and `DELETE /:id/rows` empties the QR while keeping the token and every setting. `POST /:id/rows` with `replace` plus `col_names`/`key_cols`/`hidden_cols` swaps in a **differently shaped** sheet — the shape rides on the replacing chunk only, and a new shape is refused without `replace`, since stored rows would then describe columns that no longer exist. **The token never changes on any of these paths**: a code already printed and stuck on a wall must keep working. `qr_scans.row_id` is nulled rather than deleted whenever rows go, so the log survives its rows.
- Row edits reject a row whose key cells are all blank — it would be stored but unreachable. Bulk upload still accepts such rows silently (it skips only entirely blank ones).
- `GET /:id` takes `q`, `limit` and `offset` and returns `matching`. The search matches **cell values only**, via `JSON_EXTRACT(data, '$.*')` — matching the whole JSON object would hit the column names and return every row — and escapes `%`/`_` so a wildcard typed in the box is literal.
- Frontend: `/admin/qr` (list), `/admin/qr/new` (upload → pick keys/hidden → access), `/admin/qr/[id]` (QR PNG via `qrcode`, settings, tracking, scan log, and the searchable paged data table with add/edit/delete/replace) and the public `/q/[token]`, which sits outside both route groups — no `AuthProvider`, no `Shell`. `qrcode` and `xlsx` are both lazily imported.

Reports (`routes/reports.js`) share one `runReport(type, dutyId, slotId)` switch; `?csv=1` streams the same rows through `utils/csv.js` instead of JSON. `duty_not_opted` is scoped to the duty's cohort — "did not opt" is only meaningful for people who could have. Note `preferences.userid` is nullable, so use `NOT EXISTS`, never `NOT IN` (a single NULL makes `NOT IN` return nothing at all).

Quota columns and `rooms.need` are clamped to whole non-negative counts on write, and read back through `Math.max(0, …)`: a stored negative used to satisfy neither branch of the preference check and silently removed the limit.

### Frontend

Client-only — every page is `'use client'`, no server components fetch data, no Next.js API routes or rewrites. The browser talks to `:4000` directly, so CORS_ORIGIN matters.

`frontend/src/lib/api.ts` is the single fetch wrapper: attaches `Authorization: Bearer`, unwraps `{ error }` bodies into `ApiError`, and on any 401 clears `localStorage` and hard-redirects to `/login`. `apiDownload()` is the blob variant for CSV exports. Auth state is `localStorage` (`exam_token`, `exam_user`) read through `getToken()`/`getStoredUser()`.

Route groups do the gating: `src/app/admin/layout.tsx` and `src/app/(user)/layout.tsx` each wrap children in `<AuthProvider requireRole="admin"|"user">`, which redirects mismatched roles, and render the shared `Shell` with their own nav array. `src/app/page.tsx` just bounces to the right dashboard.

UI is hand-vendored shadcn-style components in `src/components/ui/` (Radix + `cva` + `cn`), themed by HSL CSS variables in `globals.css` and mapped in `tailwind.config.ts` — use the semantic tokens (`primary`, `muted`, `success`, `warning`, `info`) rather than raw Tailwind palette colors. Imports use the `@/*` alias.

**Faculty must never see a designation/role** anywhere in the `(user)` pages, the shared `Shell`, or faculty-facing API error messages. The shell shows the employee ID in its place. `user.role` is still read client-side to pick the quota column, but it is never rendered. Admin screens may show roles.

`UserPicker` (debounced typeahead against `GET /api/users?q=`) is the standard faculty-selection control. `xlsx` is used client-side only, in `src/app/admin/cohorts/[id]/page.tsx`, to parse bulk-import spreadsheets and generate the template before POSTing rows to `/api/cohorts/:id/members/import-users`.
