/* HTML of the web panel: server-rendered Persian RTL pages, no JavaScript of ours (the only script ever loaded is
   Telegram's login widget, when the owner turned it on). Every value goes through esc(). */
"use strict";

function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }
const FA = "۰۱۲۳۴۵۶۷۸۹";
function fa(n) { return String(n == null ? "" : n).replace(/\d/g, (d) => FA[d]); }
function faNum(n) { const x = Number(n); return Number.isFinite(x) ? fa(x.toLocaleString("en-US")).replace(/,/g, "٬") : esc(n); }
function date(t) { return t ? fa(new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ")) : "—"; }

const NAV = [
  ["/admin", "🏠 خانه"], ["/admin/bot", "🤖 ربات"], ["/admin/keys", "🔑 کلیدها"], ["/admin/settings/price", "💰 قیمت‌ها"],
  ["/admin/settings/models", "🧠 مدل‌ها"], ["/admin/settings/stt", "🎙 گفتار به متن"], ["/admin/users", "👤 کاربران"],
  ["/admin/payments", "💳 پرداخت‌ها"], ["/admin/broadcast", "📣 پیام همگانی"], ["/admin/apikeys", "🔗 اتصال برنامه"],
  ["/admin/links", "📥 لینک فایل"], ["/admin/settings/other", "⚙️ دیگر"], ["/admin/backups", "💾 پشتیبان"],
  ["/admin/update", "⬆️ به‌روزرسانی"], ["/admin/security", "🛡 امنیت"]
];

function layout({ title, body, sess, path, flash, error, head }) {
  const nav = sess ? '<nav class="nav">' + NAV.map(([h, t]) => '<a href="' + h + '"' + (path === h || (h !== "/admin" && path.startsWith(h)) ? ' class="on"' : "") + ">" + t + "</a>").join("") +
    '<form method="post" action="/admin/logout" class="out">' + csrf(sess) + '<button class="link">خروج</button></form></nav>' : "";
  return "<!doctype html><html lang=\"fa\" dir=\"rtl\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
    "<meta name=\"robots\" content=\"noindex,nofollow\"><title>" + esc(title) + " · پنل زیرنویس</title><link rel=\"stylesheet\" href=\"/admin/static/panel.css\">" + (head || "") + "</head><body>" +
    '<header class="top"><span class="brand">🎬 پنل مدیریت «زیرنویس»</span>' + (sess && sess.user ? '<span class="who">' + esc(sess.user.username) + "</span>" : sess && sess.tg_id ? '<span class="who">تلگرام ' + esc(sess.tg_id) + "</span>" : "") + "</header>" +
    nav + '<main><h1>' + esc(title) + "</h1>" + (flash ? '<div class="ok">' + esc(flash) + "</div>" : "") + (error ? '<div class="err">' + esc(error) + "</div>" : "") + body + "</main></body></html>";
}
function csrf(sess) { return sess ? '<input type="hidden" name="csrf" value="' + esc(sess.csrf) + '">' : ""; }
function card(title, inner, cls) { return '<section class="card' + (cls ? " " + cls : "") + '">' + (title ? "<h2>" + esc(title) + "</h2>" : "") + inner + "</section>"; }
function form(action, sess, inner, btn, opt = {}) {
  return '<form method="post" action="' + esc(action) + '"' + (opt.cls ? ' class="' + opt.cls + '"' : "") + ">" + csrf(sess) + inner + (btn ? '<button' + (opt.danger ? ' class="danger"' : "") + ">" + esc(btn) + "</button>" : "") + "</form>";
}
function field(name, label, opt = {}) {
  const id = "f_" + name, v = opt.value == null ? "" : opt.value;
  let input;
  if (opt.type === "textarea") input = '<textarea id="' + id + '" name="' + esc(name) + '" rows="' + (opt.rows || 4) + '" dir="' + (opt.dir || "auto") + '">' + esc(v) + "</textarea>";
  else if (opt.type === "select") input = '<select id="' + id + '" name="' + esc(name) + '">' + opt.options.map(([k, t]) => '<option value="' + esc(k) + '"' + (String(k) === String(v) ? " selected" : "") + ">" + esc(t) + "</option>").join("") + "</select>";
  else input = '<input id="' + id + '" name="' + esc(name) + '" type="' + (opt.type || "text") + '" value="' + esc(v) + '"' + (opt.placeholder ? ' placeholder="' + esc(opt.placeholder) + '"' : "") + (opt.auto ? ' autocomplete="' + opt.auto + '"' : ' autocomplete="off"') + (opt.dir ? ' dir="' + opt.dir + '"' : "") + (opt.required ? " required" : "") + ">";
  return '<label for="' + id + '">' + esc(label) + "</label>" + input + (opt.help ? '<p class="help">' + esc(opt.help).replace(/\n/g, "<br>") + "</p>" : "");
}
function table(head, rows) {
  return '<div class="tbl"><table><thead><tr>' + head.map((h) => "<th>" + esc(h) + "</th>").join("") + "</tr></thead><tbody>" +
    (rows.length ? rows.map((r) => "<tr>" + r.map((c) => "<td>" + c + "</td>").join("") + "</tr>").join("") : '<tr><td colspan="' + head.length + '" class="muted">—</td></tr>') + "</tbody></table></div>";
}
function pre(text) { return '<pre class="pre">' + esc(text) + "</pre>"; }
function badge(ok, t) { return '<span class="badge ' + (ok ? "good" : "warn") + '">' + esc(t) + "</span>"; }

const CSS = `
:root{--bg:#0d1220;--fg:#e8ecf5;--mut:#9aa6bf;--glass:rgba(255,255,255,.07);--line:rgba(255,255,255,.14);--acc:#6ea8ff;--good:#3ecf8e;--warn:#f5b84b;--bad:#ff6b6b}
*{box-sizing:border-box}
body{margin:0;font:15px/1.7 Vazirmatn,"Segoe UI",Tahoma,sans-serif;color:var(--fg);background:radial-gradient(1200px 600px at 90% -10%,#2b3d77 0,transparent 60%),radial-gradient(900px 500px at -10% 110%,#3a2465 0,transparent 55%),var(--bg);min-height:100vh}
.top{display:flex;justify-content:space-between;align-items:center;padding:14px 22px;background:var(--glass);backdrop-filter:blur(14px);border-bottom:1px solid var(--line)}
.brand{font-weight:700}.who{color:var(--mut);font-size:13px}
.nav{display:flex;flex-wrap:wrap;gap:6px;padding:10px 18px;background:rgba(255,255,255,.04);border-bottom:1px solid var(--line)}
.nav a{color:var(--fg);text-decoration:none;padding:6px 12px;border-radius:999px;background:var(--glass);border:1px solid var(--line);font-size:13px}
.nav a.on,.nav a:hover{background:rgba(110,168,255,.25);border-color:var(--acc)}
.nav .out{margin-inline-start:auto}
main{max-width:980px;margin:0 auto;padding:18px}
h1{font-size:22px;margin:8px 0 16px}h2{font-size:17px;margin:0 0 12px}
.card{background:var(--glass);border:1px solid var(--line);border-radius:18px;padding:18px;margin:0 0 16px;backdrop-filter:blur(16px);box-shadow:0 8px 30px rgba(0,0,0,.25)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px}
label{display:block;margin:10px 0 4px;font-weight:600;font-size:14px}
input,textarea,select{width:100%;padding:10px 12px;border-radius:12px;border:1px solid var(--line);background:rgba(0,0,0,.25);color:var(--fg);font:inherit}
textarea{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px}
input:focus,textarea:focus,select:focus{outline:2px solid var(--acc);border-color:transparent}
button{margin-top:14px;padding:10px 18px;border:0;border-radius:12px;background:linear-gradient(135deg,#5b8cff,#8a5bff);color:#fff;font:inherit;font-weight:700;cursor:pointer}
button.danger{background:linear-gradient(135deg,#ff6b6b,#d9466f)}button.link{background:none;margin:0;padding:6px 10px;color:var(--mut)}
button.small{margin:0;padding:5px 10px;font-size:13px}
.inline{display:inline}.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.help{color:var(--mut);font-size:13px;margin:4px 0 0}.muted{color:var(--mut)}
.ok,.err{padding:10px 14px;border-radius:12px;margin:0 0 14px}.ok{background:rgba(62,207,142,.15);border:1px solid var(--good)}.err{background:rgba(255,107,107,.15);border:1px solid var(--bad)}
.badge{display:inline-block;padding:1px 10px;border-radius:999px;font-size:12px}.badge.good{background:rgba(62,207,142,.2);color:var(--good)}.badge.warn{background:rgba(245,184,75,.18);color:var(--warn)}
.pre{white-space:pre-wrap;background:rgba(0,0,0,.25);padding:12px;border-radius:12px;font-size:13px;margin:0}
.tbl{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:14px}th,td{padding:8px;border-bottom:1px solid var(--line);text-align:start;vertical-align:top}
code,.mono{font-family:ui-monospace,Menlo,Consolas,monospace;direction:ltr;unicode-bidi:embed;word-break:break-all}
.steps{counter-reset:s;list-style:none;padding:0;margin:0}.steps li{padding:10px 0;border-bottom:1px dashed var(--line)}
.center{max-width:440px;margin:40px auto}
.qr{background:#fff;padding:10px;border-radius:12px;max-width:240px}
`;

module.exports = { esc, fa, faNum, date, layout, csrf, card, form, field, table, pre, badge, CSS, NAV };
