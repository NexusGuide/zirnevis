const CACHE = 'zirnevis-v59';
/* core-hash: d4c00164 (scripts/sw-version.mjs keeps this in step with the CORE files; CI fails when it is stale) */
const TESS_CACHE = 'zf-tess';
const TESS = /^https:\/\/cdn\.jsdelivr\.net\/npm\/(tesseract\.js@|tesseract\.js-core@|@tesseract\.js-data\/)/;
/* transformers.js + ONNX Runtime wasm for offline translation (model files themselves live in transformers.js's own 'transformers-cache') */
const TFJS_CACHE = 'zf-tfjs';
const TFJS = /^https:\/\/cdn\.jsdelivr\.net\/npm\/(@huggingface\/transformers@|onnxruntime-web@)/;
/* Persian word list for «یکدست‌سازی» (zf-fa.js): fetched only when the spell check is first used, then served from this cache */
const DICT_CACHE = 'zf-dict';
const DICT = /\/data\/fa-words\.txt$/;
const KEEP = ['share-target', TESS_CACHE, TFJS_CACHE, 'transformers-cache', DICT_CACHE];
const CORE = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './of-worker.js', './app.css', './zf-core.js', './zf-tr.js', './zf-prompt.js', './zf-edit.js', './zf-jobs.js', './zf-sync.js', './zf-media.js', './zf-queue.js', './zf-net.js', './ui.js', './zf-native.js', './zf-bg.js', './zf-botapi.js', './zf-models.js', './zf-telegram.js', './zf-learn.js', './zf-learn.css', './zf-avsync.js', './zf-fa.js', './zf-gloss.js', './zf-opensubs.js', './zf-backup.js', './zf-cast.js', './zf-tools.js', './zf-editor.js', './zf-editor.css'];
/* Version lock: the files of one version (CORE) are served together from that version's cache, so a page never runs
   index.html of one version with zf-core.js of another. A new version installs in the background (fresh copies, not
   the HTTP cache) and waits; the page shows «نسخهٔ جدید» and only on the user's tap sends SKIP_WAITING, then reloads. */
const CORE_PATHS = new Set(CORE.map(p => new URL(p, self.registration.scope).pathname));
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE.map(p => new Request(p, { cache: 'reload' }))))); });
self.addEventListener('message', e => {
  const m = e.data || {};
  if (m.type === 'SKIP_WAITING') self.skipWaiting();
  else if (m.type === 'VERSION' && e.ports && e.ports[0]) e.ports[0].postMessage({ version: CACHE });
});
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && KEEP.indexOf(k) < 0).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      /* Web Share Target: files (video/audio/subtitles) and/or title, text, url → cache 'share-target', then open the app */
      let form;
      try { form = await e.request.formData(); } catch (err) { return Response.redirect('./?shared=1', 303); }
      const files = form.getAll('media').filter(f => f && typeof f === 'object' && 'name' in f);
      const cache = await caches.open('share-target');
      await Promise.all((await cache.keys()).map(k => cache.delete(k)));
      let i = 0;
      for (const f of files) {
        await cache.put(new Request('./shared/' + (i++) + '/' + encodeURIComponent(f.name)), new Response(f, {headers: {'Content-Type': f.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(f.name)}}));
      }
      const meta = {title: String(form.get('title') || ''), text: String(form.get('text') || ''), url: String(form.get('url') || ''), n: files.length, at: Date.now()};
      await cache.put(new Request('./shared/meta.json'), new Response(JSON.stringify(meta), {headers: {'Content-Type': 'application/json'}}));
      return Response.redirect('./?shared=1', 303);
    })());
    return;
  }
  /* Tesseract.js (script, worker, wasm core, language data) from jsdelivr: cache-first so OCR keeps working offline */
  if (e.request.method === 'GET' && TESS.test(e.request.url)) {
    e.respondWith(caches.open(TESS_CACHE).then(c => c.match(e.request).then(m => m || fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }))));
    return;
  }
  if (e.request.method === 'GET' && TFJS.test(e.request.url)) {
    e.respondWith(caches.open(TFJS_CACHE).then(c => c.match(e.request).then(m => m || fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }))));
    return;
  }
  if (e.request.method === 'GET' && url.origin === location.origin && DICT.test(url.pathname)) {
    e.respondWith(caches.open(DICT_CACHE).then(c => c.match(e.request, { ignoreSearch: true }).then(m => m || fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }))));
    return;
  }
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (CORE_PATHS.has(url.pathname)) { e.respondWith(locked(e, url)); return; }
  e.respondWith(sameOrigin(e));
});
/* a CORE file (the app page itself included): this version's own copy; only if it is missing (cache evicted) the network */
function locked(e, url) {
  return caches.open(CACHE).then(c => c.match(url.pathname, { ignoreSearch: true })).then(m => m || sameOrigin(e));
}
/* Same-origin GET: the network first, but never wait on it for long. On a connection that neither answers nor fails
   (a filtered or very slow network), the cached copy is served after NET_WAIT and the network answer, when it comes,
   still refreshes the cache for next time. Only a page navigation falls back to index.html, never a script or a style. */
const NET_WAIT = 3500;
function sameOrigin(e) {
  const req = e.request, nav = req.mode === 'navigate';
  const net = fetch(req).then(r => {
    /* only good same-origin answers: a 404 or a captive-portal page must never replace the offline copy */
    if (r.ok && r.type === 'basic') { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(req, copy))); }
    return r;
  });
  e.waitUntil(net.catch(() => {}));
  const cached = () => caches.match(req, { ignoreSearch: nav }).then(m => m || (nav ? caches.match('./index.html') : undefined));
  return new Promise(resolve => {
    let done = false;
    const give = r => { if (!done && r) { done = true; resolve(r); return true; } return false; };
    const t = setTimeout(() => { cached().then(m => { if (!give(m)) net.then(give, () => give(Response.error())); }); }, NET_WAIT);
    net.then(r => { clearTimeout(t); give(r); }, () => { clearTimeout(t); cached().then(m => { if (!give(m)) give(Response.error()); }); });
  });
}
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) { if ('focus' in c) return c.focus(); }
    return self.clients.openWindow ? self.clients.openWindow((e.notification.data && e.notification.data.url) || './') : null;
  }));
});
