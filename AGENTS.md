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
- **Secrets**: provider API keys are stored encrypted (`bot/src/secrets.js`, AES-256-GCM, `ZBOT_MASTER_KEY`). Decrypt only at the moment of use (`Settings.providers()`, `Settings.sttCustom()`); show only `…last4` (`mask`); never echo a key in Telegram, HTML, logs, JSON or backups.
- **Money is an integer number of toman** (or integer credits / Stars) — never floats. Every money movement has an **idempotency key** (a UNIQUE column, e.g. `charge_id`) so a retry can never apply it twice, and goes through one function (`Store.addCredits` → `ledger`).
- **Audit every admin change** (who, what, when, old → new value) once the audit log exists; until then, keep admin writes in one place so they can be audited.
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
