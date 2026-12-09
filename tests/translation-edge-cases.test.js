// node --test tests/translation-edge-cases.test.js — review findings on the normalizer, names, glossary and translation loop,
// one regression test per finding (web app: index.html wiring; bot: zf-llm.js / bot/src)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ZTR = require("../zf-tr.js");
const ZPR = require("../zf-prompt.js");
const L = require("../zf-llm.js");
const { Engine } = require("../bot/src/engine.js");
const gloss = require("../bot/src/gloss.js");

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const n = (s) => ZTR.faNormalize(s);
function resp(status, obj) { return new Response(typeof obj === "string" ? obj : JSON.stringify(obj), { status, headers: { "content-type": "application/json" } }); }
function answer(content) { return resp(200, { choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }); }
const noSleep = () => Promise.resolve();

/* 1 */
test("1. a space after ':' never breaks times (Persian, Latin, Arabic digits) or links", () => {
  assert.equal(n("ساعت ۱۰:۳۰ است"), "ساعت ۱۰:۳۰ است");
  assert.equal(n("ساعت 10:30 است"), "ساعت 10:30 است");
  assert.equal(n("ساعت ١٠:٣٠ است"), "ساعت ۱۰:۳۰ است");
  assert.equal(n("ساعت ۱۰:۳۰:۱۵ شد"), "ساعت ۱۰:۳۰:۱۵ شد");
  assert.equal(ZTR.faNormalize("١٠:٣٠ مساءً", { lang: "ar" }), "١٠:٣٠ مساءً");
  assert.equal(n("برو به http://x.com/y و https://x/y سایت"), "برو به http://x.com/y و https://x/y سایت");
  /* a "?" "," ";" inside a link is not Persian punctuation; the sentence's own marks still are */
  assert.equal(n("ببین https://x.com/a?b=1,2;c=3 سایت"), "ببین https://x.com/a?b=1,2;c=3 سایت");
  assert.equal(n("سایت www.x.com/a?q=1 را ببین?"), "سایت www.x.com/a?q=1 را ببین؟");
  assert.equal(n("برو به https://x/y."), "برو به https://x/y.");
  assert.equal(n("ایمیل a.b@x.com را ببین"), "ایمیل a.b@x.com را ببین");
  /* the label colon still gets its space */
  assert.equal(n("گفت:سلام"), "گفت: سلام");
});

/* 2 */
test("2. «بی» before a pronoun stays a separate word", () => {
  ["بی من", "بی تو", "بی او", "بی ما", "بی شما", "بی آنها", "بی اونا", "بی ایشان"].forEach((s) => assert.equal(n(s + " نرو"), s + " نرو", s));
  assert.ok(!/HAM\s*=|var BI\b/.test(fs.readFileSync(path.join(__dirname, "..", "zf-tr.js"), "utf8")), "no بی/هم joining list in the normalizer");
});

/* 3 */
test("3. «هم» is never glued to the next word", () => {
  assert.equal(n("من هم فکر می‌کنم"), "من هم فکر می‌کنم");
  assert.equal(n("اون هم خانه رو فروخت"), "اون هم خانه رو فروخت");
  assert.equal(n("اون هم خونه رو فروخت"), "اون هم خونه رو فروخت");
  assert.equal(n("ما هم دست داریم"), "ما هم دست داریم");
  assert.equal(n("اونا هم بازی کردن"), "اونا هم بازی کردن");
});

/* 4 */
test("4. lockNames matches whole words only, in Persian/Arabic script too (ZWNJ joins, it is not a boundary)", () => {
  const G = [{ a: "علی", b: "Ali" }];
  assert.equal(ZTR.lockNames("علیرضا آمد", G).text, "علیرضا آمد");
  assert.equal(ZTR.lockNames("علی‌رضا آمد", G).text, "علی‌رضا آمد");
  const L1 = ZTR.lockNames("علیرضا و علی آمدند، «علی»!", G);
  assert.equal(L1.text, "علیرضا و 9001 آمدند، «9001»!");
  assert.deepEqual(L1.map, [{ code: "9001", b: "Ali" }]);
  assert.equal(ZTR.lockNames("Bobby met Bob", [{ a: "Bob", b: "باب" }]).text, "Bobby met 9001");
  assert.equal(ZTR.lockNames("علی2 آمد", G).text, "علی2 آمد", "a name glued to a digit is not a whole word");
  /* a Chinese name inside Chinese text (no spaces) still matches */
  assert.equal(ZTR.lockNames("王林来了", [{ a: "王林", b: "وانگ لین" }]).text, "9001来了");
});

/* 5 */
test("5. unlockNames restores a placeholder only as a whole number; the format is unchanged (old maps still work)", () => {
  const map = [{ code: "9001", b: "علیرضا" }];
  assert.equal(ZTR.unlockNames("90012 و 9001", map), "90012 و علیرضا");
  assert.equal(ZTR.unlockNames("19001 9001.", map), "19001 علیرضا.");
  assert.equal(ZTR.unlockNames("۹۰۰۱ آمد", map), "علیرضا آمد");
  assert.equal(ZTR.unlockNames("٩٠٠١ آمد", map), "علیرضا آمد");
  assert.equal(ZTR.unlockNames("9001,9002", [{ code: "9001", b: "A" }, { code: "9002", b: "B" }]), "A,B");
  /* round trip through a fake MT that copies digits */
  const lk = ZTR.lockNames("Ali paid 90012 dollars to Ali", [{ a: "Ali", b: "علی" }]);
  assert.ok(!lk.text.includes("9001 ") || lk.map[0].code !== "9001", "the code never collides with a number in the text");
  assert.equal(ZTR.unlockNames(lk.text, lk.map), "علی paid 90012 dollars to علی");
});

/* 6 */
test("6. keepAsIs: names/brands-only lines may come back unchanged; ordinary English may not", () => {
  ["Netflix", "NASA!", "iPhone 15", "R2-D2", "Breaking Bad", "2024", "♪"].forEach((s) => assert.ok(ZTR.keepAsIs(s), s));
  ["Hello!", "Wait.", "OK", "I love you", "Mike and John", "netflix and chill", "What?"].forEach((s) => assert.ok(!ZTR.keepAsIs(s), s));
});
test("6. bot: an echoed brand line is accepted at once; an untranslated line never comes out empty", async () => {
  let calls = 0;
  const ask = async (body) => {
    calls++;
    const items = JSON.parse(body.messages[1].content).lines;
    return { text: JSON.stringify({ t: items.map((x) => ({ id: x.id, fa: x.text === "Hello there" ? "Hello there" : x.text === "Netflix" ? "Netflix" : "ترجمه" })) }), finish: "stop" };
  };
  const r = await L.translateTexts(["Netflix", "Hello there", "a b c"], null, { ask, model: "m" });
  assert.equal(r.out[0], "Netflix", "the brand is accepted as is");
  assert.equal(r.out[1], "", "an echoed sentence is still not a translation");
  assert.equal(r.out[2], "ترجمه");
  assert.equal(calls, 3, "only the echoed sentence was asked again (3 rounds), the brand was not");

  /* the bot engine: the untranslated line keeps its source text instead of an empty subtitle, and is not counted as translated */
  const { Store } = require("../bot/src/db");
  const { Settings } = require("../bot/src/config");
  if (!process.env.ZBOT_MASTER_KEY) process.env.ZBOT_MASTER_KEY = Buffer.alloc(32, 7).toString("base64");
  const settings = new Settings(new Store(":memory:", { log: () => {} }), {});
  settings.set("models", [{ id: "m1", title: "m1", provider: "openai", model: "gpt-4o-mini", mult: 1 }]);
  settings.set("default_model", "m1"); settings.set("max_parallel", 1);
  settings.set("providers", { openai: { key: "sk-x" } });
  const f = async (url, init) => {
    const items = JSON.parse(JSON.parse(init.body).messages[1].content).lines;
    return answer(JSON.stringify({ t: items.map((x) => ({ id: x.id, fa: x.text === "Hello there" ? "Hello there" : x.text === "NASA!" ? "NASA!" : "سلام" })) }));
  };
  const eng = new Engine({ store: settings.store, settings, fetch: f });
  const out = await eng.translate([{ start: 0, end: 1, original: "NASA!" }, { start: 1, end: 2, original: "Hello there" }, { start: 2, end: 3, original: "Hi" }], { model: "m1" });
  assert.equal(out.out[0], "NASA!");
  assert.equal(out.out[1], "Hello there", "fallback to the source, never empty");
  assert.equal(out.out[2], "سلام");
  assert.ok(out.out.every((t) => t.length > 0));
  assert.equal(out.translated, 2, "the fallback line is not billed as translated");
});
test("6. web: the page accepts an echoed names-only line (ZTR.keepAsIs) and exports the source for an empty one", () => {
  assert.ok(/ZTR\.echoOf\(t, x\.text\) && \/\[A-Za-z\]\{3\}\/\.test\(t\) && !ZTR\.keepAsIs\(x\.text\)/.test(html));
  assert.ok(/return fa \|\| or;/.test(html), "export falls back to the source line");
});

/* 7 */
test("7. tone «آموزشی»: an English term in parentheses is not a leak; elsewhere it still is", () => {
  assert.equal(ZTR.leakLatin("نورون (neuron) سلول عصبی است", "edu"), false);
  assert.equal(ZTR.leakLatin("یادگیری ماشین (machine learning) شاخه‌ای از هوش مصنوعی است", "edu"), false);
  assert.equal(ZTR.leakLatin("نورون (neuron) سلول عصبی است", "formal"), true);
  assert.equal(ZTR.leakLatin("این یک secret است", "edu"), true, "a bare English word is still a leak");
  assert.equal(L.leakLatin("نورون (neuron)", "edu"), false);
  assert.ok(/function leakLatin\(t\) \{ return ZTR\.leakLatin\(t, tgt\(\) === "fa" \? cxVal\("tone", "tone"\) : ""\); \}/.test(html), "the page passes its tone");
});
test("7. bot: an edu answer with a parenthetical gloss is not asked again", async () => {
  let calls = 0;
  const ask = async (body) => { calls++; const items = JSON.parse(body.messages[1].content).lines; return { text: JSON.stringify({ t: items.map((x) => ({ id: x.id, fa: x.id === 0 ? "نورون (neuron) سلول است" : "سلام" })) }), finish: "stop" }; };
  await L.translateTexts(["A neuron is a cell", "Hi"], null, { ask, model: "m", tone: "edu" });
  assert.equal(calls, 1);
  calls = 0;
  await L.translateTexts(["A neuron is a cell", "Hi"], null, { ask, model: "m", tone: "formal" });
  assert.equal(calls, 2, "other tones still re-ask");
});

/* 8 */
test("8. the craft examples follow the tone's register", () => {
  const casual = ["colloquial", "tehrani", "teen", "humor", "anime", "dub", "cinematic", "natural"];
  const formal = ["formal", "news", "literary", "edu"];
  casual.forEach((t) => { const c = ZPR.faCraft(t); assert.ok(c.includes("سر کارم گذاشتی") && c.includes("نمی‌دونم"), t); });
  formal.forEach((t) => {
    const c = ZPR.faCraft(t);
    ["بترکونی", "سر کارم گذاشتی", "جنازهٔ من رد شی", "نمی‌دونم", "خونه", "می‌رم"].forEach((w) => assert.ok(!c.includes(w), t + ": " + w));
    assert.ok(c.includes("نمی‌دانم") && c.includes("written Persian"), t);
  });
  const kids = ZPR.faCraft("kids");
  assert.ok(!kids.includes("بترکونی") && !kids.includes("جنازه"));
  assert.ok(ZPR.faCraft("edu").includes("English term in parentheses"));
  assert.equal(ZPR.FA_CRAFT, ZPR.faCraft("natural"));
  /* bot and page both pick the tone's craft text */
  const sys = L.systemPrompt({ tone: "news" });
  assert.ok(sys.includes(ZPR.faCraft("news")) && !sys.includes("بترکونی"));
  assert.ok(L.systemPrompt({ tone: "nope" }).includes(ZPR.faCraft("natural")));
  assert.ok(html.includes('ZPR.faCraft(tk) + " Tone: write " + TONES[tk].p'));
});

/* 9 */
test("9. temperature: left out for OpenAI reasoning models", () => {
  ["o1", "o3-mini", "o4-mini", "gpt-5", "gpt-5-mini", "gpt-5.1", "openai/gpt-5-nano"].forEach((m) => assert.ok(ZTR.noTemp(m), m));
  ["gpt-4o-mini", "gpt-4.1", "gpt-5-chat-latest", "deepseek-v4-pro", "gemini-2.5-flash"].forEach((m) => assert.ok(!ZTR.noTemp(m), m));
  const r = L.chatRequest({ base: "https://x", key: "k" }, { model: "gpt-5-mini", temperature: 0.2, messages: [] }, {});
  assert.ok(!("temperature" in JSON.parse(r.init.body)));
  const r2 = L.chatRequest({ base: "https://x", key: "k" }, { model: "gpt-4o-mini", temperature: 0.2, messages: [] }, {});
  assert.equal(JSON.parse(r2.init.body).temperature, 0.2);
});
test("9. temperature: a 400 naming it is retried once without it and remembered per model (not blamed on thinking)", async () => {
  const bodies = [];
  const f = async (url, init) => {
    const b = JSON.parse(init.body); bodies.push(b);
    if ("temperature" in b) return resp(400, { error: { message: "Unsupported value: 'temperature' does not support 0.2 with this model. Only the default (1) value is supported.", type: "invalid_request_error", param: "temperature", code: "unsupported_value" } });
    return answer('{"t":[]}');
  };
  const prefs = new L.Prefs();
  const r = await L.chat({ base: "https://x", key: "k" }, { model: "deepseek-v4-pro", temperature: 0.2, messages: [] }, { fetch: f, prefs, sleep: noSleep });
  assert.equal(r.text, '{"t":[]}');
  assert.equal(bodies.length, 2);
  assert.ok(bodies[1].thinking, "the thinking switch is kept: the refusal was about temperature");
  assert.ok(prefs.of("deepseek-v4-pro").nt);
  assert.ok(!prefs.think["deepseek-v4-pro"]);
  bodies.length = 0;
  await L.chat({ base: "https://x", key: "k" }, { model: "deepseek-v4-pro", temperature: 0.2, messages: [] }, { fetch: f, prefs, sleep: noSleep });
  assert.equal(bodies.length, 1, "remembered for the session");
  assert.ok(ZTR.tempRefused(400, "Unsupported parameter: 'temperature' is not supported with this model."));
  assert.ok(!ZTR.tempRefused(400, "Unsupported parameter: 'max_tokens' is not supported with this model."));
  assert.ok(!ZTR.tempRefused(500, "temperature"));
});
test("9. web: chatCallFull drops temperature for reasoning models and retries once on a refusal", () => {
  assert.ok(/var tempBad = \{\};/.test(html));
  assert.ok(/ZTR\.noTemp\(b\.model\)/.test(html));
  assert.ok(/ZTR\.tempRefused\(e\.status, e\.raw\)/.test(html));
  assert.ok(/var b = tempOff\(m \? Object\.assign\(\{\}, body, \{ model: m \}\) : body\);/.test(html));
});

/* 10 */
test("10. glossary: entries without a translation never reach the prompt", () => {
  assert.deepEqual(ZTR.glossUsable(["Term = ", "Other =", "Bare", "Ok = اوکی", "X =  # note only"]), ["Ok = اوکی"]);
  assert.deepEqual(ZTR.glossFor(["Term = ", "Ok = اوکی"], ["Term and Ok"]), ["Ok = اوکی"]);
  const p = L.systemPrompt({ glossary: ["Term = ", "Ok = اوکی"] });
  assert.ok(p.includes("Ok = اوکی") && !p.includes("Term ="));
  const P = gloss.fromCsv("term,translation\nTerm,\nOk,اوکی\n");
  const parts = gloss.promptParts({ glossary: P.glossary.map(gloss.glossFmt).join("\n") });
  assert.deepEqual(parts.glossary, ["Ok = اوکی"]);
  const J = gloss.fromJson({ glossary: [{ term: "Empty" }, { term: "Full", tr: "پر" }] });
  assert.deepEqual(gloss.promptParts({ glossary: J.glossary.map(gloss.glossFmt).join("\n") }).glossary, ["Full = پر"]);
  assert.ok(html.includes("var g = ZTR.glossUsable(effGlossary());"));
});
test("10. glossary: capitalised terms match case-sensitively, lower-case ones case-insensitively, whole words only", () => {
  assert.deepEqual(ZTR.glossFor(["Rose = رز"], ["The sun rose early"]), []);
  assert.deepEqual(ZTR.glossFor(["Rose = رز"], ["Rose is here"]), ["Rose = رز"]);
  assert.deepEqual(ZTR.glossFor(["Rose = رز"], ["Rose's car"]), ["Rose = رز"]);
  assert.deepEqual(ZTR.glossFor(["sect = فرقه"], ["The Sect gathered"]), ["sect = فرقه"]);
  assert.deepEqual(ZTR.glossFor(["sect = فرقه"], ["a section"]), []);
  assert.deepEqual(ZTR.glossFor(["Ann = آن"], ["Anna came"]), []);
  assert.ok(!ZTR.mentions("علیرضا", "علی") && ZTR.mentions("علی آمد", "علی"));
  assert.ok(html.includes('re: ZTR.wordRe(a, "", true)'), "the page's glossary check uses the same matcher");
});
