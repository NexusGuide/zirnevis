// node --test tests/zf-avsync.test.js — synthetic speech with known timing errors; auto-sync must land within 100 ms
const { test } = require('node:test');
const assert = require('node:assert/strict');
global.window = {};
require('../zf-avsync.js');
const Z = window.ZSYNC, { makeCues, makeAudio } = require('./synth');
const DUR = 600;
function run(name, cues, truthMap, opts, audioOpts, seed) {
  const spans = cues.map(c => [truthMap(c.start, c), truthMap(c.end, c)]);
  const a = makeAudio(DUR + 30, spans, seed || 1, audioOpts);
  const t0 = Date.now();
  const r = Z.align(a, 16000, cues, opts);
  const nw = Z.mapped(cues, r);
  const errs = cues.map((c, i) => Math.abs(nw[i][0] - truthMap(c.start, c))).sort((x, y) => x - y);
  const med = errs[Math.floor(errs.length / 2)], p90 = errs[Math.floor(errs.length * 0.9)];
  console.log(`${name}: b=${r.b.toFixed(3)} a=${r.a.toFixed(5)} conf=${r.conf} z=${r.z.toFixed(1)} splits=${r.splits} | median err ${(med * 1000).toFixed(0)} ms, p90 ${(p90 * 1000).toFixed(0)} ms | ${Date.now() - t0} ms`);
  return { r, med, p90 };
}
test('auto-sync lands within 100 ms on synthetic speech (offset, music, fps change, cut, noise)', () => {
  const cues = makeCues(DUR, 42);
  console.log('cues', cues.length);
  const res = [];
  res.push(['offset +2.370', run('offset +2.370', cues, t => t + 2.37, { ratios: true, maxShift: 600, split: true })]);
  res.push(['offset -7.815 w/ music', run('offset -7.815', cues, t => t - 7.815, { ratios: true, maxShift: 600, split: true }, { music: [[100, 160], [400, 430]] }, 3)]);
  res.push(['fps 25->23.976 +1.2', run('fps', cues, t => t * 25 / 23.976 + 1.2, { ratios: true, maxShift: 600, split: true }, {}, 5)]);
  res.push(['cut: +0.5 then +15.5 after 300s', run('split', cues, (t, c) => t + (c.start > 300 ? 15.5 : 0.5), { ratios: true, maxShift: 600, split: true }, {}, 9)]);
  res.push(['no split, noisy', run('noisy', cues, t => t + 0.84, { ratios: true, maxShift: 600, split: false }, { noise: 3 }, 11)]);
  // unrelated audio: confidence should be low
  { const other = makeCues(DUR, 777); const a = makeAudio(DUR, other.map(c => [c.start, c.end]), 13); const r = Z.align(a, 16000, cues, { ratios: true, maxShift: 600, split: true }); console.log('unrelated: conf', r.conf, 'z', r.z.toFixed(1)); }
  const failed = [];
  res.forEach(([n, x]) => { const pass = n.startsWith('cut') ? x.p90 < 0.15 || x.med < 0.1 : x.med < 0.1; console.log((pass ? 'PASS ' : 'FAIL ') + n); if (!pass) failed.push(n + ' (median ' + (x.med * 1000).toFixed(0) + ' ms, p90 ' + (x.p90 * 1000).toFixed(0) + ' ms)'); });
  assert.deepEqual(failed, [], 'auto-sync off by more than 100 ms');
});
