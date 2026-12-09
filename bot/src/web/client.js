/* The panel's only script, served from /admin/static/panel.js (CSP script-src 'self'). Everything works without it;
   it adds: the theme switch (a cookie the server reads, so there is no flash), closing toasts / dialogs / the drawer,
   Escape to close, a spinner on submit (no double posts), copy buttons, and auto-submit for filter selects.
   window.zbApi(path, {method, body}) calls the JSON routes under /api/admin/* with the session's CSRF token (from
   <meta name="zb-csrf">) in the X-CSRF header; CSP connect-src 'self' allows it. */
"use strict";

const JS = `(function(){
var d=document,root=d.documentElement;root.classList.add("js");
function closest(el,sel){while(el&&el.nodeType===1){if(el.matches(sel))return el;el=el.parentNode}return null}
function setTheme(t){root.setAttribute("data-theme",t);d.cookie="zb_theme="+t+"; Path=/admin; Max-Age=31536000; SameSite=Strict"+(location.protocol==="https:"?"; Secure":"")}
d.addEventListener("click",function(e){
  var t=e.target;
  var th=closest(t,"[data-theme-toggle]");
  if(th){e.preventDefault();var cur=root.getAttribute("data-theme")||(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");setTheme(cur==="dark"?"light":"dark");return}
  var x=closest(t,"[data-close]");
  if(x){e.preventDefault();var det=closest(x,"details");if(det)det.removeAttribute("open");var to=closest(x,".toast");if(to)to.remove();return}
  var cp=closest(t,"[data-copy]");
  if(cp){e.preventDefault();var src=d.getElementById(cp.getAttribute("data-copy"));if(src&&navigator.clipboard){navigator.clipboard.writeText(src.textContent.trim()).then(function(){var o=cp.innerHTML;cp.textContent="کپی شد ✓";setTimeout(function(){cp.innerHTML=o},1600)})}return}
  var nl=closest(t,".side-nav a");
  if(nl){var nt=d.getElementById("nav-toggle");if(nt)nt.checked=false}
});
d.addEventListener("keydown",function(e){
  if(e.key!=="Escape")return;
  d.querySelectorAll("details.confirm[open]").forEach(function(x){x.removeAttribute("open")});
  var nt=d.getElementById("nav-toggle");if(nt)nt.checked=false;
});
d.addEventListener("toggle",function(e){
  var det=e.target;if(det.tagName!=="DETAILS"||!det.open||!det.classList.contains("confirm"))return;
  var f=det.querySelector(".modal [autofocus], .modal .btn-ghost");if(f)setTimeout(function(){f.focus()},30);
},true);
d.addEventListener("submit",function(e){
  var f=e.target;if(f.method&&f.method.toLowerCase()!=="post")return;
  var b=e.submitter||f.querySelector("button[type=submit],button:not([type])");
  setTimeout(function(){if(b){b.classList.add("is-loading");b.setAttribute("aria-busy","true")}},0);
});
d.addEventListener("change",function(e){var s=closest(e.target,"[data-autosubmit]");if(s&&s.form)s.form.submit()});
d.addEventListener("DOMContentLoaded",function(){var on=d.querySelector(".nav-item.on");if(on&&on.scrollIntoView)on.scrollIntoView({block:"nearest"})});
window.zbApi=function(path,o){o=o||{};var m=d.querySelector('meta[name="zb-csrf"]'),h={"X-CSRF":m?m.content:""};if(o.body!==undefined)h["Content-Type"]="application/json";
  return fetch(path,{method:o.method||"GET",headers:h,credentials:"same-origin",body:o.body!==undefined?JSON.stringify(o.body):undefined}).then(function(r){return r.json().then(function(j){if(!r.ok){var er=new Error(j&&j.message||r.status);er.status=r.status;er.body=j;throw er}return j})})};
/* ---- phase 1: model lists, add to catalog, connection tests (JSON routes under /api/admin/*) ---- */
function h(tag,cls,text){var e=d.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=String(text);return e}
function fa(n){return String(n).replace(/[0-9]/g,function(x){return "۰۱۲۳۴۵۶۷۸۹"[x]})}
function badge(text,tone){return h("span","badge "+(tone||"plain"),text)}
function put(el,node){if(!el)return;el.textContent="";if(node)el.appendChild(node)}
function errBox(e){var a=h("div","alert bad compact");a.setAttribute("role","alert");a.appendChild(h("div","a-body",(e&&e.message)||"خطا"));return a}
function busy(b,on){if(!b)return;b.disabled=!!on;b.classList.toggle("is-loading",!!on);if(on)b.setAttribute("aria-busy","true");else b.removeAttribute("aria-busy")}
function tbl(head,rows){var w=h("div","table-wrap"),t=h("table","table cards"),th=h("thead"),tr=h("tr"),tb=h("tbody");
  head.forEach(function(x){tr.appendChild(h("th",null,x))});th.appendChild(tr);t.appendChild(th);
  rows.forEach(function(r){var row=h("tr");r.forEach(function(c,i){var td=h("td",i===0?"primary":null),cv=h("div","cv");td.setAttribute("data-label",head[i]||"");(Array.isArray(c)?c:[c]).forEach(function(x){if(x==null)return;cv.appendChild(typeof x==="string"?d.createTextNode(x):x)});td.appendChild(cv);row.appendChild(td)});tb.appendChild(row)});
  t.appendChild(tb);w.appendChild(t);return w}
var STEP_FA={models:"لیست مدل‌ها",chat:"گفتگو",stt:"گفتار به متن"};
function stepBadge(s){return s.skipped?badge("اجرا نشد","plain"):s.ok?badge("موفق","good"):badge("ناموفق","bad")}
function stepsNode(res){var ul=h("ul","list test-steps");(res.steps||[]).forEach(function(s){var li=h("li"),g=h("div","grow");
  li.appendChild(stepBadge(s));g.appendChild(h("span","strong",(STEP_FA[s.step]||s.step)+" "));g.appendChild(h("span","small",s.fa||""));
  if(s.detail&&!s.ok)g.appendChild(h("span","cell-sub ltr",s.detail));li.appendChild(g);
  li.appendChild(h("span","meta ltr",(s.status?"HTTP "+s.status+" · ":"")+(s.ms?fa(s.ms)+" ms":"")+(s.path?" · "+s.path:"")));ul.appendChild(li)});return ul}
function keyState(k){if(!k)return badge("—");if(!k.enabled)return badge("خاموش","plain");if(k.state==="disabled")return badge("غیرفعال (خطا)","bad");if(k.state==="cooling")return badge("در استراحت","warn");return badge("سالم","good")}
function testKey(b,body,out){busy(b,true);put(out,h("p","small muted","در حال تست…"));
  zbApi("/api/admin/keys/test",{method:"POST",body:body}).then(function(j){var box=h("div");var top=h("div","btn-row");top.appendChild(j.result.ok?badge("اتصال سالم است","good"):badge("مشکل دارد","bad"));top.appendChild(h("span","small muted","وضعیت کلید: "));top.appendChild(keyState(j.key));box.appendChild(top);box.appendChild(stepsNode(j.result));put(out,box)})
  .catch(function(e){put(out,errBox(e))}).then(function(){busy(b,false)})}
d.addEventListener("click",function(e){
  var t=e.target,b;
  if((b=closest(t,"[data-test-key]"))){e.preventDefault();var id=b.getAttribute("data-test-key");testKey(b,{key:Number(id)},d.getElementById("test-"+id));return}
  if((b=closest(t,"[data-test-custom]"))){e.preventDefault();var k=d.getElementById("f_t_key"),m=d.getElementById("f_t_model"),st=d.getElementById("f_t_stt");testKey(b,{key:Number(k&&k.value),model:m?m.value.trim():"",sttModel:st?st.value.trim():""},d.getElementById("test-custom"));return}
  if((b=closest(t,"[data-test-all]"))){e.preventDefault();var out=d.getElementById("test-all-out");busy(b,true);put(out,h("p","small muted","در حال تست همهٔ کلیدها… (چند کلید هم‌زمان)"));
    zbApi("/api/admin/keys/test-all",{method:"POST",body:{}}).then(function(j){
      if(!j.results.length){put(out,h("p","small muted","کلید روشنی برای تست نیست."));return}
      var rows=j.results.map(function(r){var steps={};((r.result&&r.result.steps)||[]).forEach(function(s){steps[s.step]=s});
        var cell=function(n){var s=steps[n];if(!s)return r.error?badge("—"):badge("—","plain");var w=h("span");w.appendChild(stepBadge(s));if(s.ms)w.appendChild(h("span","cell-sub ltr",fa(s.ms)+" ms"+(s.status?" · "+s.status:"")));if(!s.ok&&!s.skipped)w.appendChild(h("span","cell-sub",s.fa));return w};
        var who=h("span");who.appendChild(h("span","cell-title",r.providerName||r.provider));who.appendChild(h("span","cell-sub ltr",(r.key&&r.key.label?r.key.label+" ":"")+(r.key?r.key.mask:"")));
        return [who,cell("models"),cell("chat"),cell("stt"),r.error?[badge("خطا","bad"),h("span","cell-sub",r.error)]:[r.result.ok?badge("سالم","good"):badge("مشکل دارد","bad"),keyState(r.key)]]});
      var box=h("div");box.appendChild(h("p","small muted",fa(j.results.length)+" کلید در "+fa(Math.round(j.ms/100)/10)+" ثانیه. برای دیدن وضعیت تازه، صفحه را تازه کنید."));box.appendChild(tbl(["کلید","لیست مدل‌ها","گفتگو","گفتار به متن","نتیجه"],rows));put(out,box)})
    .catch(function(er){put(out,errBox(er))}).then(function(){busy(b,false)});return}
  if((b=closest(t,"[data-fetch-models]"))){e.preventDefault();var pid=b.getAttribute("data-fetch-models"),o2=d.getElementById("models-"+pid);busy(b,true);put(o2,h("p","small muted","در حال دریافت لیست مدل‌ها…"));
    zbApi("/api/admin/providers/models?provider="+encodeURIComponent(pid)).then(function(j){modelsUi(o2,pid,j)}).catch(function(er){put(o2,errBox(er))}).then(function(){busy(b,false)});return}
  if((b=closest(t,"[data-add-model]"))){e.preventDefault();var row=closest(b,"tr"),sel=row&&row.querySelector("select");busy(b,true);
    zbApi("/api/admin/catalog/add",{method:"POST",body:{provider:b.getAttribute("data-provider"),model:b.getAttribute("data-add-model"),role:sel?sel.value:""}}).then(function(j){var a=h("a",null,"اضافه شد ✓ ("+j.entry.id+")");a.href="/admin/catalog?edit="+encodeURIComponent(j.entry.id)+"#cat-form";var p=b.parentNode;p.textContent="";p.appendChild(a)})
    .catch(function(er){busy(b,false);b.parentNode.appendChild(errBox(er))});return}
});
var KINDS=[["","همه"],["text","متنی (ترجمه)"],["stt","گفتار به متن"],["tts","متن به گفتار"],["vision","تصویر می‌فهمد"],["audio","صدا می‌فهمد"],["other","دیگر"]];
function modelsUi(out,pid,j){
  var box=h("div"),bar=h("div","toolbar"),q=h("input","input"),k=h("select","select"),n=h("span","small muted"),list=h("div");
  q.type="search";q.placeholder="جست‌وجوی مدل…";q.setAttribute("aria-label","جست‌وجوی مدل");q.dir="ltr";
  KINDS.forEach(function(x){var o=h("option",null,x[1]);o.value=x[0];k.appendChild(o)});k.setAttribute("aria-label","کاربرد");
  var s1=h("div","search");s1.appendChild(q);bar.appendChild(s1);bar.appendChild(k);bar.appendChild(n);box.appendChild(bar);box.appendChild(list);
  function match(m){var f=k.value,c=m.caps||{};if(f==="vision"||f==="audio"){if(!c[f])return false}else if(f==="other"){if(["text","stt","tts"].indexOf(c.kind)>=0)return false}else if(f&&c.kind!==f)return false;
    var s=q.value.trim().toLowerCase();return !s||(m.model+" "+(m.name||"")).toLowerCase().indexOf(s)>=0}
  function draw(){var all=j.models.filter(match),show=all.slice(0,300);n.textContent=fa(all.length)+" از "+fa(j.models.length)+" مدل"+(all.length>show.length?" (۳۰۰ تای اول)":"");
    if(!show.length){put(list,h("p","small muted","مدلی با این جست‌وجو نیست."));return}
    put(list,tbl(["مدل","کاربرد (حدس)","اطلاعات",""],show.map(function(m){var c=m.caps||{},nm=h("span");nm.appendChild(h("span","mono small",m.model));if(m.name)nm.appendChild(h("span","cell-sub",m.name));
      var kind=h("span");kind.appendChild(badge(m.kind,c.kind==="text"?"info":c.kind==="stt"?"brand":c.kind==="tts"?"warn":"plain"));if(c.vision){kind.appendChild(d.createTextNode(" "));kind.appendChild(badge("تصویر","plain"))}if(c.audio){kind.appendChild(d.createTextNode(" "));kind.appendChild(badge("صدا","plain"))}
      var info=[];if(m.ctx)info.push(fa(m.ctx)+" توکن");if(m.price)info.push("$"+m.price[0]+" / $"+m.price[1]+" هر میلیون");if(m.owner)info.push(m.owner);if(m.active===false)info.push("غیرفعال در سرویس");
      var act=h("span","btn-row");
      if(m.inCatalog)act.appendChild(badge("در کاتالوگ","good"));
      else{var r=h("select","select");[["translate","ترجمه"],["stt","گفتار به متن"],["proofread","بازبینی"],["tts","متن به گفتار"]].forEach(function(x){var o=h("option",null,x[1]);o.value=x[0];r.appendChild(o)});r.value=c.kind==="stt"?"stt":c.kind==="tts"?"tts":"translate";r.setAttribute("aria-label","کاربرد در کاتالوگ");
        var ab=h("button","btn btn-secondary btn-sm","افزودن به کاتالوگ");ab.type="button";ab.setAttribute("data-add-model",m.model);ab.setAttribute("data-provider",pid);act.appendChild(r);act.appendChild(ab)}
      return [nm,kind,h("span","small",info.join(" · ")||"—"),act]})))}
  q.addEventListener("input",draw);k.addEventListener("change",draw);
  box.insertBefore(h("p","small muted","از "+j.url+" در "+fa(j.ms)+" ms"),bar);draw();put(out,box)}
/* ---- phase 4B: texts editor — variable chips insert into the field, live preview with sample values ---- */
var txS=null;function txSamples(){if(txS)return txS;var f=d.querySelector("[data-tx-samples]");try{txS=JSON.parse(f?f.getAttribute("data-tx-samples"):"{}")}catch(e){txS={}}return txS}
function txRender(el){var out=d.querySelector('[data-tx-prev-for="'+el.id+'"]');if(!out)return;var S=txSamples(),v=el.value||el.getAttribute("placeholder")||"";
  var t=v.replace(/\\{(\\w+)\\}/g,function(m,k){return S[k]!=null?S[k]:"«"+k+"»"}),b;
  if(el.tagName==="INPUT"){b=h("span","chip",t)}
  else{b=h("div","bubble pre-wrap");if(el.getAttribute("data-html")){b.innerHTML=t.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/&lt;(\\/?)(b|i|u|s|code)&gt;/g,"<$1$2>")}else b.textContent=t}
  var w=h("div","tg-preview");w.appendChild(b);put(out,w)}
d.querySelectorAll("[data-preview]").forEach(txRender);
d.addEventListener("input",function(e){var el=closest(e.target,"[data-preview]");if(el)txRender(el)});
d.addEventListener("click",function(e){var c=closest(e.target,"[data-tx-var]");if(!c)return;e.preventDefault();var el=d.getElementById(c.getAttribute("data-for"));if(!el)return;
  var v=c.getAttribute("data-tx-var"),a=el.selectionStart!=null?el.selectionStart:el.value.length,z=el.selectionEnd!=null?el.selectionEnd:a;
  if(!el.value&&el.getAttribute("placeholder")){el.value=el.getAttribute("placeholder");a=z=el.value.length}
  el.value=el.value.slice(0,a)+v+el.value.slice(z);el.focus();try{el.setSelectionRange(a+v.length,a+v.length)}catch(x){}txRender(el)});
/* ---- phase 4B: a running broadcast's counts refresh by themselves ---- */
var bcp=d.querySelector("[data-bc-poll]");
if(bcp&&bcp.getAttribute("data-bc-poll")){var bid=bcp.getAttribute("data-bc-poll"),poll=function(){zbApi("/api/admin/broadcasts/get?id="+encodeURIComponent(bid)).then(function(j){var v=j.broadcast,c=v.counts;
  ["sent","pending","blocked","failed"].forEach(function(k){d.querySelectorAll('[data-bc-k="'+k+'"]').forEach(function(e){e.textContent=fa(c[k])})});
  d.querySelectorAll('[data-bc-k="bar"]').forEach(function(e){e.value=Math.round(v.progress*100)});
  if(v.status==="running")setTimeout(poll,3000);else location.reload()}).catch(function(){setTimeout(poll,10000)})};setTimeout(poll,3000)}
setTimeout(function(){d.querySelectorAll(".toast:not(.bad)").forEach(function(t){t.remove()})},7600);
})();`;

module.exports = { JS };
