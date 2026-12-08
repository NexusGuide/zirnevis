const CACHE = 'zirnevis-v39';
const TESS_CACHE = 'zf-tess';
const TESS = /^https:\/\/cdn\.jsdelivr\.net\/npm\/(tesseract\.js@|tesseract\.js-core@|@tesseract\.js-data\/)/;
/* transformers.js + ONNX Runtime wasm for offline translation (model files themselves live in transformers.js's own 'transformers-cache') */
const TFJS_CACHE = 'zf-tfjs';
const TFJS = /^https:\/\/cdn\.jsdelivr\.net\/npm\/(@huggingface\/transformers@|onnxruntime-web@)/;
/* Persian word list for «یکدست‌سازی» (zf-fa.js): fetched only when the spell check is first used, then served from this cache */
const DICT_CACHE = 'zf-dict';
const DICT = /\/data\/fa-words\.txt$/;
const KEEP = ['share-target', TESS_CACHE, TFJS_CACHE, 'transformers-cache', DICT_CACHE];
const CORE = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './of-worker.js', './app.css', './ui.js', './zf-native.js', './zf-bg.js', './zf-telegram.js', './zf-learn.js', './zf-learn.css', './zf-sync.js', './zf-fa.js', './zf-gloss.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting())); });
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
  e.respondWith(fetch(e.request).then(r => { /* only good same-origin answers: a 404 or a captive-portal page must never replace the offline copy */ if (r.ok && r.type === 'basic') { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request).then(m => m || caches.match('./index.html'))));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) { if ('focus' in c) return c.focus(); }
    return self.clients.openWindow ? self.clients.openWindow((e.notification.data && e.notification.data.url) || './') : null;
  }));
});
