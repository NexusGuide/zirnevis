/* Read-only numbers for the dashboard and the reports page, straight from the bot's database (the same tables the
   Telegram /stats reads). Nothing here is estimated or invented: an empty database gives zeros and empty series. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { TZ } = require("./views");

const DAY = 86400;
function nowS() { return Math.floor(Date.now() / 1000); }
/* seconds the panel's time zone is ahead of UTC right now (Asia/Tehran: +12600) */
function tzOffset(tz = TZ) {
  try {
    const d = new Date(), p = {};
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(d).forEach((x) => { p[x.type] = x.value; });
    return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - d.getTime()) / 1000 / 60) * 60;
  } catch { return 0; }
}
/* one value per local day for the last `days` days (today included): [{t: local noon, v, v2}] */
function series(s, { table, col = "created_at", where = "", args = [], v = "COUNT(*)", v2 = null, days = 30 }) {
  const off = tzOffset(), today = Math.floor((nowS() + off) / DAY), first = today - days + 1;
  const rows = s.all("SELECT CAST((" + col + " + ?) / 86400 AS INTEGER) AS d, " + v + " AS v" + (v2 ? ", " + v2 + " AS v2" : "") + " FROM " + table +
    " WHERE " + col + " >= ?" + (where ? " AND " + where : "") + " GROUP BY d", off, first * DAY - off, ...args);
  const m = new Map(rows.map((r) => [r.d, r]));
  const out = [];
  for (let d = first; d <= today; d++) { const r = m.get(d) || {}; out.push({ t: d * DAY - off + DAY / 2, v: Number(r.v) || 0, v2: Number(r.v2) || 0 }); }
  return out;
}
function startOfToday() { const off = tzOffset(); return Math.floor((nowS() + off) / DAY) * DAY - off; }

function overview(s) {
  const t = nowS(), day = t - DAY, week = t - 7 * DAY, month = t - 30 * DAY, today = startOfToday();
  const n = (sql, ...a) => s.get(sql, ...a).n;
  const paid = s.get("SELECT COUNT(*) AS c, COALESCE(SUM(stars),0) AS st, COALESCE(SUM(credits),0) AS cr FROM payments WHERE status='paid'");
  const ref = s.get("SELECT COUNT(*) AS c, COALESCE(SUM(stars),0) AS st FROM payments WHERE status='refunded'");
  const p30 = s.get("SELECT COUNT(*) AS c, COALESCE(SUM(stars),0) AS st FROM payments WHERE status='paid' AND created_at>?", month);
  const pPrev = s.get("SELECT COALESCE(SUM(stars),0) AS st FROM payments WHERE status='paid' AND created_at>? AND created_at<=?", t - 60 * DAY, month);
  const j = s.get("SELECT COUNT(*) AS c, COALESCE(SUM(CASE WHEN status='done' THEN 1 ELSE 0 END),0) AS ok, COALESCE(SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END),0) AS bad, COALESCE(SUM(translated),0) AS lines, COALESCE(SUM(tokens_in),0) AS ti, COALESCE(SUM(tokens_out),0) AS tout, COALESCE(SUM(usd),0) AS usd, COALESCE(SUM(cost-refunded),0) AS spent, COALESCE(SUM(secs),0) AS secs FROM jobs");
  const j24 = s.get("SELECT COUNT(*) AS c, COALESCE(SUM(CASE WHEN status='done' THEN 1 ELSE 0 END),0) AS ok, COALESCE(SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END),0) AS bad FROM jobs WHERE created_at>?", day);
  const j7 = s.get("SELECT COUNT(*) AS c, COALESCE(SUM(usd),0) AS usd FROM jobs WHERE created_at>?", week);
  return {
    users: {
      total: n("SELECT COUNT(*) AS n FROM users"), new24: n("SELECT COUNT(*) AS n FROM users WHERE created_at>?", day), newToday: n("SELECT COUNT(*) AS n FROM users WHERE created_at>=?", today),
      active7: n("SELECT COUNT(*) AS n FROM users WHERE last_seen>?", week), active24: n("SELECT COUNT(*) AS n FROM users WHERE last_seen>?", day),
      banned: n("SELECT COUNT(*) AS n FROM users WHERE banned=1"), blocked: n("SELECT COUNT(*) AS n FROM users WHERE blocked=1"),
      reachable: n("SELECT COUNT(*) AS n FROM users WHERE blocked=0 AND banned=0")
    },
    pay: { count: paid.c, stars: paid.st, credits: paid.cr, refunds: ref.c, refundStars: ref.st, stars30: p30.st, count30: p30.c, starsPrev30: pPrev.st },
    credits: { outstanding: n("SELECT COALESCE(SUM(credits),0) AS n FROM users"), spent: j.spent },
    jobs: { total: j.c, ok: j.ok, bad: j.bad, lines: j.lines, tokensIn: j.ti, tokensOut: j.tout, usd: j.usd, secs: j.secs, day: j24, week: j7,
      active: n("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','running')"), running: n("SELECT COUNT(*) AS n FROM jobs WHERE status='running'"), queued: n("SELECT COUNT(*) AS n FROM jobs WHERE status='queued'") },
    byModel: s.all("SELECT model, COUNT(*) AS c, COALESCE(SUM(usd),0) AS usd, COALESCE(SUM(tokens_in+tokens_out),0) AS tok FROM jobs GROUP BY model ORDER BY usd DESC, c DESC LIMIT 8"),
    bySource: s.all("SELECT source, COUNT(*) AS c FROM jobs GROUP BY source ORDER BY c DESC"),
    api: { active: n("SELECT COUNT(*) AS n FROM api_keys WHERE revoked=0"), uploads: n("SELECT COUNT(*) AS n FROM uploads WHERE status='done'") }
  };
}
function linkStats(s) {
  const today = new Date().toISOString().slice(0, 10), since = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  return {
    total: s.get("SELECT COALESCE(SUM(hits),0) AS n FROM files").n,
    today: (s.get("SELECT n FROM hit_days WHERE day=?", today) || { n: 0 }).n,
    week: s.get("SELECT COALESCE(SUM(n),0) AS n FROM hit_days WHERE day>?", since).n,
    recipients: s.get("SELECT COUNT(*) AS n FROM link_users").n,
    files: s.get("SELECT COUNT(*) AS n FROM files").n,
    deletes: s.get("SELECT COUNT(*) AS n FROM deletes").n,
    revoked: s.get("SELECT COUNT(*) AS n FROM revoked").n,
    top: s.all("SELECT chat_id, msg_id, name, kind, hits, last_hit FROM files WHERE hits>0 ORDER BY hits DESC LIMIT 10"),
    /* hit_days is kept per UTC day by the uploader */
    days: (() => {
      const rows = new Map(s.all("SELECT day, n FROM hit_days WHERE day>=?", new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10)).map((r) => [r.day, r.n]));
      const out = [];
      for (let i = 29; i >= 0; i--) { const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10); out.push({ t: Date.parse(d + "T12:00:00Z") / 1000, v: rows.get(d) || 0 }); }
      return out;
    })()
  };
}
function fileSize(f) { try { return fs.statSync(f).size; } catch { return 0; } }
function disk(dir) {
  try { const st = fs.statfsSync(dir); return { total: st.blocks * st.bsize, free: st.bavail * st.bsize }; } catch { return null; }
}
function dbSize(dir) { const f = path.join(dir, "bot.db"); return fileSize(f) + fileSize(f + "-wal"); }

module.exports = { overview, linkStats, series, tzOffset, startOfToday, disk, dbSize, DAY };
