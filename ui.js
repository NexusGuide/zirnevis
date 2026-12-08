/* زیرنویس فارسی — app shell: page map, navigation (sidebar, drawer, bottom nav, sibling tabs),
   hash routing (#/page), confirmation dialog, sheet/table helpers. No dependencies.
   The app script calls ZUI.init({ onPage }) once its screens are in place; ZUI.go() is behind showTab(). */
(function () {
  "use strict";
  var doc = document, root = doc.documentElement;

  /* early theme: applied before first paint so there is no flash (same key the app writes) */
  try { var t0 = localStorage.getItem("hark-theme"); if (t0 === "light" || t0 === "dark") root.setAttribute("data-theme", t0); } catch (e) { zfQuiet(e); }

  var I = {
    lib: '<path d="M4 4h4v16H4zM10 4h4v16h-4z"/><path d="M16.2 5.2l3.6-.9 3 15.4-3.6.9z"/>',
    make: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 8v8M8 12h8"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    look: '<path d="M12 3a9 9 0 1 0 0 18c1.2 0 2-.8 2-2 0-.6-.3-1-.6-1.4-.3-.4-.5-.8-.5-1.3 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4c0-4.2-4-7.5-9-7.5z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/>',
    out: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
    ai: '<path d="M11 3l1.8 5.2L18 10l-5.2 1.8L11 17l-1.8-5.2L4 10l5.2-1.8z"/><path d="M18.5 15l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
    set: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    chev: '<path d="M15 6l-6 6 6 6"/>',
    down: '<path d="M6 9l6 6 6-6"/>',
    undo: '<path d="M9 14l-5-5 5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="M10.8 12.2L20 3M16 7l3 3M14 9l2 2"/>',
    cpu: '<rect x="5" y="5" width="14" height="14" rx="2"/><path d="M9 9h6v6H9zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
    book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 21a2 2 0 0 1 2-2h13"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
    cloud: '<path d="M7 18a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 9.5a4 4 0 0 1-.5 8.5z"/>',
    share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 0 1 4.8 1c0 1.7-2.3 2-2.3 3.5M12 17h.01"/>',
    mem: '<path d="M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6"/><path d="M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
    send: '<path d="M21 3L3 10.5l6.5 2.5L12 20l3.5-5.5"/><path d="M21 3l-11.5 10"/><path d="M21 3l-5.5 12"/>',
    subs: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M7 15h4M13 15h4M7 11h10"/>'
  };
  function svg(name, cls) { return '<svg class="' + (cls || "x-ic") + '" viewBox="0 0 24 24" aria-hidden="true">' + (I[name] || "") + "</svg>"; }

  /* groups keep the seven ids of the old tabs, so every showTab("make") etc. still works */
  var GROUPS = [
    { id: "lib", title: "کتابخانه", icon: "lib", bottom: true },
    { id: "make", title: "ساخت", icon: "make", bottom: true },
    { id: "edit", title: "ویرایش", icon: "edit", bottom: true },
    { id: "look", title: "ظاهر", icon: "look", bottom: true },
    { id: "out", title: "خروجی", icon: "out", bottom: true },
    { id: "ai", title: "هوشمند", icon: "ai" },
    { id: "set", title: "تنظیمات", icon: "set", index: true }
  ];
  /* needs: the page is about the current subtitles; an empty state replaces it until there are some */
  var PAGES = [
    { id: "library", group: "lib", title: "مجموعه‌ها", desc: "" },
    { id: "projects", group: "lib", title: "همهٔ پروژه‌ها", desc: "هر کاری که روی همین دستگاه ذخیره شده، دسته‌بندی‌شده با مجموعه‌ها.", nav: false },
    { id: "subs", group: "lib", title: "زیرنویس‌ها", desc: "زیرنویس‌های واردشده، استخراج‌شده، ساخته‌شده و ترجمه‌شده؛ با یک لمس باز، دانلود یا ترجمه." },
    { id: "queue", group: "lib", title: "صف پردازش", desc: "تا ۲۰ ویدیو را پشت سر هم به قسمت‌های یک مجموعه تبدیل کنید.", pro: true },
    { id: "create", group: "make", title: "ساخت زیرنویس", desc: "ویدیو یا فایل زیرنویس را بدهید؛ گفتار رونویسی و به فارسی ترجمه می‌شود." },
    { id: "subbatch", group: "make", title: "ترجمهٔ گروهی", desc: "چند فایل زیرنویس را با هم به فارسی ترجمه کنید." },
    { id: "find", group: "make", title: "زیرنویس آماده", desc: "زیرنویس موجود را آنلاین یا از داخل فایل ویدیو پیدا کنید." },
    { id: "live", group: "make", title: "زیرنویس زنده", desc: "صدای میکروفون (یا زبانهٔ مرورگر در کامپیوتر) هر چند ثانیه به متن و فارسی تبدیل و درشت نشان داده می‌شود؛ با تاریخچه و ذخیرهٔ SRT." },
    { id: "hardsub", group: "make", title: "زیرنویس روی تصویر", desc: "زیرنویسی را که روی خود تصویر نوشته شده بخوانید و به متن تبدیل کنید." },
    { id: "autosync", group: "make", title: "هماهنگ‌سازی با صدا", desc: "زیرنویسی را که با ویدیو جور نیست، خودکار با صدای آن هماهنگ کنید.", needs: true },
    { id: "editor", group: "edit", title: "ویرایشگر", desc: "", needs: true, wide: true },
    { id: "wave", group: "edit", title: "ویرایشگر موج صدا", tab: "موج صدا", desc: "زمان‌بندی روی موج صدا: لبهٔ هر زیرنویس را بکشید، با دو انگشت بزرگ‌نمایی کنید، بشکنید، ادغام کنید و متن را همان‌جا ویرایش کنید.", needs: true, wide: true },
    { id: "timing", group: "edit", title: "زمان‌بندی و خوانایی", desc: "سرعت خواندن و چسباندن زمان‌ها به کات‌های تصویر.", needs: true },
    { id: "compare", group: "edit", title: "مقایسه", desc: "", needs: true },
    { id: "style", group: "look", title: "سبک زیرنویس", desc: "سبک روی پیش‌نمایش، ویدیوی نهایی و خروجی ASS اعمال می‌شود.", split: true },
    { id: "dual", group: "look", title: "زیرنویس دوگانه", desc: "", split: true },
    { id: "devices", group: "look", title: "پیش‌نمایش دستگاه", desc: "" },
    { id: "export", group: "out", title: "فایل زیرنویس", tab: "فایل", desc: "", needs: true },
    { id: "check", group: "out", title: "بررسی نهایی", tab: "بررسی", desc: "پیش از دانلود، مشکل‌های رایج پیدا و با یک لمس رفع می‌شوند.", needs: true },
    { id: "burn", group: "out", title: "ویدیو با زیرنویس", tab: "ویدیو", desc: "", needs: true },
    { id: "tgsend", group: "out", title: "ارسال به تلگرام", tab: "تلگرام", desc: "" },
    { id: "cast", group: "out", title: "پخش روی تلویزیون", tab: "تلویزیون", desc: "پخش ویدیوی لینک‌دار با زیرنویس روی Chromecast، و راه‌های پخش فایل روی گوشی در تلویزیون." },
    { id: "bundle", group: "out", title: "بستهٔ ترک‌ها", tab: "بسته", desc: "", needs: true, pro: true },
    { id: "assist", group: "ai", title: "خلاصه و محتوا", desc: "خلاصه، فصل‌ها، عنوان و واژه‌نامهٔ زبان‌آموز با مدل پروفایل فعلی.", needs: true },
    { id: "learn", group: "ai", title: "یادگیری زبان", desc: "روی هر واژهٔ زیرنویس اصلی بزنید: معنی فارسی، تلفظ و افزودن به دفترچه؛ تکرار A-B و توقف بعد از هر جمله.", needs: true },
    { id: "vocab", group: "ai", title: "دفترچهٔ لغت", desc: "واژه‌های ذخیره‌شده با جمله و زمان؛ مرور با کارت و خروجی CSV یا Anki." },
    { id: "dub", group: "ai", title: "دوبله فارسی", desc: "خواندن زیرنویس فارسی با صدا، هم‌اندازه با زمان هر خط و روی صدای کم‌شدهٔ اصلی؛ خروجی صدا و MP4.", needs: true },
    { id: "ocr", group: "ai", title: "متن روی تصویر", desc: "ترجمهٔ نوشته‌های روی ویدیو و خواندن متن از تصویر." },
    { id: "quality", group: "ai", title: "کیفیت ترجمه", desc: "زبان و سبک ترجمه، اسامی و اصطلاحات، مقایسهٔ دو مدل و بازبینی." },
    { id: "settings", group: "set", title: "تنظیمات", desc: "", index: true },
    { id: "providers", group: "set", title: "سرویس‌دهنده و کلید API", desc: "پروفایل‌ها، آدرس سرویس، کلید، مدل‌ها و موتور ترجمه.", icon: "key", sec: "سرویس" },
    { id: "processing", group: "set", title: "پردازش و ابزار فارسی", desc: "زمان‌بندی کلمه‌ای، حذف سکوت، گوینده، هم‌زمانی و نرمال‌سازی.", icon: "cpu", sec: "سرویس" },
    { id: "sources", group: "set", title: "منابع زیرنویس آنلاین", desc: "کلیدهای OpenSubtitles و SubDL و پراکسی.", icon: "search", sec: "سرویس" },
    { id: "telegram", group: "set", title: "تلگرام", desc: "ربات، کانال، سرور Bot API و ارسال خودکار به کانال.", icon: "send", sec: "سرویس" },
    { id: "glossary", group: "set", title: "واژه‌نامهٔ سراسری", desc: "واژه‌های مشترک همهٔ مجموعه‌ها، ورود و خروج CSV.", icon: "book", sec: "محتوا" },
    { id: "memory", group: "set", title: "حافظهٔ ترجمه", desc: "خط‌های ترجمه‌شده برای پر کردن خودکار و پیشنهاد؛ جستجو، ویرایش، ورود و خروج.", icon: "mem", sec: "محتوا" },
    { id: "usage", group: "set", title: "مصرف و هزینه", desc: "دقیقه‌ها، توکن‌ها، هزینه، بودجه و اعتبار.", icon: "chart", sec: "محتوا" },
    { id: "backup", group: "set", title: "پشتیبان و همگام‌سازی", desc: "Gist، Google Drive و فایل پشتیبان کامل.", icon: "cloud", sec: "داده و دستگاه" },
    { id: "share", group: "set", title: "فایل‌های اشتراکی", desc: "کاری که با ویدیو، زیرنویس یا لینک رسیده انجام شود.", icon: "share", sec: "داده و دستگاه" },
    { id: "display", group: "set", title: "نمایش و راهنما", desc: "حالت ساده یا حرفه‌ای و راهنمای شروع؛ تم از پایین منو عوض می‌شود.", icon: "eye", sec: "برنامه" },
    { id: "log", group: "set", title: "گزارش اجرا", desc: "رویدادها و خطاهای این جلسه برای عیب‌یابی.", icon: "list", sec: "برنامه" }
  ];
  var DEFAULT_PAGE = { lib: "library", make: "create", edit: "editor", look: "style", out: "export", ai: "assist", set: "settings" };
  var byId = {}, byGroup = {};
  PAGES.forEach(function (p) { byId[p.id] = p; if (p.nav !== false) (byGroup[p.group] = byGroup[p.group] || []).push(p); });
  var gById = {}; GROUPS.forEach(function (g) { gById[g.id] = g; });

  var cur = null, hooks = {}, ready = false;
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function href(id) { return "#/" + id; }
  function proAttr(p) { return p.pro ? " data-pro" : ""; }

  /* ---------- rendering ---------- */
  function renderSide() {
    var nav = doc.getElementById("mainNav");
    if (!nav) return;
    var h = "";
    GROUPS.forEach(function (g, gi) {
      if (gi === 5) h += '<div class="x-nav__label">ابزار و تنظیمات</div>';
      if (gi === 0) h += '<div class="x-nav__label">کار</div>';
      var pages = byGroup[g.id] || [];
      var subs = g.index ? pages.filter(function (p) { return !p.index; }) : pages;
      h += '<div class="x-nav__group" data-group="' + g.id + '" data-tab="' + g.id + '">';
      h += '<a class="x-nav__item" href="' + href(DEFAULT_PAGE[g.id]) + '" data-page="' + DEFAULT_PAGE[g.id] + '" data-tab="' + g.id + '">' + svg(g.icon) + "<span>" + esc(g.title) + "</span>" + (subs.length > 1 ? svg("down", "x-ic x-nav__chev") : "") + "</a>";
      if (subs.length > 1) {
        h += '<div class="x-nav__subs" hidden>';
        subs.forEach(function (p) { h += '<a class="x-nav__sub" href="' + href(p.id) + '" data-page="' + p.id + '" data-tab="' + g.id + '"' + proAttr(p) + ">" + esc(p.title) + "</a>"; });
        h += "</div>";
      }
      h += "</div>";
    });
    nav.innerHTML = h;
  }
  function renderBottom() {
    var bar = doc.getElementById("tabs");
    if (!bar) return;
    var h = "";
    GROUPS.forEach(function (g) {
      if (!g.bottom) return;
      h += '<button class="x-tab" type="button" data-tab="' + g.id + '"><span class="x-tab__ic" aria-hidden="true">' + svg(g.icon, "") + '</span><span class="x-tab__lb">' + esc(g.title) + "</span></button>";
    });
    bar.innerHTML = h;
  }
  function renderHeads() {
    PAGES.forEach(function (p) {
      var scr = doc.querySelector('.x-screen[data-screen="' + p.id + '"]');
      if (!scr) return;
      var g = gById[p.group], wrap = scr.querySelector(".x-page");
      if (!wrap) return;
      var head = doc.createElement("header");
      head.className = "x-page__head";
      var hid = scr.getAttribute("data-head-id") || "h-" + p.id;
      var crumbs = '<nav class="x-crumbs" aria-label="مسیر">';
      if (g.index && !p.index) crumbs += '<a href="' + href(DEFAULT_PAGE[g.id]) + '" data-page="' + DEFAULT_PAGE[g.id] + '">' + esc(g.title) + "</a>";
      else crumbs += "<span>" + esc(g.title) + "</span>";
      if (!p.index) crumbs += svg("chev", "x-ic x-crumbs__sep") + '<span aria-current="page">' + esc(p.title) + "</span>";
      crumbs += "</nav>";
      var sib = (byGroup[p.group] || []).filter(function (q) { return !q.index; });
      var tabs = "";
      if (!g.index && sib.length > 1) {
        tabs = '<nav class="x-subnav" aria-label="صفحه‌های ' + esc(g.title) + '">';
        sib.forEach(function (q) { tabs += '<a href="' + href(q.id) + '" data-page="' + q.id + '" data-tab="' + g.id + '"' + proAttr(q) + (q.id === p.id ? ' aria-current="page"' : "") + ">" + esc(q.tab || q.title) + "</a>"; });
        tabs += "</nav>";
      }
      head.innerHTML = crumbs + '<h1 class="x-page__title" id="' + esc(hid) + '" tabindex="-1">' + esc(p.title) + "</h1>" + (p.desc && !scr.querySelector(".x-solo > p.x-help, .x-solo .x-bare > .x-fold__body > p.x-help") ? '<p class="x-page__desc">' + esc(p.desc) + "</p>" : "") + tabs;
      wrap.insertBefore(head, wrap.firstChild);
      scr.setAttribute("aria-labelledby", hid);
      if (p.wide) scr.classList.add("is-wide");
      if (p.needs) {
        var body = scr.querySelector(".x-page__body");
        var empty = doc.createElement("section");
        empty.className = "x-card x-empty x-onlynosubs";
        empty.setAttribute("aria-label", "بدون زیرنویس");
        empty.innerHTML = '<span class="x-empty__ic">' + svg("subs", "") + "</span><h3>هنوز زیرنویسی باز نیست</h3>" +
          '<p class="x-help">«' + esc(p.title) + "» روی زیرنویس فعلی کار می‌کند. در «ساخت» زیرنویس بسازید، فایل SRT وارد کنید یا یک پروژه را باز کنید.</p>" +
          '<div class="x-btns"><a class="x-primary" href="#/create" data-page="create">رفتن به ساخت</a><a class="btn x-btn" href="#/projects" data-page="projects">پروژه‌ها</a></div>';
        if (body) body.insertBefore(empty, body.firstChild);
      }
    });
    var idx = doc.getElementById("setIndex");
    if (idx) {
      var h = "", sec = "";
      PAGES.forEach(function (p) {
        if (p.group !== "set" || p.index) return;
        if (p.sec !== sec) { sec = p.sec; h += '<div class="x-setlist__label">' + esc(sec) + "</div>"; }
        h += '<a href="' + href(p.id) + '" data-page="' + p.id + '"' + proAttr(p) + '><span class="x-setlist__ic">' + svg(p.icon || "set") + '</span><span class="x-setlist__t">' + esc(p.title) + '</span><span class="x-setlist__d">' + esc(p.desc) + "</span>" + svg("chev", "x-ic x-setlist__chev") + "</a>";
      });
      idx.innerHTML = h;
    }
  }

  /* ---------- routing ---------- */
  function resolve(t) {
    if (byId[t]) return t;
    if (gById[t]) {
      if (cur && byId[cur] && byId[cur].group === t) return cur;
      return DEFAULT_PAGE[t];
    }
    return null;
  }
  function pageFromHash() {
    var m = /^#\/([a-z0-9-]+)/.exec(location.hash || "");
    return m && byId[m[1]] ? m[1] : null;
  }
  function setHash(id, push) {
    var h = href(id);
    if (location.hash === h) return;
    try {
      if (push) history.pushState({ zp: id }, "", h);
      else history.replaceState({ zp: id }, "", h);
    } catch (e) { /* sandboxed: routing still works without the address bar */ }
  }
  function apply(id, opts) {
    opts = opts || {};
    var p = byId[id], prev = cur, changed = id !== prev;
    if (hooks.allow) { var alt = hooks.allow(p); if (alt && alt !== id && byId[alt]) { id = alt; p = byId[id]; changed = id !== prev; } }
    cur = id;
    root.setAttribute("data-x-tab", p.group);
    root.setAttribute("data-x-page", id);
    [].forEach.call(doc.querySelectorAll(".x-screen"), function (s) { s.hidden = s.getAttribute("data-screen") !== id; });
    [].forEach.call(doc.querySelectorAll(".x-tab"), function (b) { if (b.getAttribute("data-tab") === p.group) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
    [].forEach.call(doc.querySelectorAll(".x-nav__group"), function (gEl) {
      var on = gEl.getAttribute("data-group") === p.group, subs = gEl.querySelector(".x-nav__subs"), item = gEl.querySelector(".x-nav__item");
      item.classList.toggle("is-active", on);
      if (subs) subs.hidden = !on;
      if (on && (!subs || p.index)) item.setAttribute("aria-current", "page"); else item.removeAttribute("aria-current");
    });
    [].forEach.call(doc.querySelectorAll(".x-nav__sub"), function (a) { if (a.getAttribute("data-page") === id) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    if (opts.hash !== false) setHash(id, !!opts.push);
    closeDrawer(true);
    var title = p.index ? "تنظیمات" : p.title;
    doc.title = title + " · زیرنویس فارسی";
    if (changed && !opts.keepScroll) { try { window.scrollTo({ top: 0, behavior: "instant" }); } catch (e) { window.scrollTo(0, 0); } }
    if (changed && opts.focus) { var h1 = doc.querySelector('.x-screen[data-screen="' + id + '"] .x-page__title'); if (h1) try { h1.focus({ preventScroll: true }); } catch (e) { zfQuiet(e); } }
    if (hooks.onPage) hooks.onPage(id, p.group, changed, prev);
    try { doc.dispatchEvent(new CustomEvent("zf:page", { detail: { page: id, group: p.group, changed: changed } })); } catch (e) { zfQuiet(e); }
    return id;
  }
  function go(t, opts) {
    var id = resolve(t);
    if (!id) id = DEFAULT_PAGE.make;
    return apply(id, opts);
  }

  /* ---------- drawer (mobile, tablet) ---------- */
  var lastFocus = null;
  function isDrawerMode() { return !window.matchMedia || !matchMedia("(min-width: 1024px)").matches; }
  function openDrawer() {
    var side = doc.getElementById("sideNav"), scrim = doc.getElementById("navScrim"), btn = doc.getElementById("navOpen");
    if (!side || !isDrawerMode()) return;
    lastFocus = doc.activeElement;
    side.classList.add("is-open"); side.setAttribute("aria-modal", "true"); side.setAttribute("role", "dialog");
    if (scrim) { scrim.hidden = false; requestAnimationFrame(function () { scrim.classList.add("is-open"); }); }
    if (btn) btn.setAttribute("aria-expanded", "true");
    var f = side.querySelector('[aria-current="page"]') || side.querySelector("a, button");
    if (f) setTimeout(function () { try { f.focus({ preventScroll: false }); } catch (e) { zfQuiet(e); } }, 60);
  }
  function closeDrawer(silent) {
    var side = doc.getElementById("sideNav"), scrim = doc.getElementById("navScrim"), btn = doc.getElementById("navOpen");
    if (!side || !side.classList.contains("is-open")) return;
    side.classList.remove("is-open"); side.removeAttribute("aria-modal"); side.removeAttribute("role");
    if (scrim) { scrim.classList.remove("is-open"); setTimeout(function () { if (!scrim.classList.contains("is-open")) scrim.hidden = true; }, 220); }
    if (btn) btn.setAttribute("aria-expanded", "false");
    if (!silent && lastFocus && lastFocus.focus) try { lastFocus.focus(); } catch (e) { zfQuiet(e); }
  }

  /* ---------- confirmation dialog (replaces window.confirm) ---------- */
  function uiConfirm(msg, o) {
    o = o || {};
    return new Promise(function (resolve) {
      var d = doc.createElement("dialog");
      d.className = "x-dlg";
      d.setAttribute("aria-labelledby", "uiConfTitle");
      d.innerHTML = '<h3 id="uiConfTitle">' + esc(o.title || "تأیید") + '</h3><p class="x-dlg__msg"></p><div class="x-dlg__acts"><button class="btn x-btn" type="button" data-v="0"></button><button class="x-primary' + (o.danger ? " is-danger" : "") + '" type="button" data-v="1"></button></div>';
      d.querySelector(".x-dlg__msg").textContent = msg;
      d.querySelector('[data-v="0"]').textContent = o.cancel || "انصراف";
      d.querySelector('[data-v="1"]').textContent = o.ok || "تأیید";
      var done = false;
      function fin(v) { if (done) return; done = true; try { d.close(); } catch (e) { zfQuiet(e); } d.remove(); resolve(v); }
      d.addEventListener("click", function (e) {
        var b = e.target.closest ? e.target.closest("[data-v]") : null;
        if (b) fin(b.getAttribute("data-v") === "1");
        else if (e.target === d) fin(false);
      });
      d.addEventListener("cancel", function (e) { e.preventDefault(); fin(false); });
      doc.body.appendChild(d);
      try { d.showModal(); } catch (e) { fin(window.confirm(msg)); return; }
      setTimeout(function () { var b = d.querySelector('[data-v="1"]'); if (b) b.focus(); }, 30);
    });
  }

  /* ---------- small component behaviours ---------- */
  function labelTables(scope) {
    [].forEach.call((scope || doc).querySelectorAll(".table-wrap table"), function (t) {
      var names = [].map.call(t.querySelectorAll("thead th"), function (th) { return th.textContent.trim(); });
      [].forEach.call(t.querySelectorAll("tbody tr"), function (tr) {
        [].forEach.call(tr.children, function (c, i) { if (names[i] && !c.hasAttribute("data-label")) c.setAttribute("data-label", names[i]); });
      });
    });
  }
  function dialogs() {
    /* a tap on the dimmed backdrop closes a dialog; Esc already does */
    doc.addEventListener("click", function (e) {
      var d = e.target;
      if (d && d.tagName === "DIALOG" && d.classList.contains("x-dlg") && d.open) {
        var r = d.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close();
      }
    });
  }

  function init(h) {
    hooks = h || {};
    renderSide(); renderBottom(); renderHeads();
    labelTables();
    if (window.MutationObserver) {
      var pend = false;
      new MutationObserver(function () { if (pend) return; pend = true; requestAnimationFrame(function () { pend = false; labelTables(); }); }).observe(doc.body, { childList: true, subtree: true });
    }
    dialogs();
    doc.addEventListener("click", function (e) {
      if (e.defaultPrevented || e.button > 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var a = e.target && e.target.closest ? e.target.closest("[data-page], .x-tab, [data-go]") : null;
      if (!a) return;
      var t = a.getAttribute("data-page") || a.getAttribute("data-go") || a.getAttribute("data-tab");
      if (!t || !resolve(t)) return;
      if (a.tagName === "A") e.preventDefault();
      /* a bottom-nav tap on the group you are in returns to the group's first page */
      if (a.classList.contains("x-tab") && cur && byId[cur].group === t && cur !== DEFAULT_PAGE[t]) t = DEFAULT_PAGE[t];
      go(t, { push: true, focus: a.closest(".x-side") != null });
    });
    var openBtn = doc.getElementById("navOpen"), closeBtn = doc.getElementById("navClose"), scrim = doc.getElementById("navScrim");
    if (openBtn) openBtn.addEventListener("click", openDrawer);
    if (closeBtn) closeBtn.addEventListener("click", function () { closeDrawer(); });
    if (scrim) scrim.addEventListener("click", function () { closeDrawer(); });
    doc.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      var side = doc.getElementById("sideNav");
      if (side && side.classList.contains("is-open")) { e.preventDefault(); closeDrawer(); }
    });
    window.addEventListener("resize", function () { if (!isDrawerMode()) closeDrawer(true); });
    window.addEventListener("popstate", function () { var id = pageFromHash(); if (id && id !== cur) apply(id, { hash: false }); });
    window.addEventListener("hashchange", function () { var id = pageFromHash(); if (id && id !== cur) apply(id, { hash: false }); });

    /* scrolling to an element on another page of the same group opens that page first
       (before the split, that element sat in the same tab and the scroll reached it) */
    var sIV = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function () {
      try {
        var scr = this.closest ? this.closest(".x-screen") : null;
        if (scr && scr.hidden && cur) {
          var pid = scr.getAttribute("data-screen"), p = byId[pid];
          if (p && p.group === byId[cur].group) apply(pid, { keepScroll: true });
        }
      } catch (e) { zfQuiet(e); }
      return sIV.apply(this, arguments);
    };
    ready = true;
    return pageFromHash();
  }

  window.ZUI = {
    init: init, go: go, current: function () { return cur; }, group: function () { return cur ? byId[cur].group : null; },
    pages: PAGES, groups: GROUPS, defaults: DEFAULT_PAGE, confirm: uiConfirm, openDrawer: openDrawer, closeDrawer: closeDrawer, icon: svg,
    ready: function () { return ready; }
  };
  window.uiConfirm = uiConfirm;
})();
