/* The Persian (Jalali / Shamsi) calendar for reports and CSV: Gregorian ⇄ Jalali by the arithmetic algorithm (no ICU
   needed, so CSV and report ranges are the same on every server), day keys in the panel's time zone (PANEL_TZ,
   default Asia/Tehran), and a parser for what an admin types ("1405/09/18", "۱۴۰۵-۹-۱۸"). */
"use strict";

const TZ = process.env.PANEL_TZ || "Asia/Tehran";
const div = (a, b) => Math.floor(a / b);

function toJalali(gy, gm, gd) {
  const g_d_m = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const gy2 = gm > 2 ? gy + 1 : gy;
  let days = 355666 + 365 * gy + div(gy2 + 3, 4) - div(gy2 + 99, 100) + div(gy2 + 399, 400) + gd + g_d_m[gm - 1];
  let jy = -1595 + 33 * div(days, 12053);
  days %= 12053;
  jy += 4 * div(days, 1461);
  days %= 1461;
  if (days > 365) { jy += div(days - 1, 365); days = (days - 1) % 365; }
  const jm = days < 186 ? 1 + div(days, 31) : 7 + div(days - 186, 30);
  const jd = 1 + (days < 186 ? days % 31 : (days - 186) % 30);
  return [jy, jm, jd];
}
function toGregorian(jy, jm, jd) {
  jy += 1595;
  let days = -355668 + 365 * jy + div(jy, 33) * 8 + div((jy % 33) + 3, 4) + jd + (jm < 7 ? (jm - 1) * 31 : (jm - 7) * 30 + 186);
  let gy = 400 * div(days, 146097);
  days %= 146097;
  if (days > 36524) { gy += 100 * div(--days, 36524); days %= 36524; if (days >= 365) days++; }
  gy += 4 * div(days, 1461);
  days %= 1461;
  if (days > 365) { gy += div(days - 1, 365); days = (days - 1) % 365; }
  let gd = days + 1;
  const sal = [0, 31, (gy % 4 === 0 && gy % 100 !== 0) || gy % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let gm = 0;
  for (gm = 1; gm <= 12 && gd > sal[gm]; gm++) gd -= sal[gm];
  return [gy, gm, gd];
}
function isLeapJ(jy) { const [gy, gm, gd] = toGregorian(jy, 12, 30); return toJalali(gy, gm, gd)[2] === 30; }
function monthDays(jy, jm) { return jm <= 6 ? 31 : jm <= 11 ? 30 : isLeapJ(jy) ? 30 : 29; }

/* the wall-clock parts of unix time t (seconds) in zone tz */
function zoned(t, tz = TZ) {
  try {
    const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    const o = {}; f.formatToParts(new Date(t * 1000)).forEach((p) => { o[p.type] = p.value; });
    return { y: +o.year, m: +o.month, d: +o.day, H: +o.hour, M: +o.minute, S: +o.second };
  } catch { const d = new Date(t * 1000); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), H: d.getUTCHours(), M: d.getUTCMinutes(), S: d.getUTCSeconds() }; }
}
/* the offset (seconds) of tz at unix time t */
function offset(t, tz = TZ) { const z = zoned(t, tz); return Date.UTC(z.y, z.m - 1, z.d, z.H, z.M, z.S) / 1000 - t; }
/* the unix time of local midnight of a Gregorian date in tz */
function midnight(gy, gm, gd, tz = TZ) {
  const guess = Date.UTC(gy, gm - 1, gd) / 1000;
  let t = guess - offset(guess, tz);
  t = guess - offset(t, tz);
  return t;
}
const p2 = (n) => String(n).padStart(2, "0");
/* unix t → "1405/09/18" (Latin digits; views.fa() turns them Persian) */
function jday(t, tz = TZ) { const z = zoned(t, tz), [jy, jm, jd] = toJalali(z.y, z.m, z.d); return jy + "/" + p2(jm) + "/" + p2(jd); }
function jdatetime(t, tz = TZ) { const z = zoned(t, tz); return jday(t, tz) + " " + p2(z.H) + ":" + p2(z.M); }
/* the local time "HH:MM" in tz */
function hhmm(t, tz = TZ) { const z = zoned(t, tz); return p2(z.H) + ":" + p2(z.M); }
/* "1405/09/18" | "۱۴۰۵-۹-۱۸" → {jy, jm, jd, start (unix), end (unix, the next midnight)} or null */
function parse(s, tz = TZ) {
  const t = String(s || "").replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).trim();
  const m = /^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})$/.exec(t);
  if (!m) return null;
  const jy = +m[1], jm = +m[2], jd = +m[3];
  if (jy < 1300 || jy > 1500 || jm < 1 || jm > 12 || jd < 1 || jd > monthDays(jy, jm)) return null;
  const [gy, gm, gd] = toGregorian(jy, jm, jd), start = midnight(gy, gm, gd, tz);
  const n = new Date(Date.UTC(gy, gm - 1, gd + 1));
  return { jy, jm, jd, start, end: midnight(n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate(), tz) };
}
/* a Jalali date and a wall-clock time in tz ("1405/09/20", "21:30") → unix seconds, or null */
function parseAt(date, time, tz = TZ) {
  const d = parse(date, tz);
  if (!d) return null;
  const t = String(time == null || time === "" ? "00:00" : time).replace(/[۰-۹]/g, (x) => "۰۱۲۳۴۵۶۷۸۹".indexOf(x)).replace(/[٠-٩]/g, (x) => "٠١٢٣٤٥٦٧٨٩".indexOf(x)).trim();
  const m = /^(\d{1,2})[:.٫](\d{2})$/.exec(t);
  if (!m || +m[1] > 23 || +m[2] > 59) return null;
  const [gy, gm, gd] = toGregorian(d.jy, d.jm, d.jd), guess = Date.UTC(gy, gm - 1, gd, +m[1], +m[2]) / 1000;
  let u = guess - offset(guess, tz);
  u = guess - offset(u, tz);
  return u;
}
/* the Jalali month of unix t → {from, to} as "YYYY/MM/DD" strings */
function monthOf(t, tz = TZ) { const [jy, jm] = jday(t, tz).split("/").map(Number); return { from: jy + "/" + p2(jm) + "/01", to: jy + "/" + p2(jm) + "/" + p2(monthDays(jy, jm)) }; }

module.exports = { toJalali, toGregorian, isLeapJ, monthDays, zoned, offset, midnight, jday, jdatetime, hhmm, parse, parseAt, monthOf, TZ };
