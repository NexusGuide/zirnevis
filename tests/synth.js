// synthetic "speech" audio + cues with a known timing error
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function makeCues(dur, seed) {
  const r = rng(seed), cues = []; let t = 3 + r() * 2;
  while (t < dur - 5) { const d = 0.9 + r() * 3.2; cues.push({ start: +t.toFixed(3), end: +(t + d).toFixed(3) }); t += d + 0.25 + r() * r() * 6; }
  return cues;
}
// truth: speech happens at map(cue) where map is the real timing
function makeAudio(dur, speechSpans, seed, opts) {
  opts = opts || {};
  const RATE = 16000, n = Math.floor(dur * RATE), a = new Float32Array(n), r = rng(seed + 7);
  let b = 0; // brown-ish background noise
  for (let i = 0; i < n; i++) { b = 0.995 * b + (r() - 0.5) * 0.02; a[i] = b * (opts.noise || 0.6) + (r() - 0.5) * 0.004; }
  // music bed in some non-speech places (chords)
  (opts.music || []).forEach(([t0, t1]) => { for (let i = Math.floor(t0 * RATE); i < Math.min(n, t1 * RATE); i++) { const t = i / RATE; a[i] += 0.04 * (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 277 * t) + Math.sin(2 * Math.PI * 330 * t)); } });
  speechSpans.forEach(([t0, t1]) => {
    let t = t0 + r() * 0.15;
    while (t < t1 - 0.1) {
      const syl = 0.1 + r() * 0.16, f0 = 100 + r() * 120, amp = 0.08 + r() * 0.15;
      const s0 = Math.floor(t * RATE), s1 = Math.min(n, Math.floor(Math.min(t1, t + syl) * RATE)), L = s1 - s0;
      const F1 = 400 + r() * 500, F2 = 1100 + r() * 1200;
      for (let i = s0; i < s1; i++) {
        const k = (i - s0) / L, env = Math.sin(Math.PI * k), tt = i / RATE;
        let x = 0; for (let h = 1; h < 25; h++) { const fh = f0 * h; const g = Math.exp(-Math.pow((fh - F1) / 250, 2)) + 0.6 * Math.exp(-Math.pow((fh - F2) / 350, 2)) + 0.05; x += g * Math.sin(2 * Math.PI * fh * tt + h); }
        a[i] += amp * env * x * 0.25 + amp * env * (r() - 0.5) * 0.05;
      }
      t += syl + (r() < 0.15 ? 0.15 + r() * 0.25 : 0.02 + r() * 0.06);
    }
  });
  return a;
}
function wav(a, RATE) {
  const n = a.length, buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(RATE, 24); buf.writeUInt32LE(RATE * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(a[i] * 32767))), 44 + i * 2);
  return buf;
}
function srt(cues) { const p = (t) => { const ms = Math.round(t * 1000), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60; return [h, m, s].map(x => String(x).padStart(2, '0')).join(':') + ',' + String(ms % 1000).padStart(3, '0'); };
  return cues.map((c, i) => `${i + 1}\n${p(c.start)} --> ${p(c.end)}\n${c.text || 'Line number ' + (i + 1) + ' of the test'}\n`).join('\n'); }
module.exports = { makeCues, makeAudio, wav, srt, rng };
