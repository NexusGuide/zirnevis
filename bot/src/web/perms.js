/* Phase 4C: the permission every panel page, form and JSON route needs (admins.js PERMS). Deny by default: a path that
   matches no rule is refused (403) for everyone, so a new route has to be added here — tests/bot-admins.test.js reads
   every route the panel registers and fails when one has no rule. "any" = any signed-in admin (the dashboard, logging
   out, one's own security page and 2FA). A settings group's page (/admin/settings/<g>) needs GROUP_PERM[g]; the Telegram
   admin menu uses the same map (admin.js). */
"use strict";

const GROUP_PERM = { gates: "settings.edit", price: "plans.manage", models: "models.manage", stt: "models.manage", feat: "settings.edit", pay: "plans.manage", links: "settings.edit", other: "settings.edit", admins: "admins.manage", miniapp: "settings.edit" };

/* [methods ("GET" | "POST" | "*"), exact path or RegExp, permission] — the first match wins */
const PAGES = [
  ["GET", "/admin", "any"],
  ["*", "/admin/logout", "any"],
  ["*", "/admin/security", "any"],
  ["*", /^\/admin\/security\/(2fa|2fa\/begin|2fa\/enable|2fa\/disable|2fa\/recovery|sessions)$/, "any"],
  ["GET", "/admin/reports", "reports.view"],
  ["GET", "/admin/payments", "reports.view"],
  ["POST", "/admin/payments/refund", "wallet.adjust"],
  ["GET", "/admin/finance", "reports.view"],
  ["GET", "/admin/finance.csv", "reports.view"],
  ["GET", "/admin/users", "users.view"],
  ["GET", /^\/admin\/users\/\d{1,20}$/, "users.view"],
  ["POST", /^\/admin\/users\/(tags|note|note-delete|message|config)$/, "users.edit"],
  ["POST", "/admin/users/ban", "users.block"],
  ["POST", /^\/admin\/users\/(credit|wallet|grant|revoke-sub)$/, "wallet.adjust"],
  ["*", /^\/admin\/plans(\/(save|delete|move|price))?$/, "plans.manage"],
  ["*", /^\/admin\/(cards|codes)(\/(save|delete))?$/, "cards.manage"],
  ["GET", /^\/admin\/orders(\/\d{1,12}|\/receipt\/\d{1,12})?$/, "receipts.review"],
  ["POST", /^\/admin\/orders\/(decide|reverse)$/, "receipts.review"],
  ["GET", /^\/admin\/tickets(\/\d{1,12}|\/file\/\d{1,12})?$/, "tickets.reply"],
  ["POST", /^\/admin\/tickets\/(reply|status)$/, "tickets.reply"],
  ["GET", /^\/admin\/jobs(\/[A-Za-z0-9_-]{1,40})?$/, "jobs.manage"],
  ["POST", "/admin/jobs/cancel", "jobs.manage"],
  ["*", /^\/admin\/broadcast(\/\d{1,12}|\/new|\/action)?$/, "broadcast.send"],
  ["GET", "/admin/gates", "settings.edit"],
  ["POST", "/admin/gates/decide", "users.edit"],
  ["POST", /^\/admin\/gates\/(check|maint|rules-bump)$/, "settings.edit"],
  ["*", "/admin/features", "settings.edit"],
  ["*", "/admin/links", "settings.edit"],
  ["*", "/admin/texts", "texts.edit"],
  ["*", "/admin/bot", "server.manage"],
  ["GET", "/admin/bot/storage", "server.manage"],
  ["GET", "/admin/bot/admins", "admins.manage"],
  ["POST", /^\/admin\/bot\/admin-(add|remove)$/, "admins.manage"],
  ["*", /^\/admin\/admins(\/(add|save|remove|invite|invite-revoke|role|role-delete|reset-2fa|\d{1,15}))?$/, "admins.manage"],
  ["GET", /^\/admin\/apikeys$/, "server.manage"],
  ["POST", /^\/admin\/apikeys\/(new|revoke)$/, "server.manage"],
  ["*", "/admin/update", "server.manage"],
  ["GET", /^\/admin\/providers(\/[a-z][a-z0-9_-]{1,31})?$/, "keys.view_masked"],
  ["POST", /^\/admin\/providers\/(save|delete)$/, "providers.manage"],
  ["POST", /^\/admin\/providers\/key-(add|delete|reset|save)$/, "keys.edit"],
  ["GET", "/admin/keys", "keys.view_masked"],
  ["POST", "/admin/keys", "keys.edit"],
  ["GET", "/admin/usage", "keys.view_masked"],
  ["*", /^\/admin\/catalog(\/(save|delete|move))?$/, "models.manage"],
  ["GET", "/admin/stt", "models.manage"],
  ["POST", "/admin/stt/model", "models.manage"],
  ["GET", /^\/admin\/audit(\.csv)?$/, "audit.view"],
  ["GET", "/admin/backups", "backups.manage"],
  ["POST", /^\/admin\/backups\/(new|delete)$/, "backups.manage"],
  ["GET", /^\/admin\/backups\/dl\/[\w.-]+$/, "backups.manage"]
];

/* "METHOD /api/admin/…" → permission */
const API = {
  "GET /api/admin/me": "any",
  "GET /api/admin/health": "reports.view",
  "GET /api/admin/providers": "keys.view_masked",
  "GET /api/admin/providers/models": "providers.manage",
  "POST /api/admin/providers/save": "providers.manage",
  "POST /api/admin/providers/delete": "providers.manage",
  "POST /api/admin/keys/add": "keys.edit",
  "POST /api/admin/keys/update": "keys.edit",
  "POST /api/admin/keys/delete": "keys.edit",
  "POST /api/admin/keys/reset": "keys.edit",
  "POST /api/admin/keys/test": "providers.manage",
  "POST /api/admin/keys/test-all": "providers.manage",
  "GET /api/admin/catalog": "models.manage",
  "POST /api/admin/catalog/add": "models.manage",
  "POST /api/admin/catalog/save": "models.manage",
  "POST /api/admin/catalog/delete": "models.manage",
  "GET /api/admin/usage": "keys.view_masked",
  "GET /api/admin/audit": "audit.view",
  "GET /api/admin/features": "settings.edit",
  "POST /api/admin/features/save": "settings.edit",
  "GET /api/admin/jobs/get": "jobs.manage",
  "POST /api/admin/jobs/cancel": "jobs.manage",
  "GET /api/admin/plans": "plans.manage",
  "POST /api/admin/plans/save": "plans.manage",
  "GET /api/admin/planconf": "plans.manage",
  "GET /api/admin/orders": "receipts.review",
  "GET /api/admin/orders/get": "receipts.review",
  "POST /api/admin/orders/decide": "receipts.review",
  "POST /api/admin/orders/reverse": "receipts.review",
  "GET /api/admin/finance": "reports.view",
  "POST /api/admin/wallet/adjust": "wallet.adjust",
  "GET /api/admin/users": "users.view",
  "GET /api/admin/users/profile": "users.view",
  "GET /api/admin/users/config": "users.view",
  "POST /api/admin/users/config": "users.edit",
  "POST /api/admin/users/tags": "users.edit",
  "POST /api/admin/users/note": "users.edit",
  "POST /api/admin/users/message": "users.edit",
  "POST /api/admin/users/ban": "users.block",
  "GET /api/admin/tickets": "tickets.reply",
  "GET /api/admin/tickets/get": "tickets.reply",
  "POST /api/admin/tickets/reply": "tickets.reply",
  "POST /api/admin/tickets/status": "tickets.reply",
  "GET /api/admin/broadcasts": "broadcast.send",
  "POST /api/admin/broadcasts": "broadcast.send",
  "GET /api/admin/broadcasts/get": "broadcast.send",
  "GET /api/admin/broadcasts/audience": "broadcast.send",
  "POST /api/admin/broadcasts/action": "broadcast.send",
  "GET /api/admin/gates": "settings.edit",
  "POST /api/admin/gates/decide": "users.edit",
  "POST /api/admin/gates/maintenance": "settings.edit",
  "GET /api/admin/gates/check": "settings.edit",
  "GET /api/admin/admins": "admins.manage",
  "POST /api/admin/admins/add": "admins.manage",
  "POST /api/admin/admins/update": "admins.manage",
  "POST /api/admin/admins/remove": "admins.manage",
  "GET /api/admin/admins/roles": "admins.manage",
  "POST /api/admin/admins/roles/save": "admins.manage",
  "POST /api/admin/admins/invite": "admins.manage"
};

/* the permission for a panel request, or null (no rule = refused) */
function pagePerm(method, path) {
  const g = /^\/admin\/settings\/(\w+)$/.exec(path);
  if (g) return GROUP_PERM[g[1]] || null;
  for (const [m, pat, perm] of PAGES) {
    if (m !== "*" && m !== method) continue;
    if (typeof pat === "string" ? pat === path : pat.test(path)) return perm;
  }
  return null;
}
function apiPerm(method, path) { return API[method + " " + path] || null; }
/* perms: a Set of the session's permissions → may it use perm? */
function allowed(perms, perm) { return !!perm && (perm === "any" || (perms && perms.has(perm))); }

module.exports = { PAGES, API, GROUP_PERM, pagePerm, apiPerm, allowed };
