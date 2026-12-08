/* zf-prompt.js — the one copy of the subtitle translation prompt texts of «زیرنویس», shared by the web app / Android app
   (window.ZPR, loaded before the page's inline script) and the Telegram bot (module.exports, through zf-llm.js):
   - TONES: لحن ترجمه — fa = the label, h = the help line under the selector, p = the instruction sent to the model
   - faCraft(tone) / FA_CRAFT: how a good Persian subtitler works (sent only when the target language is Persian), with
     examples in the tone's register (spoken / written / for children)
   - TR_CUES: cue-by-cue alignment, for every target language
   - breakRule(lang) / fitRule(R, cps, lang): the length and line-break rule; the «را» / ezafe rule only for Persian */
(function (root) {
  "use strict";
  /* old stored values natural/formal/colloquial keep working */
  var TONES = {
    natural: { fa: "روان", h: "روان و روزمره؛ نه خشک، نه عامیانه.", p: "a natural, everyday Persian register: fluent and idiomatic, neither stiff nor slangy" },
    formal: { fa: "رسمی", h: "فارسی نوشتاری با فعل‌های کامل (می‌روم، نمی‌دانم)، بدون شکسته‌نویسی.", p: "a formal, written (کتابی) Persian register: standard written grammar and full verb forms (می‌روم، نمی‌دانم), no colloquial contractions, polite «شما» unless the relationship clearly calls for «تو»" },
    colloquial: { fa: "محاوره‌ای", h: "فارسی گفتاری تهرانی و تمیز (می‌رم، نمی‌دونم).", p: "a colloquial, spoken Tehrani (محاوره‌ای) Persian register: spoken verb forms (می‌رم، نمی‌دونم، اینو) as people actually talk, but clean and clear" },
    tehrani: { fa: "خودمانی", h: "خیلی خودمانی، مثل حرف زدن دوستان و خانواده؛ «تو» به‌طور پیش‌فرض.", p: "a very casual, intimate spoken Tehrani register as between close friends and family: contractions and everyday idioms (چطوری؟، ولش کن، دمت گرم، بی‌خیال), informal «تو» by default, short punchy sentences; no crude slang unless the source itself is crude" },
    teen: { fa: "جوان‌پسند", h: "زبان امروزی نوجوان‌ها و جوان‌ها، با اصطلاحات رایج اما نه بی‌ادبانه.", p: "the current youth/teen Persian street register young Iranians use today: trendy everyday slang where it fits (e.g. خفن، باحال، ضایع، اوکی، پایه‌ای؟), playful and quick; keep it understandable and not vulgar, and do not overload every line with slang" },
    cinematic: { fa: "سینمایی", h: "دیالوگ پرحس و پرتنش مثل یک فیلم خوب ترجمه‌شده.", p: "dramatic, cinematic Persian: emotionally charged, vivid, expressive dialogue that carries tension, pauses and intensity like a well-translated feature film; strong verbs and memorable phrasing, spoken register in dialogue and a more elevated one in speeches" },
    humor: { fa: "طنز", h: "شوخی‌ها، جناس‌ها و طعنه‌ها با معادل خندهٔ فارسی، نه ترجمهٔ لفظی.", p: "witty, humorous Persian: keep and sharpen the comedy; render jokes, puns and sarcasm with natural Persian equivalents and comic timing so a Persian viewer laughs where the original audience laughs, never a flat literal translation; lively spoken register" },
    kids: { fa: "کودک", h: "جمله‌های کوتاه، ساده و مهربان با واژه‌های آشنا برای کودک؛ بدون عامیانهٔ بد.", p: "Persian for children's content: very simple, short, warm and gentle sentences with everyday words a young child knows, friendly spoken tone (e.g. «بیا با هم بازی کنیم!»); soften anything scary or violent and never use slang, insults or innuendo" },
    literary: { fa: "ادبی", h: "واژه‌های سنجیده و جمله‌های آهنگین؛ ادبی اما قابل فهم.", p: "literary, elegant Persian: rich vocabulary, well-crafted rhythmic phrasing, written verb forms, an occasional poetic or classical turn where the source is lyrical; never so archaic that it is hard to follow" },
    news: { fa: "خبری/مستند", h: "روایت خبری یا مستند: دقیق، بی‌طرف و رسمی.", p: "a neutral news/documentary narration register (news anchor or documentary narrator): precise, objective, formal written grammar, standard terminology and the usual Persian spelling of names and places; no slang and no emotional colouring" },
    edu: { fa: "آموزشی", h: "اصطلاح علمی درست و جمله‌های روشن برای یادگیری.", p: "clear educational/scientific Persian: accurate standard technical terms (the common English term in parentheses on first use when it helps), simple explanatory sentences for learners, written register and consistent terminology throughout" },
    anime: { fa: "انیمه", h: "مثل زیرنویس‌های فن‌ساب انیمه و دونگهوا: گفتاری و خودمونی، با احترام به بزرگ‌ترها، اصطلاح‌های فارسی به‌جای لفظی و اسم‌های ثابت.", p: "the casual spoken Persian of good Iranian anime/donghua fansubs. Rules: (1) always spoken Tehrani forms, never written ones: می‌شه، نمی‌دونم، اون، اینو، اونجا، مهمون، خونه، بفرمایین، بشینین (not می‌شود، آن، مهمان، خانه، بفرمایید); (2) short lively lines with natural interjections and address words (داداش، آبجی، ارشد، استاد، قربان، هی، وای، بیچاره شدیم، کارمون تمومه); (3) register by relationship: servants, staff, hosts and juniors speak to guests, masters, elders, nobles and ladies with the polite plural (دعوتتون کردن، شمایین، کلِ شهر رو به هم ریختین، بانوی حراج‌سرا گفتن) and the honorific plural verb for a respected third person; «تو» only between friends, rivals, siblings, enemies, or a superior talking down; keep each pair of characters consistent once chosen; (4) Chinese idioms, proverbs and set phrases (chengyu) become the Persian expression a Persian speaker would use, never word for word (e.g. a turtle in a jar → مثلِ موشِ توی تله، courting death → داری با دمِ شیر بازی می‌کنی، a frog in a well → قورباغه‌ی توی چاه / از دنیا بی‌خبر); (5) objects and titles by their everyday Persian word (烟斗 pipe of an elder → چپق، magic treasure/artifact → ابزارِ جادویی / گنجینه، cultivation → تهذیب، sect → فرقه، elder sister disciple → خواهر ارشد، young master → ارباب‌زاده، city lord → اربابِ شهر); (6) every name, sect, place, technique and item keeps one Persian rendering for the whole episode, the first one you used; (7) jokes, flirting, boasting and insults must land like real Persian banter; never stiff or bookish, and no vulgar slang unless the source is vulgar; (8) do not end a line with a period; keep ? ! and … where the speech needs them" },
    dub: { fa: "دوبله", h: "مثل دوبلهٔ فارسی: کوتاه، گفتنی و هم‌اندازهٔ گفتار اصلی.", p: "the style of Persian film dubbing (دوبله): natural spoken lines an actor can say aloud, each about as long as the original speech (similar syllable count) so it fits mouth movements and timing; prefer short words, drop filler, keep the emotional beat in the same place in the line" }
  };
  /* tests showed the old one-line prompt gave literal calques, wrong idioms and written verb forms in dialogue.
     The examples follow the tone: spoken ones only for spoken/casual tones, written ones for formal tones (a spoken example
     sent with «رسمی» or «خبری» leaked into the translation), and plain gentle ones for children. */
  var REG = { formal: "w", news: "w", literary: "w", edu: "w", kids: "k" };
  function regOf(tone) { return REG[tone] || "s"; }
  var EX = {
    s: { idioms: "it's not rocket science → کار سختی نیست که، you're pulling my leg → سر کارم گذاشتی، over my dead body → مگه از رو جنازهٔ من رد شی، break a leg → بترکونی",
      speech: " (3) Unless the tone below says otherwise, people talking to each other speak spoken Persian (گفتاری: می‌گم، نمی‌دونم، اینو، اونجا، خونه), while announcements, narration, recaps, signs, letters read aloud and formal speeches use written Persian.",
      zw: "می‌رم، نمی‌دونم، خونه‌ها، بی‌خیال" },
    w: { idioms: "it's not rocket science → کار دشواری نیست، you're pulling my leg → شوخی می‌کنید، over my dead body → تا زنده‌ام چنین اجازه‌ای نمی‌دهم، break a leg → موفق باشید",
      speech: " (3) This tone uses written Persian (نوشتاری: می‌گویم، نمی‌دانم، این را، آنجا، خانه) everywhere, dialogue included; no spoken contractions.",
      zw: "می‌روم، نمی‌دانم، خانه‌ها، بی‌اعتنا" },
    k: { idioms: "it's not rocket science → کار سختی نیست، you're pulling my leg → داری شوخی می‌کنی، over my dead body → اصلاً نمی‌شه، break a leg → موفق باشی",
      speech: " (3) Characters talk in simple, gentle spoken Persian (می‌گم، نمی‌دونم، اینجا), with no slang; narration uses simple written Persian.",
      zw: "می‌ریم، نمی‌دونم، خونه‌ها، بازی‌ها" }
  };
  function faCraft(tone) {
    var e = EX[regOf(tone)];
    return " Work like a professional Persian film subtitler:"
    + " (1) Translate what the speaker means, not the words. Before writing a line, ask how an Iranian would say it in the same situation; if it sounds like translated English (calques such as «از نظر فنی» for technically, «بدون فشار» for no pressure, «هیچ تصوری نداری» for you have no idea, «به حساب ... می‌ذارم» for I'll take that as), rewrite it in genuine Persian."
    + " (2) Idioms, slang, set phrases, insults and sarcasm get the Persian expression with the same force and attitude, never a literal rendering (e.g. " + e.idioms + "). Sarcasm must still sound sarcastic in Persian. These examples only show the method; use the register of the tone below."
    + e.speech + " Choose «تو» or «شما» from the relationship and keep it consistent for the same pair."
    + " (4) Names: their usual Persian spelling, the same every time (Mike → مایک). Leave no English words except brand names normally written in Latin" + (tone === "edu" ? " and the English term in parentheses that the tone below asks for" : "") + "."
    + " (5) Persian punctuation and spelling: ؟ ، ؛ and «» instead of ? , ; and quotes; the half-space (ZWNJ) where standard (" + e.zw + ")."
    + " (6) Return only the translations: no notes, explanations or source text.";
  }
  /* the default (روان) text, kept for older callers */
  var FA_CRAFT = faCraft("natural");
  var TR_CUES = " Each item is a separate timed cue: a sentence running across several items stays split across those same items, each piece in natural word order for the target language; never merge, drop or move words between items.";
  /* where a subtitle line may break: Persian grammar for Persian, a language-neutral rule for every other target */
  var BREAK_FA = " Break lines with \\n only at word boundaries, never before «را» or right after a preposition, a conjunction or an ezafe.";
  var BREAK_NEUTRAL = " Break lines with \\n only at word boundaries and at natural phrase boundaries (never between an article, a preposition or an adjective and the word it belongs to); keep each item within the line count and keep every item aligned with its own cue.";
  function isFa(lang) { return !lang || String(lang).toLowerCase().split(/[-_]/)[0] === "fa"; }
  function breakRule(lang) { return isFa(lang) ? BREAK_FA : BREAK_NEUTRAL; }
  /* R: {lines, cpl} (ZTR.rules), cps: characters per second for this target, lang: target language code (default fa) */
  function fitRule(R, cps, lang) {
    return " Each subtitle must fit in at most " + R.lines + " line(s) of at most " + R.cpl + " characters each (reading speed at most " + cps + " characters per second; half-spaces and diacritics do not count); where an item gives \"max\", its translation must not be longer than that: condense wording if needed." + breakRule(lang);
  }
  var ZPR = { TONES: TONES, FA_CRAFT: FA_CRAFT, faCraft: faCraft, toneReg: regOf, TR_CUES: TR_CUES, BREAK_FA: BREAK_FA, BREAK_NEUTRAL: BREAK_NEUTRAL, breakRule: breakRule, fitRule: fitRule };
  root.ZPR = ZPR;
  if (typeof module !== "undefined" && module.exports) module.exports = ZPR;
})(typeof window !== "undefined" ? window : typeof self !== "undefined" ? self : globalThis);
