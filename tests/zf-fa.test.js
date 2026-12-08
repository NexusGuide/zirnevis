// node --test tests/zf-fa.test.js — normalizer cases + spell check on a few lines
const { test } = require('node:test');
const assert = require('node:assert/strict');
global.window = {}; global.localStorage = { getItem() { return null; }, setItem() {} };
require('../zf-fa.js');
const Z = window.ZFA, fs = require('fs');
const cases = [
  ['اين يك كتاب است', 'این یک کتاب است'],
  ['من مي خواهم برم', 'من می‌خواهم برم'],
  ['نمی دونم چی بگم ,باشه ?', 'نمی‌دونم چی بگم، باشه؟'],
  ['کتاب ها رو بیار', 'کتاب‌ها رو بیار'],
  ['این بهترین ترین است', 'این بهترین‌ترین است'],
  ['خیلی خسته ام', 'خیلی خسته‌ام'],
  ['یه خانه ای دیدم', 'یه خانه‌ای دیدم'],
  ['گفت "برو" و رفت', 'گفت «برو» و رفت'],
  ['صبر کن ... بعد', 'صبر کن… بعد'],
  ['سلام  !   خوبی؟', 'سلام! خوبی؟'],
  ['<i>مي دونم</i>', '<i>می‌دونم</i>'],
  ['Hello , world ?', 'Hello , world ?'],
  ['ساعت ١٢ و 30 دقیقه', 'ساعت ۱۲ و 30 دقیقه'],
  ['قیمت 1,000 دلار', 'قیمت 1,000 دلار'],
  ['\u200cسلام \u200c خوبی\u200c', 'سلام خوبی'],
];
test('normalize: Persian letters, half-spaces, punctuation, quotes, digits', () => {
  cases.forEach(([a, b]) => { const r = Z.normalize(a); console.log((r === b ? 'ok  ' : 'FAIL') + ' | ' + a + ' → ' + r); assert.equal(r, b, a); });
  console.log(Z.normalize('ساعت 12 و MP3', { digits: 'fa' }), '|', Z.normalize('ساعت ۱۲', { digits: 'en' }));
});
test('spell check: dictionary words pass, typos are flagged with suggestions', () => {
  Z.parseDict(fs.readFileSync(require('path').join(__dirname, '../data/fa-words.txt'), 'utf8'));
  const text = ['من نمی‌دونم چی میشه', 'بچه‌ها کجان؟ رفتن خونه', 'کتابهایشان را آوردند', 'این خیلی قشنگه، مرسی', 'دیروز رفته‌بودم دانشگاه', 'اون دختره خیلی مهربونه', 'بهش بگو زود بیاد', 'من میخوام برم', 'ميدونستي؟ گفتم که نمیام',
   'این کتاپ خیلی خوبه', 'دانشگا تعطیله', 'متاسفانه نمیتونم', 'ازدواج کردن', 'خواهش میکنم', 'زندگیم عوض شد', 'تونی استارک اومد'];
  let t = Date.now();
  const bad = Z.check(text.map(x => Z.normalize(x)), ['Tony Stark = تونی استارک']);
  console.log('check ms', Date.now() - t, 'unknown:', bad.map(b => b.w).join(', '));
  t = Date.now();
  bad.forEach(b => console.log(' ', b.w, '→', Z.suggest(b.w).join(' | ')));
  console.log('suggest ms', Date.now() - t);
  const words = bad.map(b => b.w);
  ['کتاپ', 'دانشگا'].forEach(w => assert.ok(words.includes(w), w + ' should be flagged'));
  ['تونی', 'استارک', 'نمی‌دونم', 'مهربونه'].forEach(w => assert.ok(!words.includes(w), w + ' should pass (dictionary / glossary)'));
  assert.equal(Z.suggest('کتاپ')[0], 'کتاب');
  assert.equal(Z.suggest('دانشگا')[0], 'دانشگاه');
});
