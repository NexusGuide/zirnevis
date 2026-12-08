/* Offline translation worker (module): transformers.js translation pipeline, loaded lazily from jsDelivr.
   Model files are cached by transformers.js in Cache Storage ("transformers-cache"); the library and the
   ONNX Runtime wasm are cached by the app's service worker, so after the first download it works offline. */
const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';
let T = null, pipe = null, key = '';

async function lib() {
  if (!T) {
    T = await import(LIB);
    T.env.allowLocalModels = false;
    T.env.useBrowserCache = true;
  }
  return T;
}

async function load(m) {
  const k = m.model + '|' + m.device + '|' + (m.dtype || 'q8');
  if (pipe && key === k) return;
  const { pipeline } = await lib();
  if (pipe && pipe.dispose) { try { await pipe.dispose(); } catch (e) {} }
  pipe = null;
  pipe = await pipeline('translation', m.model, {
    dtype: m.dtype || 'q8',
    device: m.device,
    progress_callback: (p) => self.postMessage({ type: 'progress', id: m.id, p: { status: p.status, file: p.file, loaded: p.loaded, total: p.total, progress: p.progress } }),
  });
  key = k;
}

/* one message at a time: a «load» of another model must never dispose the pipeline a running «translate» is using */
let queue = Promise.resolve();
self.onmessage = (e) => { const m = e.data || {}; queue = queue.then(() => run(m)); };

async function run(m) {
  try {
    if (m.type === 'load') {
      await load(m);
      self.postMessage({ type: 'ready', id: m.id });
    } else if (m.type === 'translate') {
      await load(m);
      const out = [];
      for (let i = 0; i < m.texts.length; i++) {
        const src = String(m.texts[i] || '').trim();
        let t = '';
        if (src) {
          const r = await pipe(src, { src_lang: m.src, tgt_lang: m.tgt, max_new_tokens: 200 });
          t = (Array.isArray(r) ? r[0] : r).translation_text || '';
        }
        out.push(t);
        self.postMessage({ type: 'line', id: m.id, i, text: t });
      }
      self.postMessage({ type: 'done', id: m.id, out });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: m.id, message: String((err && err.message) || err) });
  }
}
