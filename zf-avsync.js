/* زیرنویس فارسی — «همگام‌سازی بدون اینترنت با صدای گفتار» (zf-avsync.js)
   Aligns a loaded subtitle to the video's own audio without any API key, in the spirit of alass:
     1. the audio is decoded by the app (16 kHz mono, WebAudio) and turned into a speech / non-speech signal
        (band energy 300–3000 Hz per 10 ms frame, adaptive noise floor, hysteresis, gap closing);
     2. the cues give an on/off signal; the best constant offset is found by FFT cross-correlation (50 ms grid)
        for the plain timing and for the usual frame-rate mismatches (23.976 ↔ 25 ↔ 24), then refined to 10 ms
        with prefix sums and a parabolic peak fit;
     3. optionally, split points: a dynamic programme gives every cue an extra offset around the global one and
        pays a penalty for each change, so a cut scene or an inserted ad moves only the cues after it.
   The result (offset, frame-rate factor, confidence, splits) is drawn on a preview strip before anything changes;
   «اعمال» writes the times (one step of the app's undo), «برگرداندن» puts the previous times back.
   Core maths is exposed as window.ZSYNC (pure functions, no DOM) so it can be tested on its own.
   The app script hands over what the card needs through window.ZSY_HOST; manual shift and two-point stretch
   already live in «ویرایشگر › همگام‌سازی دستی پیشرفته» and «ابزار زمان‌بندی», the card links to them. */
(function () {
  "use strict";
  var FR = 100; /* frames per second of the speech signal (10 ms) */

  /* ---------- FFT (iterative radix-2, in place) ---------- */
  function fft(re, im, inv) {
    var n = re.length, i, j, k, len;
    for (i = 1, j = 0; i < n; i++) {
      var bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { var t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (len = 2; len <= n; len <<= 1) {
      var ang = 2 * Math.PI / len * (inv ? 1 : -1), wr = Math.cos(ang), wi = Math.sin(ang), half = len >> 1;
      for (i = 0; i < n; i += len) {
        var cr = 1, ci = 0;
        for (k = 0; k < half; k++) {
          var a = i + k, b = a + half, xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
          var nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
        }
      }
    }
    if (inv) for (i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }

  function pctl(arr, p) {
    var c = Float64Array.from(arr); c.sort();
    return c.length ? c[Math.min(c.length - 1, Math.max(0, Math.floor(p * c.length)))] : 0;
  }

  /* ---------- voice activity: Float32Array 16 kHz mono → Uint8Array 10 ms frames ---------- */
  function vad(mono, rate) {
    rate = rate || 16000;
    var hop = Math.round(rate / FR), n = Math.floor(mono.length / hop);
    if (n < 10) return null;
    /* RBJ band-pass (constant 0 dB peak), centre 1 kHz, Q 0.6: keeps the voice band, drops rumble and hiss */
    var w0 = 2 * Math.PI * 1000 / rate, al = Math.sin(w0) / (2 * 0.6), a0 = 1 + al;
    var b0 = al / a0, b2 = -al / a0, a1 = -2 * Math.cos(w0) / a0, a2 = (1 - al) / a0;
    var x1 = 0, x2 = 0, y1 = 0, y2 = 0, e = new Float32Array(n), f, i;
    for (f = 0; f < n; f++) {
      var s = 0, o = f * hop;
      for (i = 0; i < hop; i++) {
        var x = mono[o + i], y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1; x1 = x; y2 = y1; y1 = y; s += y * y;
      }
      e[f] = 10 * Math.log10(s / hop + 1e-12);
    }
    /* noise floor per second (20th percentile), the lowest within ±6 s, so a loud music scene does not lift it for the whole film */
    var nb = Math.ceil(n / FR), bf = new Float32Array(nb), b;
    for (b = 0; b < nb; b++) bf[b] = pctl(e.subarray(b * FR, Math.min(n, (b + 1) * FR)), 0.2);
    var floor = new Float32Array(nb);
    for (b = 0; b < nb; b++) { var m = Infinity; for (var d = -6; d <= 6; d++) { var q = b + d; if (q >= 0 && q < nb && bf[q] < m) m = bf[q]; } floor[b] = m; }
    var lo = pctl(e, 0.1), hi = pctl(e, 0.97), delta = Math.min(18, Math.max(6, 0.3 * (hi - lo)));
    var v = new Uint8Array(n), on = false;
    for (f = 0; f < n; f++) {
      var fl = floor[Math.floor(f / FR)], tOn = fl + delta, tOff = tOn - 4;
      if (!on && e[f] > tOn) on = true; else if (on && e[f] < tOff) on = false;
      v[f] = on ? 1 : 0;
    }
    /* close pauses shorter than 250 ms, drop blips shorter than 120 ms */
    var gap = 25, blip = 12, st = -1;
    for (f = 0; f <= n; f++) {
      if (f < n && !v[f]) { if (st < 0) st = f; }
      else if (st >= 0) { if (st > 0 && f < n && f - st < gap) for (i = st; i < f; i++) v[i] = 1; st = -1; }
    }
    st = -1;
    for (f = 0; f <= n; f++) {
      if (f < n && v[f]) { if (st < 0) st = f; }
      else if (st >= 0) { if (f - st < blip) for (i = st; i < f; i++) v[i] = 0; st = -1; }
    }
    return v;
  }

  /* ---------- scoring helpers ---------- */
  /* prefix sums of the centred speech signal: score of a span = how much more speech than average lies under it */
  function prefix(v) {
    var n = v.length, m = 0, i;
    for (i = 0; i < n; i++) m += v[i];
    m /= n || 1;
    var P = new Float64Array(n + 1);
    for (i = 0; i < n; i++) P[i + 1] = P[i] + v[i] - m;
    return { P: P, n: n, mean: m };
  }
  function spanScore(S, t0, t1) {
    var a = Math.round(t0 * FR), b = Math.round(t1 * FR);
    if (a < 0) a = 0; if (b > S.n) b = S.n;
    return b > a ? S.P[b] - S.P[a] : 0;
  }
  function totalScore(S, cues, a, b, delta) {
    var s = 0;
    for (var i = 0; i < cues.length; i++) { var d = b + (delta ? delta[i] : 0); s += spanScore(S, a * cues[i].start + d, a * cues[i].end + d); }
    return s;
  }

  var RATIOS = [
    [1, "بدون تغییر نرخ فریم"],
    [25 / 23.976, "زیرنویسِ ۲۵ برای ویدیوی ۲۳٫۹۷۶"],
    [23.976 / 25, "زیرنویسِ ۲۳٫۹۷۶ برای ویدیوی ۲۵"],
    [25 / 24, "زیرنویسِ ۲۵ برای ویدیوی ۲۴"],
    [24 / 25, "زیرنویسِ ۲۴ برای ویدیوی ۲۵"],
    [24 / 23.976, "زیرنویسِ ۲۴ برای ویدیوی ۲۳٫۹۷۶"],
    [23.976 / 24, "زیرنویسِ ۲۳٫۹۷۶ برای ویدیوی ۲۴"]
  ];

  /* ---------- global offset (and frame-rate factor) ---------- */
  /* opts: { ratios: true|false, maxShift: seconds (0 = whole length), onStage(text, frac) } */
  function alignGlobal(v, cues, opts) {
    opts = opts || {};
    var S = prefix(v), C = 5, nc = Math.ceil(v.length / C), i, k;
    var wc = new Float64Array(nc);
    for (k = 0; k < nc; k++) { var s = 0, c = 0; for (i = k * C; i < Math.min(v.length, (k + 1) * C); i++) { s += v[i] - S.mean; c++; } wc[k] = s; }
    var subEnd = 0; cues.forEach(function (q) { if (q.end > subEnd) subEnd = q.end; });
    var maxRatio = Math.max.apply(null, RATIOS.map(function (r) { return r[0]; }));
    var ns = Math.ceil(subEnd * maxRatio * FR / C) + 2, N = 1;
    while (N < nc + ns + 2) N <<= 1;
    var yr = new Float64Array(N), yi = new Float64Array(N);
    yr.set(wc); fft(yr, yi, false);
    var maxLag = opts.maxShift > 0 ? Math.round(opts.maxShift * FR / C) : Math.max(nc, ns);
    var list = opts.ratios === false ? RATIOS.slice(0, 1) : RATIOS, best = null, all = [];
    list.forEach(function (R, ri) {
      if (opts.onStage) opts.onStage("مقایسهٔ گفتار و زیرنویس (" + (ri + 1) + " از " + list.length + ")…", ri / list.length);
      var a = R[0], xr = new Float64Array(N), xi = new Float64Array(N);
      cues.forEach(function (q) {
        var t0 = a * q.start * FR / C, t1 = a * q.end * FR / C;
        for (var f = Math.max(0, Math.floor(t0)); f < Math.min(N, Math.ceil(t1)); f++) xr[f] += Math.max(0, Math.min(f + 1, t1) - Math.max(f, t0));
      });
      fft(xr, xi, false);
      for (k = 0; k < N; k++) { var r = xr[k] * yr[k] + xi[k] * yi[k], im = xr[k] * yi[k] - xi[k] * yr[k]; xr[k] = r; xi[k] = im; }
      fft(xr, xi, true);
      /* xr[lag] = Σ sub[t] · speech[t + lag]; negative lags wrap to the end */
      var bl = 0, bv = -Infinity, sum = 0, sq = 0, cnt = 0, vals = new Float64Array(2 * maxLag + 1);
      for (var L = -maxLag; L <= maxLag; L++) {
        var val = xr[(L + N) % N]; vals[L + maxLag] = val;
        sum += val; sq += val * val; cnt++;
        if (val > bv) { bv = val; bl = L; }
      }
      var mean = sum / cnt, sd = Math.sqrt(Math.max(1e-12, sq / cnt - mean * mean)), second = -Infinity, ex = Math.round(2 * FR / C);
      for (L = -maxLag; L <= maxLag; L++) if (Math.abs(L - bl) > ex && vals[L + maxLag] > second) second = vals[L + maxLag];
      var res = { a: a, label: R[1], b: bl * C / FR, peak: bv, z: (bv - mean) / sd, second: second, mean: mean };
      all.push(res);
      /* another frame rate must beat the plain timing clearly, otherwise noise picks a wrong factor */
      if (!best || (ri === 0 ? res.peak > best.peak : res.peak > best.peak * (best.a === 1 ? 1.03 : 1))) best = res;
    });
    /* fine: ±0.4 s at 10 ms with the exact span scores, then a parabola through the top three */
    var b0 = best.b, fb = b0, fv = -Infinity, sc = {};
    for (var d = -40; d <= 40; d++) { var bb = b0 + d / FR, val2 = totalScore(S, cues, best.a, bb); sc[d] = val2; if (val2 > fv) { fv = val2; fb = bb; } }
    var dk = Math.round((fb - b0) * FR);
    if (sc[dk - 1] != null && sc[dk + 1] != null) {
      var y0 = sc[dk - 1], y1 = sc[dk], y2 = sc[dk + 1], den = y0 - 2 * y1 + y2;
      if (den < 0) { var off = 0.5 * (y0 - y2) / den; if (Math.abs(off) < 1) fb += off / FR; }
    }
    best.b = fb; best.score = totalScore(S, cues, best.a, fb);
    best.before = totalScore(S, cues, 1, 0); best.mean0 = S.mean;
    /* agreement: share of cue time over speech (and of speech under cues) after the shift */
    best.conf = confidence(best, S, cues);
    best.all = all;
    return best;
  }
  function confidence(r, S, cues) {
    var z = Math.max(0, Math.min(1, (r.z - 4) / 10));
    var sep = r.peak > 0 ? Math.max(0, Math.min(1, (r.peak - Math.max(0, r.second)) / (0.25 * r.peak))) : 0;
    return Math.round(100 * Math.sqrt(z * sep));
  }

  /* ---------- split points (alass-style): each cue gets an extra offset; every change costs a penalty ---------- */
  /* opts: { range: seconds around the global offset (60), step: seconds (0.1), penalty: seconds of matched speech (3),
     minRun: fewest cues between two split points (5) }. Runs shorter than minRun (and under 20 s) are folded into a neighbour,
     so a music scene the speech detector mistakes for talk cannot pull a handful of cues away. */
  function alignSplit(v, cues, g, opts) {
    opts = opts || {};
    var S = prefix(v), R = opts.range || 60, step = opts.step || 0.1, K = Math.round(R / step) * 2 + 1, mid = (K - 1) / 2;
    var pen = (opts.penalty || 3) * FR * (1 - S.mean), minRun = opts.minRun || 5, n = cues.length, i, k;
    if (n < 2 * minRun) return null;
    var score = new Float64Array(K), prev = new Float64Array(K), from = [], tmp;
    function cs(i, d) { return spanScore(S, g.a * cues[i].start + d, g.a * cues[i].end + d); }
    for (i = 0; i < n; i++) {
      var bm = -Infinity, bk = 0;
      if (i) for (k = 0; k < K; k++) if (prev[k] > bm) { bm = prev[k]; bk = k; }
      var back = new Int16Array(K);
      for (k = 0; k < K; k++) {
        /* a small pull towards the global offset breaks ties without moving anything that has evidence */
        var c = cs(i, g.b + (k - mid) * step) - 0.05 * Math.abs(k - mid);
        if (!i) { score[k] = c - (k === mid ? 0 : pen); back[k] = k; continue; }
        if (prev[k] >= bm - pen) { score[k] = prev[k] + c; back[k] = k; } else { score[k] = bm - pen + c; back[k] = bk; }
      }
      from.push(back);
      tmp = prev; prev = score; score = tmp;
    }
    var bk2 = 0, bv = -Infinity;
    for (k = 0; k < K; k++) if (prev[k] > bv) { bv = prev[k]; bk2 = k; }
    var ks = new Array(n);
    for (i = n - 1; i >= 0; i--) { ks[i] = bk2; bk2 = from[i][bk2]; }
    var delta = ks.map(function (kk) { return (kk - mid) * step; });
    /* runs of equal offset; fold short ones into the neighbour that explains them better, until none is left */
    function runs() { var out = [], s0 = 0; for (var j = 1; j <= n; j++) if (j === n || delta[j] !== delta[s0]) { out.push([s0, j]); s0 = j; } return out; }
    function runScore(r, d) { var t = 0; for (var j = r[0]; j < r[1]; j++) t += cs(j, g.b + d); return t; }
    for (var guard = 0; guard < n; guard++) {
      var RS = runs(), worst = -1;
      RS.forEach(function (r, ri) { var len = r[1] - r[0], secs = g.a * (cues[r[1] - 1].end - cues[r[0]].start); if (RS.length > 1 && len < minRun && secs < 20 && (worst < 0 || len < RS[worst][1] - RS[worst][0])) worst = ri; });
      if (worst < 0) break;
      var r0 = RS[worst], L = RS[worst - 1], Rn = RS[worst + 1], dl = L ? delta[L[0]] : null, dr = Rn ? delta[Rn[0]] : null, pick;
      if (dl == null) pick = dr; else if (dr == null) pick = dl; else pick = runScore(r0, dl) >= runScore(r0, dr) ? dl : dr;
      for (var j2 = r0[0]; j2 < r0[1]; j2++) delta[j2] = pick;
    }
    /* each run: refine its own offset to 10 ms */
    runs().forEach(function (r) {
      var d0 = delta[r[0]], bd = d0, bs = -Infinity;
      for (var q = -15; q <= 15; q++) { var dd = d0 + q / FR, sc = runScore(r, dd); if (sc > bs) { bs = sc; bd = dd; } }
      for (var j3 = r[0]; j3 < r[1]; j3++) delta[j3] = bd;
    });
    var RS2 = runs(), splits = RS2.length - 1;
    var sc2 = totalScore(S, cues, g.a, g.b, delta);
    return { delta: delta, splits: splits, score: sc2, gain: sc2 - g.score, runs: RS2 };
  }

  /* new [start, end] for every cue from a result; overlaps created at split points are trimmed */
  function mapped(cues, r) {
    var out = cues.map(function (q, i) {
      var d = r.b + (r.delta ? r.delta[i] : 0), s = Math.max(0, r.a * q.start + d), e = Math.max(s + 0.2, r.a * q.end + d);
      return [s, e];
    });
    for (var i = 1; i < out.length; i++) if (r.delta && r.delta[i] !== r.delta[i - 1] && out[i][0] < out[i - 1][1]) out[i - 1][1] = Math.max(out[i - 1][0] + 0.2, out[i][0] - 0.04);
    return out;
  }

  /* one call: speech signal + global + optional split points */
  function align(mono, rate, cues, opts) {
    opts = opts || {};
    var v = opts.vad || vad(mono, rate);
    if (!v) return null;
    var g = alignGlobal(v, cues, opts);
    g.delta = null; g.splits = 0;
    if (opts.split) {
      var sp = alignSplit(v, cues, g, opts.splitOpts);
      /* keep the split result only when it explains clearly more speech than one offset */
      if (sp && sp.splits && sp.gain > 0.02 * Math.abs(g.score) + sp.splits * 2 * FR * (1 - g.mean0)) { g.delta = sp.delta; g.splits = sp.splits; g.scoreSplit = sp.score; }
    }
    g.speech = v;
    return g;
  }

  window.ZSYNC = { fft: fft, vad: vad, alignGlobal: alignGlobal, alignSplit: alignSplit, align: align, mapped: mapped, RATIOS: RATIOS, FR: FR };

  /* =================================================================== UI */
  var H = window.ZSY_HOST;
  if (!H || typeof document === "undefined") return;
  var doc = document, fa = H.toFa;
  function $(id) { return doc.getElementById(id); }
  function el(tag, cls, text) { var x = doc.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; }
  function signed(x, dig) { return (x > 0 ? "+" : x < 0 ? "−" : "") + fa(Math.abs(x).toFixed(dig == null ? 2 : dig)); }

  (function css() {
    var s = el("style"); s.id = "zsyCss";
    s.textContent = ".zsy-strip{width:100%;height:132px;display:block;border:1px solid var(--border);border-radius:var(--r-md);background:var(--surface-2);touch-action:pan-y}" +
      ".zsy-legend{display:flex;flex-wrap:wrap;gap:12px;font-size:var(--fs-xs);color:var(--text-2)}.zsy-legend i{display:inline-block;width:12px;height:8px;border-radius:2px;margin-inline-end:4px;vertical-align:middle}" +
      ".zsy-conf-lo{color:var(--danger)}.zsy-conf-mid{color:var(--warning)}.zsy-conf-hi{color:var(--success)}" +
      ".zsy-sample{display:grid;gap:0;max-height:40vh;overflow-y:auto;border:1px solid var(--border);border-radius:var(--r-md)}.zsy-sample:empty{display:none}" +
      ".zsy-sample div{display:flex;gap:10px;align-items:baseline;padding:8px 12px;border-top:1px solid var(--border);font-size:var(--fs-sm)}.zsy-sample div:first-child{border-top:0}" +
      ".zsy-sample b{font-family:var(--font-mono,monospace);font-weight:500;white-space:nowrap;direction:ltr}.zsy-sample span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-2)}";
    doc.head.appendChild(s);
  })();

  var card = el("section", "x-card x-needsubs"); card.id = "zsyCard"; card.setAttribute("aria-labelledby", "h-zsy");
  card.innerHTML =
    '<h2 class="x-card__title" id="h-zsy">همگام‌سازی بدون اینترنت با صدای گفتار</h2>' +
    '<p class="x-help">بدون کلید و بدون اینترنت، برای هر زبانی (حتی وقتی زیرنویس ترجمه است): جاهایی از صدای ویدیو که کسی حرف می‌زند پیدا و با جای زیرنویس‌ها مقایسه می‌شود تا بهترین جابه‌جایی، و اگر لازم باشد اصلاح نرخ فریم (۲۳٫۹۷۶ ↔ ۲۵)، به دست بیاید. پیش از اعمال، نتیجه را روی نوار پایین ببینید.</p>' +
    '<div class="x-row">' +
    '<label class="x-field"><span>بیشترین جابه‌جایی</span><select class="x-select" id="zsyMax"><option value="120">۲ دقیقه</option><option value="600" selected>۱۰ دقیقه</option><option value="0">بدون محدودیت</option></select></label>' +
    '<label class="x-field"><span>نرخ فریم</span><select class="x-select" id="zsyFps"><option value="auto" selected>خودکار (۲۳٫۹۷۶، ۲۴، ۲۵ هم امتحان شود)</option><option value="no">فقط جابه‌جایی</option></select></label>' +
    '</div>' +
    '<label class="x-check"><input id="zsySplit" type="checkbox" checked /> تکه‌تکه: اگر وسط فیلم صحنه‌ای بریده یا اضافه شده، از همان‌جا جابه‌جایی جدا حساب شود</label>' +
    '<button class="x-primary" id="zsyRun" type="button">پیدا کردن جابه‌جایی</button>' +
    '<p class="x-status" id="zsyStatus" aria-live="polite" hidden></p>' +
    '<div class="x-error" id="zsyError" role="alert" hidden></div>' +
    '<div class="x-stack" id="zsyResult" hidden>' +
    '<section class="stats" id="zsyStats"></section>' +
    '<p class="x-count" id="zsyInfo"></p>' +
    '<div class="zsy-legend"><span><i style="background:var(--text-3)"></i>گفتار در صدا</span><span><i style="background:var(--danger)"></i>زیرنویس الان</span><span><i style="background:var(--success)"></i>زیرنویس بعد از اعمال</span></div>' +
    '<canvas class="zsy-strip" id="zsyCanvas" width="800" height="132" aria-label="نمایش گفتار و زیرنویس‌ها پیش و پس از همگام‌سازی"></canvas>' +
    '<label class="x-field"><span>جای نمایش <span class="x-count" id="zsyPosVal"></span></span><input class="x-range" id="zsyPos" type="range" min="0" max="1000" step="1" value="0" /></label>' +
    '<details class="x-fold"><summary>نمونهٔ زمان‌های تازه</summary><div class="x-fold__body"><div class="zsy-sample" id="zsySample"></div></div></details>' +
    '<div class="x-actions"><button class="btn x-btn" id="zsyApply" type="button">اعمال روی همهٔ زیرنویس‌ها</button><button class="btn x-btn" id="zsyUndo" type="button" disabled>برگرداندن</button></div>' +
    '</div>' +
    '<details class="x-fold"><summary>همگام‌سازی دستی</summary><div class="x-fold__body">' +
    '<p class="x-help">جابه‌جایی کلی، کش دادن خطی بین دو خط دلخواه (برای رانش و تفاوت نرخ فریم) و پیش‌تنظیم‌های ۲۳٫۹۷۶ ↔ ۲۵ در ویرایشگر هستند.</p>' +
    '<div class="x-btns"><button class="btn x-btn" id="zsyManual" type="button">همگام‌سازی دستی پیشرفته (دو نقطه، نرخ فریم)</button><button class="btn x-btn" id="zsyShift" type="button">ابزار زمان‌بندی (جابه‌جایی کلی)</button></div>' +
    '</div></details>';
  var host = $("sncCard");
  /* two cards on the page now: both keep their visible titles */
  if (host && host.parentNode) { host.parentNode.insertBefore(card, host); host.classList.remove("x-solo"); }
  else { var scr = $("scr-autosync"), body = scr && scr.querySelector(".x-page__body"); if (body) body.insertBefore(card, body.firstChild); else return; }

  var cur = { res: null, cues: null, segs: null, before: null, dur: 0 };

  function info(r) {
    var st = $("zsyStats"); st.textContent = "";
    var cl = r.conf >= 60 ? "zsy-conf-hi" : r.conf >= 30 ? "zsy-conf-mid" : "zsy-conf-lo";
    [[signed(r.b, 2) + " ث", "جابه‌جایی", ""], [r.a === 1 ? "بدون تغییر" : "× " + fa(r.a.toFixed(5)), "نرخ فریم", ""], [fa(r.conf) + "٪", "اطمینان", cl], [fa(r.splits || 0), "نقطهٔ برش"]].forEach(function (x) {
      var d = el("div", "stat"), f = el("span", "stat__fig" + (x[2] ? " " + x[2] : ""), x[0]); d.appendChild(f); d.appendChild(el("span", "stat__label", x[1])); st.appendChild(d);
    });
    var t = (r.b >= 0 ? "زیرنویس " + fa(Math.abs(r.b).toFixed(2)) + " ثانیه دیرتر" : "زیرنویس " + fa(Math.abs(r.b).toFixed(2)) + " ثانیه زودتر") + " نشان داده می‌شود" + (r.a !== 1 ? " و زمان‌ها برای «" + r.label + "» کش می‌آیند" : "") + ".";
    if (r.splits) t += " " + fa(r.splits) + " جای برش پیدا شد؛ زیرنویس‌های بعد از هر برش جابه‌جایی خودشان را می‌گیرند.";
    if (r.conf < 30) t += " اطمینان کم است: شاید زیرنویس مال نسخهٔ دیگری از ویدیوست یا صدا پر از موسیقی است. پیش از اعمال، نوار پایین را نگاه کنید.";
    $("zsyInfo").textContent = t;
  }

  function draw() {
    var cv = $("zsyCanvas"), r = cur.res; if (!r) return;
    var w = Math.max(320, Math.round(cv.clientWidth || 800)), h = 132, dpr = window.devicePixelRatio || 1;
    cv.width = w * dpr; cv.height = h * dpr;
    var g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    var cs = getComputedStyle(cv), col = function (v, f) { return (cs.getPropertyValue(v) || f).trim() || f; };
    var span = 60, t0 = (+$("zsyPos").value / 1000) * Math.max(0, cur.dur - span), t1 = t0 + span, x = function (t) { return w - (t - t0) / span * w; };
    /* the strip runs right to left like the Persian page: earlier time on the right */
    var v = r.speech, f0 = Math.max(0, Math.floor(t0 * FR)), f1 = Math.min(v.length, Math.ceil(t1 * FR));
    g.fillStyle = col("--text-3", "#888");
    for (var f = f0; f < f1; f++) if (v[f]) { var s = f; while (f < f1 && v[f]) f++; g.fillRect(x(f / FR), 10, x(s / FR) - x(f / FR), 30); }
    var nw = mapped(cur.cues, r);
    g.fillStyle = col("--danger", "#c00");
    cur.cues.forEach(function (q) { if (q.end < t0 || q.start > t1) return; g.fillRect(x(q.end), 52, Math.max(1, x(q.start) - x(q.end)), 26); });
    g.fillStyle = col("--success", "#080");
    nw.forEach(function (q) { if (q[1] < t0 || q[0] > t1) return; g.fillRect(x(q[1]), 90, Math.max(1, x(q[0]) - x(q[1])), 26); });
    g.fillStyle = col("--text-2", "#555"); g.font = "11px sans-serif";
    for (var tt = Math.ceil(t0 / 10) * 10; tt <= t1; tt += 10) { g.fillRect(x(tt), 0, 1, 6); g.fillText(H.srtTime(tt).slice(0, 8), Math.min(w - 50, Math.max(0, x(tt) - 24)), h - 2); }
    $("zsyPosVal").textContent = H.srtTime(t0).slice(0, 8) + " تا " + H.srtTime(t1).slice(0, 8);
  }

  function sample() {
    var L = $("zsySample"), r = cur.res; L.textContent = "";
    var nw = mapped(cur.cues, r), n = cur.cues.length, picks = [];
    for (var k = 0; k < Math.min(12, n); k++) picks.push(Math.floor(k * (n - 1) / Math.max(1, Math.min(12, n) - 1)));
    picks.filter(function (v, i, a) { return a.indexOf(v) === i; }).forEach(function (i) {
      var d = el("div");
      d.appendChild(el("b", "", "#" + (i + 1) + "  " + H.srtTime(cur.cues[i].start) + " → " + H.srtTime(nw[i][0])));
      var sp = el("span", "", String(cur.segs[i].text || cur.segs[i].original || "").replace(/\n/g, " ")); sp.dir = "auto"; d.appendChild(sp);
      L.appendChild(d);
    });
  }

  async function run(stEl) {
    var S = H.state;
    if (!S.file) throw new H.ApiError("اول ویدیو (یا فایل صدای) همین زیرنویس را در «ساخت» انتخاب کنید.", "no media", 0);
    var segs = S.segments.slice();
    if (segs.length < 3) throw new H.ApiError("برای همگام‌سازی دست‌کم سه زیرنویس لازم است.", "few cues", 0);
    H.piStage(stEl, "در حال خواندن صدای ویدیو…", 0.05);
    var mono = await H.extractMono(S.file);
    if (!mono || !mono.length) throw new H.ApiError("صدای این فایل در مرورگر خوانده نشد.", "decode", 0);
    if (H.stopAsked()) throw H.cancelErr();
    H.piStage(stEl, "پیدا کردن جاهای گفتار…", 0.25);
    await new Promise(function (r) { setTimeout(r, 30); });
    var v = vad(mono, H.RATE), dur = mono.length / H.RATE;
    mono = null;
    if (!v) throw new H.ApiError("صدا برای همگام‌سازی خیلی کوتاه است.", "short", 0);
    var speechShare = v.reduce(function (a, b) { return a + b; }, 0) / v.length;
    if (speechShare < 0.02) throw new H.ApiError("در صدای این فایل گفتاری پیدا نشد.", "no speech", 0);
    if (H.stopAsked()) throw H.cancelErr();
    var cues = segs.map(function (s) { return { start: +s.start || 0, end: Math.max(+s.end || 0, (+s.start || 0) + 0.1) }; });
    await new Promise(function (r) { setTimeout(r, 30); });
    var r = align(null, H.RATE, cues, { vad: v, ratios: $("zsyFps").value !== "no", maxShift: +$("zsyMax").value, split: $("zsySplit").checked, onStage: function (t, f) { H.piStage(stEl, t, 0.35 + 0.5 * f); } });
    if (H.stopAsked()) throw H.cancelErr();
    cur = { res: r, cues: cues, segs: segs, before: cur.before, dur: Math.max(dur, cues[cues.length - 1].end) };
    var center = Math.max(0, Math.min(cur.dur - 60, (r.a * cues[0].start + r.b) - 5));
    $("zsyPos").value = String(Math.round(1000 * center / Math.max(1, cur.dur - 60)));
    $("zsyResult").hidden = false; $("zsyApply").disabled = false;
    info(r); draw(); sample();
    H.logRun("همگام‌سازی آفلاین: جابه‌جایی " + r.b.toFixed(3) + " ث، ضریب " + r.a.toFixed(5) + "، اطمینان " + r.conf + "٪، برش " + (r.splits || 0) + "، گفتار " + Math.round(speechShare * 100) + "٪");
    return "پیدا شد: " + signed(r.b, 2) + " ثانیه، اطمینان " + fa(r.conf) + "٪. نوار پایین را ببینید و «اعمال» را بزنید.";
  }

  $("zsyRun").addEventListener("click", function () { H.piRun("همگام‌سازی بدون اینترنت", $("zsyStatus"), $("zsyError"), run, { api: false }); });
  $("zsyPos").addEventListener("input", draw);
  window.addEventListener("resize", function () { if (cur.res && !$("zsyResult").hidden) draw(); });
  $("zsyApply").addEventListener("click", function () {
    var r = cur.res; if (!r) return;
    var S = H.state;
    if (cur.segs.length !== S.segments.length || cur.segs.some(function (s, i) { return S.segments[i] !== s; })) { H.showNote($("zsyStatus"), "زیرنویس‌ها از زمان محاسبه عوض شده‌اند؛ دوباره «پیدا کردن جابه‌جایی» را بزنید."); return; }
    cur.before = S.segments.map(function (s) { return [s, s.start, s.end]; });
    var nw = mapped(cur.cues, r);
    S.segments.forEach(function (s, i) { s.start = nw[i][0]; s.end = nw[i][1]; });
    H.refresh();
    $("zsyApply").disabled = true; $("zsyUndo").disabled = false;
    H.showNote($("zsyStatus"), "اعمال شد روی " + fa(S.segments.length) + " زیرنویس. «برگرداندن» یا واگرد (Ctrl+Z) زمان‌های قبلی را برمی‌گرداند.");
    H.logRun("همگام‌سازی آفلاین اعمال شد: " + r.b.toFixed(3) + " ث × " + r.a.toFixed(5) + (r.splits ? " با " + r.splits + " برش" : ""));
  });
  $("zsyUndo").addEventListener("click", function () {
    if (!cur.before) return;
    cur.before.forEach(function (x) { x[0].start = x[1]; x[0].end = x[2]; });
    cur.before = null; H.refresh();
    $("zsyUndo").disabled = true; $("zsyApply").disabled = false;
    H.showNote($("zsyStatus"), "زمان‌ها به قبل از همگام‌سازی برگشتند.");
  });
  function openFold(id) { H.showTab("editor"); setTimeout(function () { var f = $(id); if (f) { f.open = true; f.scrollIntoView({ behavior: "smooth", block: "start" }); } }, 80); }
  $("zsyManual").addEventListener("click", function () { openFold("msFold"); });
  $("zsyShift").addEventListener("click", function () { openFold("tmFold"); });
})();
