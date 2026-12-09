/* The model catalog (table catalog, migration 4): what users can choose. Each entry: display name, description, role
   (translate · stt · proofread · tts), the provider and its model id, the price multiplier, enabled, an ordered list of
   fallbacks that may be on other providers ({provider, model}: when the first one has no usable key or fails, the next
   is tried — for translation as well as speech to text), and who sees it: everyone, or only some users (Telegram ids).
   The "plans" visibility shows an entry to users with an active subscription of one of the plans in its `plans` column
   (plans.js answers through Catalog.planSees).

   The old settings read and write the catalog, so the Telegram admin keeps working:
     models     — the translate entries, "id | title | provider | model | mult | fallbacks" (a fallback "provider:model"
                  is on another provider, a bare model on the same one)
     stt_chain  — the first stt entry: its model and then its fallbacks, as [{svc, model}] */
"use strict";
const { ROLES } = require("./pool");

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/i;
function nowS() { return Math.floor(Date.now() / 1000); }
function jparse(v, d) { try { const x = JSON.parse(v); return x == null ? d : x; } catch { return d; } }

class Catalog {
  constructor(store, pool) { this.store = store; this.pool = pool; }
  get audit() { return this.pool.audit; }
  row(id) { return this.store.get("SELECT * FROM catalog WHERE id=?", String(id || "")); }
  view(r) {
    if (!r) return null;
    return {
      id: r.id, title: r.title, description: r.description, role: r.role, provider: r.provider_id, model: r.model, mult: r.mult,
      enabled: !!r.enabled, fallbacks: jparse(r.fallbacks, []), visibility: r.visibility, users: jparse(r.users, []), plans: jparse(r.plans, []), sort: r.sort
    };
  }
  list(role) { return (role ? this.store.all("SELECT * FROM catalog WHERE role=? ORDER BY sort, id", role) : this.store.all("SELECT * FROM catalog ORDER BY role, sort, id")).map((r) => this.view(r)); }
  get(id) { return this.view(this.row(id)); }
  /* may user `uid` see entry `e`? admins see everything */
  visible(e, uid, admin) {
    if (admin) return true;
    if (e.visibility === "all") return true;
    if (e.visibility === "users") return uid != null && e.users.map(Number).includes(Number(uid));
    return !!(this.planSees && this.planSees(e, uid)); // "plans": an active subscription of one of e.plans (plans.js)
  }
  /* the enabled entries of a role that user `uid` may choose */
  forUser(role, uid, admin) { return this.list(role).filter((e) => e.enabled && this.visible(e, uid, admin)); }
  /* the provider/model pairs to try for entry e, in order */
  targets(e) {
    const out = [{ provider: e.provider, model: e.model }];
    for (const f of e.fallbacks || []) if (f && f.provider && f.model && !out.some((x) => x.provider === f.provider && x.model === f.model)) out.push({ provider: String(f.provider), model: String(f.model) });
    return out;
  }

  /* "provider | model" lines, or [{provider, model}] → a checked list */
  parseFallbacks(v, role, skipCheck) {
    const list = Array.isArray(v) ? v : String(v || "").split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
      const p = l.split("|").map((x) => x.trim());
      if (p.length < 2 || !p[0] || !p[1]) throw new Error("هر خط جایگزین: «سرویس | مدل»");
      return { provider: p[0].toLowerCase(), model: p[1] };
    });
    return list.map((f) => {
      const provider = String(f.provider || "").trim(), model = String(f.model || "").trim();
      if (!provider || !model) throw new Error("هر جایگزین سرویس و مدل لازم دارد.");
      if (!skipCheck) this.checkProvider(provider, role);
      return { provider, model };
    });
  }
  checkProvider(p, role) {
    if (p === "local") { if (role !== "stt") throw new Error("سرویس local فقط برای گفتار به متن است."); return; }
    if (!this.pool.has(p)) throw new Error("سرویس «" + p + "» تعریف نشده؛ اول آن را در «سرویس‌ها و کلیدها» بسازید.");
  }
  /* create or update. e: {id, title, description, role, provider, model, mult, enabled, fallbacks, visibility, users, plans} */
  save(e, who, o = {}) {
    const id = String(e.id || "").trim(), old = this.row(id), t = nowS();
    if (!ID_RE.test(id)) throw new Error("شناسهٔ مدل: ۱ تا ۳۲ حرف انگلیسی، عدد، ‎-‎ یا ‎_‎.");
    const prev = old ? this.view(old) : {};
    const role = e.role != null ? String(e.role) : prev.role || "translate";
    if (!ROLES[role]) throw new Error("کاربرد: translate، stt، proofread یا tts.");
    const provider = e.provider != null ? String(e.provider).trim().toLowerCase() : prev.provider;
    const model = e.model != null ? String(e.model).trim() : prev.model;
    if (!provider || !model) throw new Error("سرویس و نام مدل را بنویسید.");
    if (!o.skipCheck) this.checkProvider(provider, role);
    const mult = e.mult != null && e.mult !== "" ? Number(String(e.mult).replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace("٫", ".")) : prev.mult != null ? prev.mult : 1;
    if (!Number.isFinite(mult) || mult < 0 || mult > 1000) throw new Error("ضریب قیمت باید عددی بین ۰ و ۱۰۰۰ باشد.");
    const fallbacks = e.fallbacks != null ? this.parseFallbacks(e.fallbacks, role, o.skipCheck).filter((f) => !(f.provider === provider && f.model === model)) : prev.fallbacks || [];
    const visibility = e.visibility != null ? String(e.visibility) : prev.visibility || "all";
    if (!["all", "users", "plans"].includes(visibility)) throw new Error("دسترسی: all، users یا plans.");
    const users = e.users != null ? (Array.isArray(e.users) ? e.users : String(e.users).split(/[\s,،]+/)).map((x) => String(x).trim()).filter(Boolean).map((x) => { if (!/^\d{1,20}$/.test(x)) throw new Error("شناسهٔ کاربر «" + x + "» عددی نیست."); return Number(x); }) : prev.users || [];
    const plans = e.plans != null ? (Array.isArray(e.plans) ? e.plans : String(e.plans).split(/[\s,،]+/)).map(String).filter(Boolean) : prev.plans || [];
    const title = e.title != null ? String(e.title).trim().slice(0, 60) : prev.title || id;
    const row = [title || id, e.description != null ? String(e.description).slice(0, 500) : prev.description || "", role, provider, model, mult,
      e.enabled != null ? (e.enabled ? 1 : 0) : old ? old.enabled : 1, JSON.stringify(fallbacks), visibility, JSON.stringify([...new Set(users)]), JSON.stringify(plans)];
    if (old) this.store.run("UPDATE catalog SET title=?, description=?, role=?, provider_id=?, model=?, mult=?, enabled=?, fallbacks=?, visibility=?, users=?, plans=?, updated_at=? WHERE id=?", ...row, t, id);
    else {
      const sort = e.sort != null ? Number(e.sort) : (this.store.get("SELECT COALESCE(MAX(sort),0) AS s FROM catalog").s || 0) + 1;
      this.store.run("INSERT INTO catalog(title,description,role,provider_id,model,mult,enabled,fallbacks,visibility,users,plans,sort,created_at,updated_at,id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", ...row, sort, t, t, id);
    }
    this.audit.log(who, old ? "catalog.update" : "catalog.add", id, old ? prev : undefined, this.get(id));
    return this.get(id);
  }
  delete(id, who) {
    const r = this.row(id);
    if (!r) throw new Error("چنین مدلی در کاتالوگ نیست.");
    this.store.run("DELETE FROM catalog WHERE id=?", r.id);
    this.audit.log(who, "catalog.delete", r.id, this.view(r), null);
  }
  /* one step up (-1) or down (+1) within its role */
  move(id, dir, who) {
    const e = this.get(id);
    if (!e) throw new Error("چنین مدلی در کاتالوگ نیست.");
    const list = this.list(e.role), i = list.findIndex((x) => x.id === id), j = i + (dir < 0 ? -1 : 1);
    if (j < 0 || j >= list.length) return;
    const a = list[i], b = list[j];
    this.store.tx(() => { list.forEach((x, k) => this.store.run("UPDATE catalog SET sort=? WHERE id=?", k === i ? j + 1 : k === j ? i + 1 : k + 1, x.id)); });
    this.audit.log(who, "catalog.move", id, { after: b.id }, { before: b.id, dir: dir < 0 ? "up" : "down", swapped: a.id });
  }

  /* ---------- the old settings ---------- */
  legacyModels() {
    return this.list("translate").map((e) => {
      const m = { id: e.id, title: e.title, provider: e.provider, model: e.model, mult: e.mult };
      if (e.fallbacks.length) m.fb = e.fallbacks.map((f) => (f.provider === e.provider ? f.model : f.provider + ":" + f.model));
      return m;
    });
  }
  /* a fallback token of the old «models» text: "provider:model" when the part before ":" is a provider, else a model of `provider` */
  fbToken(tok, provider) {
    if (tok && typeof tok === "object") return { provider: String(tok.provider || provider), model: String(tok.model || "") };
    const s = String(tok || "").trim(), i = s.indexOf(":");
    if (i > 0 && (this.pool.has(s.slice(0, i).toLowerCase()) || s.slice(0, i) === "local")) return { provider: s.slice(0, i).toLowerCase(), model: s.slice(i + 1) };
    return { provider, model: s };
  }
  /* Settings.set("models", list): translate entries made equal to the list (the order too); an entry's description and
     visibility stay as they were */
  setLegacyModels(list, who) {
    list = (Array.isArray(list) ? list : []).filter((m) => m && m.id && m.model);
    this.store.tx(() => {
      const keep = list.map((m) => String(m.id));
      for (const e of this.list("translate")) if (!keep.includes(e.id)) this.delete(e.id, who);
      list.forEach((m, i) => {
        const provider = String(m.provider || "").toLowerCase();
        const fb = (Array.isArray(m.fb) ? m.fb : []).map((x) => this.fbToken(x, provider)).filter((f) => f.model);
        const ex = this.row(m.id);
        if (ex && ex.role !== "translate") throw new Error("شناسهٔ «" + m.id + "» برای مدل دیگری (" + ex.role + ") به کار رفته.");
        this.save({ id: String(m.id), title: m.title || m.id, role: "translate", provider, model: m.model, mult: m.mult != null ? m.mult : 1, fallbacks: fb }, who, { skipCheck: true });
        this.store.run("UPDATE catalog SET sort=? WHERE id=?", i + 1, String(m.id));
      });
    });
  }
  sttEntry() { return this.list("stt").find((e) => e.enabled) || this.list("stt")[0] || null; }
  legacyChain() {
    const e = this.sttEntry();
    return e && e.enabled ? this.targets(e).map((t) => ({ svc: t.provider, model: t.model })) : [];
  }
  setLegacyChain(chain, who) {
    chain = (Array.isArray(chain) ? chain : []).filter((x) => x && x.svc && x.model);
    const e = this.sttEntry();
    if (!chain.length) { if (e) this.delete(e.id, who); return; }
    const fallbacks = chain.slice(1).map((x) => ({ provider: String(x.svc), model: String(x.model) }));
    if (e) this.save({ id: e.id, provider: chain[0].svc, model: chain[0].model, fallbacks, enabled: true }, who, { skipCheck: true });
    else this.save({ id: this.row("stt") ? "stt-chain" : "stt", title: "گفتار به متن", role: "stt", provider: chain[0].svc, model: chain[0].model, fallbacks }, who, { skipCheck: true });
  }
}

module.exports = { Catalog, ID_RE };
