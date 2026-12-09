# AGENTS.md — قواعد مهندسی / Engineering rules

این فایل برای هر کسی (انسان یا عامل هوش مصنوعی) است که در این مخزن کد می‌نویسد.
This file is for anyone (human or AI agent) writing code in this repository.

## Workflow
- **Draft PRs only.** Every change goes through a branch and a *draft* pull request into `main`; the owner marks it ready and merges. Never push to `main`, never merge your own PR.
- **Bilingual commits and PRs.** Commit subject: a Persian line, then ` / `, then the English line (`رفع … / Fix …`), or the Persian line first and the English line under it. PR titles and bodies: Persian first, then English, with what changed, migration notes and test results.
- **Small, logical commits** (one concern each). Keep CI green on every push.

## Code
- **Bot = plain Node, CommonJS** (`"use strict"`, `require`, Node ≥ 22.13, `node:http` + `node:sqlite`). No ESM in `.js` files (ESLint parses `**/*.js` as scripts); ESM only in `.mjs`. Adding an npm dependency needs a reason; `npm ci --prefix bot` must keep working in CI and Docker.
- **Database changes = a new migration** in `bot/src/migrate.js` (append the next version, never edit or reorder an applied one, idempotent), with a test in `tests/bot-migrate.test.js`. A backup is made automatically before pending migrations.
- **Secrets**: provider API keys are stored encrypted (`bot/src/secrets.js`, AES-256-GCM, `ZBOT_MASTER_KEY`), one row per key in `provider_keys`. Decrypt only at the moment of use (`Pool.usable()`, `Settings.providers()`); show only `…last4` (`mask`); never echo a key in Telegram, HTML, logs, JSON, the audit log or backups.
- **Money is an integer number of toman** (or integer credits / Stars) — never floats. Every money movement has an **idempotency key** (a UNIQUE column, e.g. `charge_id`) so a retry can never apply it twice, and goes through one function (`Store.addCredits` → `ledger`).
- **Payments (phase 3)**: plans, subscriptions and quotas in `bot/src/plans.js`; cards, orders, receipts, risk, review and the report in `bot/src/payments.js`; the toman wallet and codes in `bot/src/wallet.js` (every movement through `Wallet.move` with a UNIQUE `idem`); the bot side in `bot/src/paybot.js`. Receipts are approved **manually only**. No plan, price or limit is hardcoded: plans are rows the admin edits, every other value is a setting.
- **User-facing texts and buttons** are registered in `bot/src/texts.js` (`register(group, title, prefix, defaults, labels)`) and read with `app.t(key, vars)`, so the admin edits them at `/admin/texts`; a new text or button goes there, not inline. A button's key contains `btn.` (one line, ≤ 64 characters). Tone and spoken-language names are `tone.btn.<id>` / `lang.btn.<code>` (use `app.toneName`, `app.langName`; pickers via `app.toneKb` / `modelKb` / `seriesKb` / `optRows`). `tests/bot-texts-all.test.js` fails on a Persian string literal in the user-facing code of `app.js`, `media.js`, `paybot.js`, `uploader.js` and `billing.js`; admin-only messages are marked `// admin-only` or go to `cfg.admins` / `alertAdmins`.
- **App options in the bot (phase 2)**: every option is a feature in `bot/src/features.js` (`FEATS`: on/off, access all | plan | admin, integer price per job | min | line | pct, cap) — the admin's version is the setting `features`; a new option = an entry there + its card button in `options.js` + its price in `Features.quote`. Subtitle files out through `formats.js`; burn-in `burn.js`; offline sync `sync.js` (zf-avsync); the job log, stored inputs and the job screen `jobs.js`. A plan flag in `plans.js FEATURES` that a feature names in `plan` is enforced by `Plans.check` (lists: `need.langs`, `need.formats`).
- **Audit every admin change** (who, what, when, old → new value): `bot/src/audit.js` writes `admin_audit` with secrets masked. Pass `who` — `fromSession(sess, ip)` in the panel, `fromTg(uid)` in the Telegram admin — to `Settings.set(k, v, who)` and to every `Pool` / `Catalog` write.
- **Per-plan / per-user models and quality** (migration 7): `bot/src/planconf.js` resolves, for a job, each role's catalog model and every quality value — the user's special override (`user_config`) > the plan's `config` > the global setting. Resolve once at job start (`app.rcFor(uid, opts, sub)`), store it in `jobs.resolved`, and read job settings through `planconf.view(rc)` / `apply` / `llm`, not `settings.get` directly. A new per-plan knob = an entry in `planconf.js Q` (with its global `setting`).
- **Users and support (phase 4A, migration 8)**: tags, notes, block (reason required), per-user limits and admin direct messages in `bot/src/users.js`; tickets in `bot/src/tickets.js`; panel pages in `bot/src/web/pages-p4.js`. A per-user limit is a `planconf.js Q` key (user > plan > global); check it with `app.users.limitDeny` when a job starts. A panel form that uploads a file adds its path to `MULTIPART` in `pages-p4.js` (read by `web/multipart.js`, CSRF as usual).
- **Broadcast and gates (phase 4B, migration 9)**: a broadcast goes only through `bot/src/broadcast.js` (a persistent queue in `broadcasts` / `broadcast_targets`, ≤ `broadcast_rate` a second, 429 / 403 handled; never a loop of `sendMessage` over users). The gates in front of the bot (maintenance, new-user approval, versioned rules, mandatory channels) and the invite reward live in `bot/src/gates.js`; a job runner waits with `app.gates.waitOpen(uid, cancelled)` before it starts work. Panel pages in `bot/src/web/pages-p4b.js`. `{name}`, `{username}`, `{id}`, `{balance}`, `{wallet}`, `{bot}` work in every registered text (texts.js `GLOBAL`, filled from the update's async context).
- **Admins, permissions and the audit log (phase 4C, migration 10)**: `bot/src/admins.js` (roles in `admin_roles`, one row per admin in `admins` kept in step with `cfg.admins`, invites, panel login codes, 2FA via `bot/src/totp.js`). The owner (`ZBOT_OWNER`, else the first admin, pinned in kv `admins:owner`) and the panel's password account always have every permission. **Every new panel page / form needs a rule in `bot/src/web/perms.js` `PAGES`, every new `/api/admin/*` route an entry in `API`, every new Telegram admin command / `a:` button / `adm_*` pending answer an entry in `admin.js` `CMD_PERMS` / `CB_PERMS` / `STATE_PERMS`** — no rule = refused (403), and `tests/bot-admins.test.js` fails on a route or action without one. Use `app.can(uid, perm)` for anything else an admin does, and send admin notices only to admins with the matching permission. `admin_audit` is append-only (SQLite triggers; only `Audit.purge` deletes, below the floor it writes to `admin_audit_purge`): never `UPDATE`/`DELETE` it, and a later migration that must touch it drops and recreates the triggers. Pass `who` with `adminId` / `source` (`fromSession`, `fromTg`) so each entry names the admin.
- **Providers, keys and models** live in tables (migration 4): `bot/src/pool.js` (providers, one row per key, rotation, caps, cooldown, auto-disable, usage) and `bot/src/catalog.js` (what users can choose, fallbacks across providers, visibility). Model requests go through `Pool.fetchFor(provider)` so each answer is recorded on its key. The settings `providers`, `stt_custom`, `models`, `stt_chain` are views of these tables (`Settings.get/set` keep the old shapes for the Telegram admin).
- **Model-list rules are shared with the app** in `zf-models.js` (`window.ZMOD` / `require`): change them there, not in `index.html`.
- **Escape user text in HTML** with `esc()` (`bot/src/web/views.js`); the panel CSP forbids inline scripts and styles — scripts live in `bot/src/web/client.js`. Panel JSON goes under `/api/admin/*` (session + `X-CSRF` header) — add routes to `ADMIN_API` in `bot/src/web/panel.js`.
- **Settings**: a new business setting = `DEFAULTS` (`config.js`) + `EDIT` (`admin.js`) + `SECTIONS` (`panel.js`) so it is editable from Telegram and the panel and applies at once.
- **Texts for users and admins are Persian.**

## Tests and checks (all must pass locally before you push)
- **Tests for every feature and fix**: `node:test`, CommonJS, `tests/bot-*.test.js` for the bot (fixtures in `tests/bot-fixtures.js`). A panel page added to the nav must be added to `tests/bot-panel-ui.test.js`.
- The CI set (`.github/workflows/checks.yml`):
  ```bash
  shopt -s globstar; for f in *.js proxy/*.js scripts/*.mjs tests/*.mjs tests/*.js bot/src/**/*.js; do node --check "$f"; done
  bash -n deploy/install.sh
  node scripts/check-inline.mjs index.html --keep .inline
  npx --yes eslint@9 --no-config-lookup -c eslint.config.mjs . .inline
  node scripts/sw-version.mjs --check
  node --test tests/*.test.mjs tests/*.test.js
  python -m unittest discover -s tests
  node tests/smoke.mjs   # needs playwright + chromium
  ```
- **After touching a precached app file** (`index.html`, `app.css`, `ui.js`, `of-worker.js`, any `zf-*.js`, `sw.js`) run `node scripts/sw-version.mjs` to bump the service-worker version, then commit the result.
- A new `zf-*.js` the bot requires ⇒ update `bot/Dockerfile`, `.dockerignore` and `tests/bot-deploy.test.js`.

## Deploy
- **Keep `deploy/install.sh` in sync with the `NexusGuide/zirnevis-install` repository** (its `install.sh` is the same file): every change here gets the identical change there, in its own draft PR.
- `install.sh` embeds `deploy/docker-compose.yml` and `deploy/Caddyfile` verbatim (test-enforced) and never fetches from this repo.
- `ZBOT_MASTER_KEY` in `.env` must survive reinstalls and updates; losing it means re-entering every provider key.
