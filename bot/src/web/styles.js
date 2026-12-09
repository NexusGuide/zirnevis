/* The panel's design system as one stylesheet, served from /admin/static/panel.css (CSP: style-src 'self', so no inline
   styles anywhere). Tokens first (light, dark, and dark by the OS unless the owner picked a theme), then base, layout
   (sidebar, top bar, bottom bar on phones), and the shared components views.js renders. Breakpoints: ≤1024px the sidebar
   becomes an off-canvas drawer; ≤760px tables turn into cards and a bottom bar holds the main sections. */
"use strict";

const DARK = `
  --bg:#0a0e17;--bg-grad:#0d1322;--surface:#111827;--surface-2:#161f31;--surface-3:#1c273c;--border:#222d42;--border-2:#2c3953;
  --text:#e7ebf3;--text-2:#b2bccd;--muted:#8090aa;--primary:#8b93ff;--primary-strong:#a5abff;--primary-ink:#0b0e1d;--primary-soft:rgba(139,147,255,.14);
  --success:#34d399;--success-soft:rgba(52,211,153,.13);--warning:#fbbf24;--warning-soft:rgba(251,191,36,.13);--danger:#f87171;--danger-soft:rgba(248,113,113,.13);
  --info:#38bdf8;--info-soft:rgba(56,189,248,.13);--chart-2:#f472b6;
  --shadow-sm:0 1px 2px rgba(0,0,0,.4);--shadow:0 1px 3px rgba(0,0,0,.35),0 8px 24px -12px rgba(0,0,0,.6);--shadow-lg:0 24px 60px -12px rgba(0,0,0,.7);
  --scrim:rgba(3,6,14,.62);--code-bg:#0c1220;color-scheme:dark;`;

const CSS = `
@font-face{font-family:"Vazirmatn";src:url(/admin/static/vazirmatn.woff2) format("woff2");font-weight:100 900;font-style:normal;font-display:swap}
:root{
  --font:"Vazirmatn",system-ui,-apple-system,"Segoe UI",Tahoma,"Noto Sans Arabic",sans-serif;
  --mono:ui-monospace,"SFMono-Regular","Cascadia Code",Menlo,Consolas,monospace;
  --fs-xs:12px;--fs-sm:13px;--fs-md:14px;--fs-lg:16px;--fs-xl:18px;--fs-2xl:22px;--fs-3xl:28px;
  --sp-1:4px;--sp-2:8px;--sp-3:12px;--sp-4:16px;--sp-5:20px;--sp-6:24px;--sp-8:32px;--sp-10:40px;
  --r-sm:8px;--r:12px;--r-lg:16px;--r-xl:20px;--r-full:999px;
  --sidebar:272px;--topbar:64px;--ease:cubic-bezier(.2,.7,.2,1);
  --bg:#f5f6fa;--bg-grad:#eef0f8;--surface:#fff;--surface-2:#f7f8fb;--surface-3:#eef0f5;--border:#e5e8ef;--border-2:#d6dae4;
  --text:#101828;--text-2:#475467;--muted:#6b778c;--primary:#4f46e5;--primary-strong:#4338ca;--primary-ink:#fff;--primary-soft:rgba(79,70,229,.09);
  --success:#059669;--success-soft:rgba(5,150,105,.1);--warning:#b45309;--warning-soft:rgba(217,119,6,.11);--danger:#dc2626;--danger-soft:rgba(220,38,38,.09);
  --info:#0369a1;--info-soft:rgba(2,132,199,.1);--chart-2:#db2777;
  --shadow-sm:0 1px 2px rgba(16,24,40,.05);--shadow:0 1px 2px rgba(16,24,40,.04),0 4px 16px -6px rgba(16,24,40,.08);--shadow-lg:0 24px 48px -12px rgba(16,24,40,.22);
  --scrim:rgba(16,24,40,.42);--code-bg:#f3f4f8;color-scheme:light;
}
[data-theme=dark]{${DARK}}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){${DARK}}}

*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;font:400 var(--fs-md)/1.75 var(--font);color:var(--text);background:var(--bg);min-height:100vh;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
a{color:var(--primary);text-decoration:none}a:hover{color:var(--primary-strong);text-decoration:underline;text-underline-offset:3px}
h1,h2,h3,h4{margin:0;font-weight:700;line-height:1.45;color:var(--text)}
p{margin:0 0 var(--sp-3)}p:last-child{margin-bottom:0}
code,kbd,pre,.mono{font-family:var(--mono);font-size:.92em}
.mono{direction:ltr;unicode-bidi:isolate;word-break:break-all}
.ltr{direction:ltr;unicode-bidi:isolate}
.sprite{position:absolute;width:0;height:0;overflow:hidden}
.ic{width:18px;height:18px;flex:none;vertical-align:middle}
.ic-sm{width:15px;height:15px}.ic-lg{width:22px;height:22px}
.sr{position:absolute!important;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
:focus-visible{outline:2px solid var(--primary);outline-offset:2px;border-radius:6px}
::selection{background:var(--primary-soft)}

/* ---------- shell ---------- */
.app{display:flex;min-height:100vh}
.sidebar{position:fixed;inset-block:0;inset-inline-start:0;width:var(--sidebar);display:flex;flex-direction:column;background:var(--surface);border-inline-end:1px solid var(--border);z-index:60;transition:transform .28s var(--ease)}
.brand{display:flex;align-items:center;gap:var(--sp-3);padding:var(--sp-5) var(--sp-5) var(--sp-4);color:var(--text)}
.brand:hover{text-decoration:none;color:var(--text)}
.brand-mark{display:grid;place-items:center;width:38px;height:38px;border-radius:11px;background:linear-gradient(140deg,var(--primary),var(--chart-2));color:#fff;box-shadow:0 6px 16px -6px var(--primary)}
.brand-mark .ic{width:21px;height:21px}
.brand-name{font-weight:800;font-size:var(--fs-lg);line-height:1.3}.brand-sub{display:block;font-size:var(--fs-xs);color:var(--muted);font-weight:500}
.side-nav{flex:1;overflow-y:auto;padding:var(--sp-2) var(--sp-3) var(--sp-4);scrollbar-width:thin}
.nav-group{margin-top:var(--sp-4)}
.nav-label{padding:0 var(--sp-3);margin-bottom:var(--sp-1);font-size:11.5px;font-weight:700;color:var(--muted);letter-spacing:.2px}
.nav-item{display:flex;align-items:center;gap:var(--sp-3);padding:8px var(--sp-3);margin:2px 0;border-radius:var(--r-sm);color:var(--text-2);font-weight:500;font-size:var(--fs-md);transition:background .15s,color .15s}
.nav-item:hover{background:var(--surface-3);color:var(--text);text-decoration:none}
.nav-item.on{background:var(--primary-soft);color:var(--primary);font-weight:700}
.nav-item .ic{color:var(--muted)}.nav-item.on .ic{color:var(--primary)}
.nav-item .count{margin-inline-start:auto;font-size:11px;font-weight:700;padding:0 7px;border-radius:var(--r-full);background:var(--danger-soft);color:var(--danger)}
.side-foot{padding:var(--sp-3);border-top:1px solid var(--border);display:flex;align-items:center;gap:var(--sp-2)}
.me{display:flex;align-items:center;gap:var(--sp-2);flex:1;min-width:0}
.avatar{display:grid;place-items:center;width:34px;height:34px;flex:none;border-radius:50%;background:var(--surface-3);color:var(--text-2);font-weight:700;font-size:var(--fs-sm)}
.me-name{font-weight:600;font-size:var(--fs-sm);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.me-role{display:block;font-size:11.5px;color:var(--muted);font-weight:400}
.main{flex:1;min-width:0;margin-inline-start:var(--sidebar);display:flex;flex-direction:column}
.topbar{position:sticky;top:0;z-index:40;height:var(--topbar);display:flex;align-items:center;gap:var(--sp-3);padding:0 var(--sp-8);background:color-mix(in srgb,var(--bg) 82%,transparent);backdrop-filter:saturate(1.4) blur(12px);border-bottom:1px solid transparent}
.crumbs{display:flex;align-items:center;gap:6px;font-size:var(--fs-sm);color:var(--muted);min-width:0;white-space:nowrap;overflow:hidden}
.crumbs a{color:var(--muted)}.crumbs b{color:var(--text);font-weight:600;overflow:hidden;text-overflow:ellipsis}
.crumbs .ic{width:14px;height:14px}
.top-actions{margin-inline-start:auto;display:flex;align-items:center;gap:var(--sp-2)}
.status-pill{display:inline-flex;align-items:center;gap:7px;padding:5px 12px;border-radius:var(--r-full);background:var(--surface);border:1px solid var(--border);font-size:var(--fs-sm);font-weight:600;color:var(--text-2);white-space:nowrap}
.status-pill:hover{text-decoration:none;border-color:var(--border-2);color:var(--text)}
.dot{width:8px;height:8px;border-radius:50%;background:var(--muted);flex:none}
.dot.good{background:var(--success);box-shadow:0 0 0 3px var(--success-soft)}.dot.warn{background:var(--warning);box-shadow:0 0 0 3px var(--warning-soft)}.dot.bad{background:var(--danger);box-shadow:0 0 0 3px var(--danger-soft)}
.content{width:100%;max-width:1240px;margin:0 auto;padding:var(--sp-6) var(--sp-8) 72px}
.btn.menu-btn{display:none}
.nav-toggle{position:absolute;opacity:0;pointer-events:none}
.scrim{display:none}
.bottom-nav{display:none}

/* ---------- page header ---------- */
.page-head{display:flex;align-items:flex-end;justify-content:space-between;gap:var(--sp-4);flex-wrap:wrap;margin-bottom:var(--sp-6)}
.page-head h1{font-size:var(--fs-3xl);font-weight:800;letter-spacing:-.3px;line-height:1.3}
.page-desc{color:var(--text-2);margin:6px 0 0;max-width:720px}
.page-actions{display:flex;gap:var(--sp-2);flex-wrap:wrap}
.tabs{display:flex;gap:4px;border-bottom:1px solid var(--border);margin:-8px 0 var(--sp-6);overflow-x:auto;scrollbar-width:none}
.tabs::-webkit-scrollbar{display:none}
.tab{display:inline-flex;align-items:center;gap:6px;padding:10px 14px;color:var(--text-2);font-weight:600;font-size:var(--fs-md);border-bottom:2px solid transparent;margin-bottom:-1px;white-space:nowrap}
.tab:hover{color:var(--text);text-decoration:none}.tab.on{color:var(--primary);border-color:var(--primary)}

/* ---------- cards ---------- */
.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--r-lg);box-shadow:var(--shadow);margin-bottom:var(--sp-5);scroll-margin-top:84px}
.card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:var(--sp-3);padding:var(--sp-5) var(--sp-6) 0}
.card-head h2{font-size:var(--fs-lg);display:flex;align-items:center;gap:var(--sp-2)}
.card-head h2 .ic{color:var(--muted)}
.card-desc{color:var(--muted);font-size:var(--fs-sm);margin:2px 0 0}
.card-body{padding:var(--sp-5) var(--sp-6) var(--sp-6)}
.card-body.flush{padding:var(--sp-3) 0 var(--sp-2)}
.card-body.pt-0{padding-top:0;padding-bottom:0}
.card-foot{display:flex;align-items:center;justify-content:flex-end;gap:var(--sp-3);flex-wrap:wrap;padding:var(--sp-4) var(--sp-6);border-top:1px solid var(--border);background:var(--surface-2);border-radius:0 0 var(--r-lg) var(--r-lg)}
.card-foot .hint{margin-inline-end:auto;color:var(--muted);font-size:var(--fs-sm)}
.card-link{font-size:var(--fs-sm);font-weight:600;white-space:nowrap;display:inline-flex;align-items:center;gap:4px}
.grid{display:grid;gap:var(--sp-5)}
.g2{grid-template-columns:repeat(2,minmax(0,1fr))}.g3{grid-template-columns:repeat(3,minmax(0,1fr))}.g4{grid-template-columns:repeat(4,minmax(0,1fr))}
.g-main{grid-template-columns:minmax(0,1.65fr) minmax(0,1fr)}
.grid>.card{margin-bottom:0}
.content>.grid,.content>form>.grid{margin-bottom:var(--sp-5)}
.stack>*+*{margin-top:var(--sp-5)}
.section-title{font-size:var(--fs-sm);font-weight:700;color:var(--muted);margin:var(--sp-8) 0 var(--sp-3)}

/* ---------- stat cards ---------- */
.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--sp-4);margin-bottom:var(--sp-5)}
.stat{position:relative;background:var(--surface);border:1px solid var(--border);border-radius:var(--r-lg);padding:var(--sp-5);box-shadow:var(--shadow);overflow:hidden}
a.stat{color:inherit;display:block;transition:border-color .15s,transform .15s}a.stat:hover{text-decoration:none;border-color:var(--border-2);transform:translateY(-1px)}
.stat-top{display:flex;align-items:center;justify-content:space-between;gap:var(--sp-2);color:var(--text-2);font-size:var(--fs-sm);font-weight:600}
.stat-ic{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:var(--primary-soft);color:var(--primary)}
.stat-ic.good{background:var(--success-soft);color:var(--success)}.stat-ic.warn{background:var(--warning-soft);color:var(--warning)}.stat-ic.bad{background:var(--danger-soft);color:var(--danger)}.stat-ic.info{background:var(--info-soft);color:var(--info)}
.stat-val{font-size:26px;font-weight:800;letter-spacing:-.4px;margin-top:var(--sp-2);line-height:1.35}
.stat-val small{font-size:var(--fs-sm);font-weight:600;color:var(--muted);margin-inline-start:6px;display:inline-block}
.stat-sub{font-size:var(--fs-sm);color:var(--muted);margin-top:2px}
.stat-sub .up{color:var(--success);font-weight:700}.stat-sub .down{color:var(--danger);font-weight:700}

/* ---------- buttons ---------- */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:40px;padding:0 16px;border-radius:10px;border:1px solid transparent;font:inherit;font-weight:600;font-size:var(--fs-md);line-height:1;cursor:pointer;white-space:nowrap;text-decoration:none;transition:background .15s,border-color .15s,color .15s,box-shadow .15s,transform .05s;user-select:none;list-style:none}
.btn:hover{text-decoration:none}.btn:active{transform:translateY(1px)}
.btn .ic{width:17px;height:17px}
.btn-primary{background:var(--primary);color:var(--primary-ink);box-shadow:0 1px 2px rgba(16,24,40,.08),inset 0 1px 0 rgba(255,255,255,.12)}
.btn-primary:hover{background:var(--primary-strong);color:var(--primary-ink)}
.btn-secondary{background:var(--surface);color:var(--text);border-color:var(--border-2);box-shadow:var(--shadow-sm)}
.btn-secondary:hover{background:var(--surface-2);color:var(--text)}
.btn-ghost{background:transparent;color:var(--text-2)}.btn-ghost:hover{background:var(--surface-3);color:var(--text)}
.btn-danger{background:var(--danger);color:#fff}.btn-danger:hover{filter:brightness(.93);color:#fff}
.btn-danger-soft{background:var(--danger-soft);color:var(--danger)}.btn-danger-soft:hover{background:var(--danger);color:#fff}
.btn-success-soft{background:var(--success-soft);color:var(--success)}.btn-success-soft:hover{background:var(--success);color:#fff}
.btn-sm{height:32px;padding:0 12px;font-size:var(--fs-sm);border-radius:8px}.btn-sm .ic{width:15px;height:15px}
.btn-lg{height:46px;padding:0 22px;font-size:var(--fs-lg)}
.btn-icon{width:40px;padding:0}.btn-icon.btn-sm{width:32px}
.btn-block{width:100%}
.btn[disabled],.btn.is-loading{opacity:.65;pointer-events:none}
.btn.is-loading::after{content:"";width:14px;height:14px;border:2px solid currentColor;border-inline-end-color:transparent;border-radius:50%;animation:spin .7s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
.btn-row{display:flex;gap:var(--sp-2);flex-wrap:wrap;align-items:center}
.inline{display:inline}

/* ---------- forms ---------- */
.form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--sp-5) var(--sp-5)}
.form-grid .full{grid-column:1/-1}
.field{min-width:0}
.field>label,.label{display:block;font-weight:600;font-size:var(--fs-md);margin-bottom:6px;color:var(--text)}
.field .req{color:var(--danger);margin-inline-start:2px}
.input,.select,.textarea{display:block;width:100%;height:42px;padding:0 14px;border-radius:10px;border:1px solid var(--border-2);background:var(--surface);color:var(--text);font:inherit;font-size:var(--fs-md);transition:border-color .15s,box-shadow .15s;box-shadow:var(--shadow-sm)}
.textarea{height:auto;min-height:110px;padding:10px 14px;line-height:1.8;resize:vertical}
.textarea.code{font-family:var(--mono);font-size:13px}
.select{appearance:none;padding-inline-end:38px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%2394a3b8' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");background-position:left 12px center;background-size:16px;background-repeat:no-repeat;cursor:pointer}
.input:hover,.select:hover,.textarea:hover{border-color:var(--muted)}
.input:focus,.select:focus,.textarea:focus{outline:0;border-color:var(--primary);box-shadow:0 0 0 4px var(--primary-soft)}
.input::placeholder,.textarea::placeholder{color:var(--muted);opacity:.75}
.input[dir=ltr],.textarea[dir=ltr]{text-align:left}
.input-wrap{position:relative;display:flex;align-items:stretch}
.input-wrap .input{flex:1}
.input-wrap.has-suffix .input{border-start-end-radius:0;border-end-end-radius:0}
.suffix{display:flex;align-items:center;padding:0 12px;border:1px solid var(--border-2);border-inline-start:0;border-start-end-radius:10px;border-end-end-radius:10px;background:var(--surface-2);color:var(--muted);font-size:var(--fs-sm);white-space:nowrap}
.input-ic{position:absolute;inset-inline-start:12px;top:50%;transform:translateY(-50%);color:var(--muted);pointer-events:none}
.input-ic+.input{padding-inline-start:38px}
.help{color:var(--muted);font-size:var(--fs-sm);margin:6px 0 0;line-height:1.75}
.help code{background:var(--surface-3);padding:1px 6px;border-radius:6px}
.field.invalid .input,.field.invalid .textarea{border-color:var(--danger)}
.check{display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-size:var(--fs-sm);color:var(--text-2);user-select:none}
.check input{width:17px;height:17px;accent-color:var(--primary);margin:0}
.check.danger{color:var(--danger)}
/* switch: a hidden «off» input before the checkbox, so an unchecked box still posts a value */
.switch-row{display:flex;align-items:flex-start;justify-content:space-between;gap:var(--sp-4);padding:var(--sp-4);border:1px solid var(--border);border-radius:var(--r);background:var(--surface-2)}
.switch-row .t{font-weight:600}.switch-row .help{margin-top:2px}
.switch{position:relative;flex:none;width:44px;height:26px;margin-top:2px}
.switch input{position:absolute;inset:0;opacity:0;margin:0;cursor:pointer;z-index:1}
.switch span{position:absolute;inset:0;border-radius:var(--r-full);background:var(--border-2);transition:background .2s}
.switch span::after{content:"";position:absolute;top:3px;inset-inline-start:3px;width:20px;height:20px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .2s var(--ease)}
.switch input:checked+span{background:var(--primary)}
.switch input:checked+span::after{transform:translateX(-18px)}
[dir=ltr] .switch input:checked+span::after{transform:translateX(18px)}
.switch input:focus-visible+span{outline:2px solid var(--primary);outline-offset:2px}
.segmented{display:inline-flex;padding:3px;border-radius:11px;background:var(--surface-3);gap:2px;flex-wrap:wrap}
.segmented label{position:relative;cursor:pointer}
.segmented input{position:absolute;opacity:0}
.segmented span{display:block;padding:7px 14px;border-radius:8px;font-size:var(--fs-sm);font-weight:600;color:var(--text-2)}
.segmented input:checked+span{background:var(--surface);color:var(--text);box-shadow:var(--shadow-sm)}
.segmented input:focus-visible+span{outline:2px solid var(--primary)}
.fieldset{border:0;padding:0;margin:0}
.save-bar{position:sticky;bottom:0;z-index:20;display:flex;align-items:center;justify-content:flex-end;gap:var(--sp-3);padding:var(--sp-3) var(--sp-4);margin-top:var(--sp-5);background:color-mix(in srgb,var(--surface) 92%,transparent);backdrop-filter:blur(10px);border:1px solid var(--border);border-radius:var(--r-lg);box-shadow:var(--shadow-lg)}
.save-bar .hint{margin-inline-end:auto;color:var(--muted);font-size:var(--fs-sm)}

/* ---------- search / filter bar ---------- */
.toolbar{display:flex;flex-wrap:wrap;gap:var(--sp-2);align-items:center;padding:var(--sp-4) var(--sp-6);border-bottom:1px solid var(--border)}
.toolbar .search{flex:1 1 240px;min-width:0}
.toolbar .select{width:auto;min-width:150px}
.chips{display:flex;gap:6px;flex-wrap:wrap}
.chip{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;border-radius:var(--r-full);border:1px solid var(--border-2);background:var(--surface);color:var(--text-2);font-size:var(--fs-sm);font-weight:600}
.chip:hover{text-decoration:none;color:var(--text);border-color:var(--muted)}
.chip.on{background:var(--text);border-color:var(--text);color:var(--surface)}
.chip .n{font-weight:700;opacity:.7}

/* ---------- tables ---------- */
.table-wrap{overflow-x:auto}
.table{width:100%;border-collapse:collapse;font-size:var(--fs-md)}
.table th{padding:10px var(--sp-4);text-align:start;font-size:var(--fs-xs);font-weight:700;color:var(--muted);background:var(--surface-2);border-bottom:1px solid var(--border);white-space:nowrap}
.table th:first-child,.table td:first-child{padding-inline-start:var(--sp-6)}.table th:last-child,.table td:last-child{padding-inline-end:var(--sp-6)}
.table td{padding:12px var(--sp-4);border-bottom:1px solid var(--border);vertical-align:middle;white-space:nowrap}
.table td.primary,.table td.wrap{white-space:normal}
.table .mono{word-break:normal}
.table tbody tr{transition:background .12s}.table tbody tr:hover{background:var(--surface-2)}
.table tbody tr:last-child td{border-bottom:0}
.table .num{font-variant-numeric:tabular-nums;white-space:nowrap}
.table .act{text-align:end;white-space:nowrap}
.table .act>*{vertical-align:middle}
.table .act .btn-row{justify-content:flex-end;flex-wrap:nowrap}
.cell-user{display:flex;white-space:nowrap;align-items:center;gap:var(--sp-3);min-width:0}
.cell-user .avatar{width:32px;height:32px;font-size:12px}
.cell-title{font-weight:600;color:var(--text);display:block;line-height:1.5}
.cell-sub{color:var(--muted);font-size:var(--fs-xs);display:block}
.cell-err{color:var(--danger);font-size:var(--fs-xs);display:block;max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pager{display:flex;align-items:center;justify-content:space-between;gap:var(--sp-3);padding:var(--sp-3) var(--sp-6);border-top:1px solid var(--border);font-size:var(--fs-sm);color:var(--muted);flex-wrap:wrap}
.pager .btn-row{gap:6px}

/* ---------- badges ---------- */
.badge{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border-radius:var(--r-full);font-size:12px;font-weight:700;white-space:nowrap;background:var(--surface-3);color:var(--text-2);vertical-align:middle}
.badge::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor;opacity:.85}
.badge.plain::before{display:none}
.badge.good{background:var(--success-soft);color:var(--success)}.badge.warn{background:var(--warning-soft);color:var(--warning)}
.badge.bad{background:var(--danger-soft);color:var(--danger)}.badge.info{background:var(--info-soft);color:var(--info)}.badge.brand{background:var(--primary-soft);color:var(--primary)}

/* ---------- alerts and toasts ---------- */
.alert{display:flex;gap:var(--sp-3);align-items:flex-start;padding:var(--sp-4);border-radius:var(--r);border:1px solid;margin-bottom:var(--sp-5);font-size:var(--fs-md)}
.alert>.ic{margin-top:3px}
.alert .a-body{flex:1;min-width:0}.alert .a-title{font-weight:700;display:block}
.alert.info{background:var(--info-soft);border-color:color-mix(in srgb,var(--info) 30%,transparent);color:var(--text)}.alert.info>.ic{color:var(--info)}
.alert.good{background:var(--success-soft);border-color:color-mix(in srgb,var(--success) 30%,transparent)}.alert.good>.ic{color:var(--success)}
.alert.warn{background:var(--warning-soft);border-color:color-mix(in srgb,var(--warning) 35%,transparent)}.alert.warn>.ic{color:var(--warning)}
.alert.bad{background:var(--danger-soft);border-color:color-mix(in srgb,var(--danger) 30%,transparent)}.alert.bad>.ic{color:var(--danger)}
.alert.compact{padding:10px 14px;margin:0 0 var(--sp-3)}
.toasts{position:fixed;z-index:200;top:76px;inset-inline-end:var(--sp-6);display:flex;flex-direction:column;gap:var(--sp-2);width:min(380px,calc(100vw - 32px));pointer-events:none}
.toast{pointer-events:auto;display:flex;gap:var(--sp-3);align-items:flex-start;padding:14px 16px;border-radius:var(--r);background:var(--surface);border:1px solid var(--border);box-shadow:var(--shadow-lg);animation:toast-in .35s var(--ease),toast-out .4s ease 7s forwards}
.toast .ic{color:var(--success);margin-top:3px}.toast.bad .ic{color:var(--danger)}
.toast .t{flex:1;font-weight:600}
.toast-x{border:0;background:none;color:var(--muted);cursor:pointer;padding:2px;border-radius:6px;display:grid}
.toast-x:hover{color:var(--text);background:var(--surface-3)}
@keyframes toast-in{from{opacity:0;transform:translateY(-8px) scale(.98)}}
@keyframes toast-out{to{opacity:0;transform:translateY(-6px);visibility:hidden}}

/* ---------- confirm dialog: <details> as a modal, works without JavaScript (the backdrop is the summary) ---------- */
.confirm{display:inline-block}
.confirm>summary{list-style:none}.confirm>summary::-webkit-details-marker{display:none}
.confirm[open]>summary::before{content:"";position:fixed;inset:0;z-index:150;background:var(--scrim);backdrop-filter:blur(3px);cursor:default;animation:fade .2s}
.modal{position:fixed;z-index:151;inset-inline:0;top:50%;margin:0 auto;transform:translateY(-50%);width:min(440px,calc(100vw - 32px));background:var(--surface);border:1px solid var(--border);border-radius:var(--r-xl);box-shadow:var(--shadow-lg);padding:var(--sp-6);text-align:start;white-space:normal;animation:pop .22s var(--ease);font-size:var(--fs-md);color:var(--text)}
.modal-ic{display:grid;place-items:center;width:44px;height:44px;border-radius:12px;background:var(--danger-soft);color:var(--danger);margin-bottom:var(--sp-4)}
.modal-ic.brand{background:var(--primary-soft);color:var(--primary)}
.modal h3{font-size:var(--fs-xl);margin-bottom:6px}
.modal p{color:var(--text-2)}
.modal-actions{display:flex;gap:var(--sp-2);justify-content:flex-end;margin-top:var(--sp-6);flex-wrap:wrap}
.modal-actions form{display:contents}
@keyframes fade{from{opacity:0}}@keyframes pop{from{opacity:0;transform:translateY(-46%) scale(.97)}}

/* ---------- lists, key-values, misc ---------- */
.kv{display:grid;grid-template-columns:auto 1fr;gap:10px var(--sp-5);margin:0}
.kv dt{color:var(--muted);font-size:var(--fs-sm)}.kv dd{margin:0;font-weight:600;min-width:0;text-align:end}
.list{list-style:none;margin:0;padding:0}
.list>li{display:flex;align-items:center;gap:var(--sp-3);padding:12px var(--sp-6);border-bottom:1px solid var(--border)}
.list>li:last-child{border-bottom:0}
.list .grow{flex:1;min-width:0}
.list .meta{color:var(--muted);font-size:var(--fs-xs);white-space:nowrap}
.status-list>li{padding:12px var(--sp-6)}
.status-list .lbl{display:flex;align-items:center;gap:var(--sp-3);flex:1;font-weight:500}
.status-list .lbl .ic{color:var(--muted)}
.empty{text-align:center;padding:var(--sp-10) var(--sp-6);color:var(--muted)}
.empty-ic{display:inline-grid;place-items:center;width:52px;height:52px;border-radius:16px;background:var(--surface-3);color:var(--muted);margin-bottom:var(--sp-3)}
.empty-ic .ic{width:24px;height:24px}
.empty h3{font-size:var(--fs-lg);color:var(--text);margin-bottom:4px}.empty p{max-width:420px;margin:0 auto}
.empty .btn{margin-top:var(--sp-4)}
.code{position:relative;background:var(--code-bg);border:1px solid var(--border);border-radius:var(--r);padding:12px 14px;margin:0;font-family:var(--mono);font-size:13px;line-height:1.7;white-space:pre-wrap;word-break:break-all;direction:ltr;text-align:left}
.code-row{display:flex;gap:var(--sp-2);align-items:stretch}.code-row .code{flex:1;min-width:0}
.copy-btn{display:none}.js .copy-btn{display:inline-flex}
.steps{list-style:none;margin:0;padding:0;counter-reset:s}
.steps>li{display:flex;gap:var(--sp-4);align-items:flex-start;padding:var(--sp-4) var(--sp-6);border-bottom:1px solid var(--border)}
.steps>li:last-child{border-bottom:0}
.step-n{display:grid;place-items:center;width:30px;height:30px;flex:none;border-radius:50%;border:2px solid var(--border-2);color:var(--muted);font-weight:800;font-size:var(--fs-sm)}
.steps .done .step-n{background:var(--success);border-color:var(--success);color:#fff}
.steps .grow{flex:1;min-width:0}.steps .t{font-weight:700;display:block}.steps .d{color:var(--muted);font-size:var(--fs-sm)}
.progress{height:8px;border-radius:var(--r-full);background:var(--surface-3);overflow:hidden}
.progress>i{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,var(--primary),var(--chart-2))}
progress.bar{appearance:none;width:100%;height:8px;border:0;border-radius:var(--r-full);background:var(--surface-3);overflow:hidden;display:block}
progress.bar::-webkit-progress-bar{background:var(--surface-3);border-radius:var(--r-full)}
progress.bar::-webkit-progress-value{background:var(--primary);border-radius:var(--r-full)}
progress.bar::-moz-progress-bar{background:var(--primary);border-radius:var(--r-full)}
progress.bar.warn::-webkit-progress-value{background:var(--warning)}progress.bar.bad::-webkit-progress-value{background:var(--danger)}
progress.bar.warn::-moz-progress-bar{background:var(--warning)}progress.bar.bad::-moz-progress-bar{background:var(--danger)}
.muted{color:var(--muted)}.small{font-size:var(--fs-sm)}.strong{font-weight:700}.nowrap{white-space:nowrap}
.good-t{color:var(--success)}.bad-t{color:var(--danger)}.warn-t{color:var(--warning)}
.mt-0{margin-top:0}.mt-2{margin-top:var(--sp-2)}.mt-4{margin-top:var(--sp-4)}.mb-0{margin-bottom:0}.mb-4{margin-bottom:var(--sp-4)}
.divider{border:0;border-top:1px solid var(--border);margin:var(--sp-5) 0}
.qr{background:#fff;padding:12px;border-radius:var(--r);width:220px;max-width:100%;border:1px solid var(--border);display:block}
.quick{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--sp-2)}
.quick a,.quick button{display:flex;align-items:center;gap:var(--sp-3);padding:12px 14px;border-radius:var(--r);border:1px solid var(--border);background:var(--surface-2);color:var(--text);font:inherit;font-weight:600;font-size:var(--fs-sm);cursor:pointer;text-align:start;width:100%;height:auto}
.quick a:hover,.quick button:hover{text-decoration:none;border-color:var(--primary);background:var(--primary-soft);color:var(--primary)}
.quick .ic{color:var(--primary)}
.quick form{display:contents}
.profile{display:flex;align-items:center;gap:var(--sp-4)}
.profile .avatar{width:56px;height:56px;font-size:20px;background:linear-gradient(140deg,var(--primary-soft),var(--surface-3));color:var(--primary)}
.profile h2{font-size:var(--fs-2xl)}
.receipts{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:var(--sp-3)}
.receipt{margin:0}
.receipt img{display:block;width:100%;height:auto;border-radius:var(--r-sm);border:1px solid var(--border)}
.receipt figcaption{font-size:var(--fs-sm);color:var(--muted);margin-top:4px}
.receipt-text{grid-column:1/-1}
.pkg-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:var(--sp-3);margin-bottom:var(--sp-5)}
.pkg{border:1px solid var(--border);border-radius:var(--r);padding:var(--sp-4);background:var(--surface-2)}
.pkg .s{font-size:var(--fs-xl);font-weight:800}.pkg .c{color:var(--text-2);font-size:var(--fs-sm)}.pkg .n{color:var(--muted);font-size:var(--fs-xs)}

/* ---------- charts (inline SVG) ---------- */
.chart{width:100%;height:180px;display:block}
.chart .bar{fill:var(--primary);opacity:.9}.chart .bar:hover{opacity:1;fill:var(--primary-strong)}
.chart .bar2{fill:var(--danger);opacity:.85}
.chart .grid-l{stroke:var(--border);stroke-width:1;vector-effect:non-scaling-stroke}
.chart-axis span{direction:rtl}
.chart-axis{direction:ltr;display:flex;justify-content:space-between;color:var(--muted);font-size:11.5px;margin-top:6px}
.legend{display:flex;gap:var(--sp-4);font-size:var(--fs-xs);color:var(--muted)}
.legend i{display:inline-block;width:10px;height:10px;border-radius:3px;background:var(--primary);margin-inline-end:5px;vertical-align:-1px}
.legend i.b2{background:var(--danger)}
.chart-total{font-size:var(--fs-2xl);font-weight:800;line-height:1.3}

/* ---------- auth pages ---------- */
.auth{min-height:100vh;display:grid;place-items:center;padding:var(--sp-6);background:radial-gradient(900px 480px at 85% -10%,var(--primary-soft),transparent 60%),radial-gradient(700px 400px at 0% 110%,color-mix(in srgb,var(--chart-2) 10%,transparent),transparent 60%),var(--bg)}
.auth-box{width:min(420px,100%)}
.auth .brand{justify-content:center;padding:0 0 var(--sp-6)}
.auth .card-body{padding:var(--sp-8)}
.auth h1{font-size:var(--fs-2xl);margin-bottom:4px}
.auth .sub{color:var(--muted);margin-bottom:var(--sp-6)}
.auth form>.field+.field{margin-top:var(--sp-4)}
.auth .btn-block{margin-top:var(--sp-6)}
.auth-foot{text-align:center;color:var(--muted);font-size:var(--fs-xs);margin-top:var(--sp-5)}
.or{display:flex;align-items:center;gap:var(--sp-3);color:var(--muted);font-size:var(--fs-sm);margin:var(--sp-6) 0 var(--sp-4)}
.or::before,.or::after{content:"";flex:1;border-top:1px solid var(--border)}
.tg-widget{display:flex;justify-content:center}

/* ---------- responsive ---------- */
/* phase 1: providers, keys, tests, model lists, audit */
.modal.modal-wide{width:min(640px,calc(100vw - 32px));max-height:calc(100vh - 48px);overflow:auto}
.modal.modal-wide h3{margin-bottom:var(--sp-4)}
.test-out:empty{display:none}.test-out{margin-top:var(--sp-3);min-width:220px}
.test-steps>li{padding:8px 0;align-items:flex-start;gap:var(--sp-2)}
.test-steps .meta{white-space:normal}
.models-out .toolbar{margin-bottom:var(--sp-3)}
.models-out .search{flex:1;min-width:160px}
.audit-v{display:block;max-width:360px;white-space:pre-wrap;word-break:break-all;color:var(--text-2)}
@media (max-width:1180px){.stats{grid-template-columns:repeat(2,minmax(0,1fr))}.g4{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:1024px){
  .sidebar{transform:translateX(100%);box-shadow:var(--shadow-lg);width:min(300px,86vw)}
  [dir=ltr] .sidebar{transform:translateX(-100%)}
  .nav-toggle:checked~.app .sidebar{transform:none}
  .nav-toggle:checked~.app .scrim{display:block;position:fixed;inset:0;z-index:55;background:var(--scrim);animation:fade .2s}
  .main{margin-inline-start:0}
  .btn.menu-btn{display:inline-flex}
  .topbar{padding:0 var(--sp-5)}
  .content{padding:var(--sp-5) var(--sp-5) 72px}
  .g-main,.g3{grid-template-columns:minmax(0,1fr)}
  .table .hide-md{display:none}
}
@media (max-width:760px){
  body{font-size:var(--fs-md)}
  .topbar{height:56px;padding:0 var(--sp-3)}
  .top-actions .status-pill .lbl{display:none}
  .btn.menu-btn{display:none}
  .crumbs{font-size:var(--fs-md)}
  .content{padding:var(--sp-4) var(--sp-4) calc(96px + env(safe-area-inset-bottom))}
  .page-head{margin-bottom:var(--sp-5);align-items:flex-start}
  .page-head h1{font-size:var(--fs-2xl)}
  .page-actions{width:100%}.page-actions>.btn,.page-actions>.confirm,.page-actions>form{flex:1}.page-actions .btn{width:100%}
  .tabs{margin-inline:calc(var(--sp-4) * -1);padding-inline:var(--sp-4)}
  .stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--sp-3)}
  .stat{padding:var(--sp-4)}.stat-val{font-size:21px}.stat-ic{width:30px;height:30px}.stat-top .ic{width:16px;height:16px}
  .g2,.g4,.form-grid,.quick{grid-template-columns:minmax(0,1fr)}
  .card-head{padding:var(--sp-4) var(--sp-4) 0}.card-body{padding:var(--sp-4)}.card-foot{padding:var(--sp-3) var(--sp-4)}
  .card-foot .btn{flex:1}
  .toolbar{padding:var(--sp-3) var(--sp-4)}.toolbar .select{flex:1}
  .list>li,.steps>li,.status-list>li{padding:12px var(--sp-4)}
  .pager{padding:var(--sp-3) var(--sp-4)}
  .save-bar{bottom:calc(72px + env(safe-area-inset-bottom));margin-inline:calc(var(--sp-2) * -1)}
  .save-bar .hint{display:none}.save-bar .btn{flex:1}
  /* tables become cards */
  .table-wrap{overflow:visible}
  .table.cards thead{display:none}
  .table.cards,.table.cards tbody,.table.cards tr,.table.cards td{display:block;width:100%}
  .table.cards tr{padding:var(--sp-3) var(--sp-4);border-bottom:1px solid var(--border)}
  .table.cards tbody tr:last-child{border-bottom:0}
  .table.cards td{display:flex;justify-content:space-between;align-items:center;gap:var(--sp-3);padding:5px 0!important;border:0;text-align:end;min-height:30px}
  .table.cards td::before{content:attr(data-label);color:var(--muted);font-size:var(--fs-xs);font-weight:600;text-align:start;flex:none}
  .table.cards td>.cv{display:flex;flex-direction:column;align-items:flex-end;min-width:0;text-align:end}
  .table.cards td.primary>.cv,.table.cards td.act>.cv{align-items:flex-start;text-align:start}
  .table.cards td.primary{display:block;text-align:start;padding-bottom:8px!important}
  .table.cards td.primary::before,.table.cards td.act::before,.table.cards td[data-label=""]::before{display:none}
  .table.cards td.act{justify-content:flex-start;padding-top:8px!important}
  .table.cards td.act .btn-row{justify-content:flex-start;flex-wrap:wrap}
  .cell-err{max-width:200px}
  .kv{grid-template-columns:1fr auto}
  .toasts{top:auto;bottom:calc(84px + env(safe-area-inset-bottom));inset-inline:16px;width:auto}
  .bottom-nav{display:grid;grid-template-columns:repeat(5,1fr);position:fixed;inset-inline:0;bottom:0;z-index:50;padding:6px 6px calc(6px + env(safe-area-inset-bottom));background:color-mix(in srgb,var(--surface) 94%,transparent);backdrop-filter:blur(14px);border-top:1px solid var(--border)}
  .bottom-nav a,.bottom-nav label{display:flex;flex-direction:column;align-items:center;gap:2px;padding:6px 0;border-radius:10px;color:var(--muted);font-size:11px;font-weight:600;cursor:pointer}
  .bottom-nav a:hover{text-decoration:none}
  .bottom-nav .on{color:var(--primary)}.bottom-nav .on .ic{background:var(--primary-soft)}
  .bottom-nav .ic{width:40px;height:26px;padding:3px 10px;border-radius:var(--r-full);box-sizing:border-box}
  .modal{padding:var(--sp-5)}
  .modal-actions .btn{flex:1}
  .auth .card-body{padding:var(--sp-6)}
  .hide-sm{display:none!important}
}
.pre-wrap{white-space:pre-wrap;word-break:break-word}
.tg-preview{max-width:440px;display:flex;flex-direction:column;gap:6px}
.tg-preview .bubble{background:var(--surface-2,var(--surface));border:1px solid var(--border);border-radius:14px 14px 14px 4px;padding:10px 14px;line-height:1.8}
.tg-kb{display:flex;flex-direction:column;gap:6px}.tg-row{display:flex;gap:6px}.tg-row .chip{flex:1;justify-content:center}
.tx-vars{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}.tx-vars .chip{height:26px;padding:0 10px;font-family:var(--mono);direction:ltr;cursor:pointer}
.tx-prev{margin-top:8px}.tx-prev .bubble{font-size:var(--fs-sm)}
@media (min-width:761px){.show-sm{display:none!important}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;transition-duration:.01ms!important}}
@media print{.sidebar,.topbar,.bottom-nav,.toasts{display:none}.main{margin:0}}
`;

module.exports = { CSS };
