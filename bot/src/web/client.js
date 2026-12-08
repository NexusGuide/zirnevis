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
setTimeout(function(){d.querySelectorAll(".toast:not(.bad)").forEach(function(t){t.remove()})},7600);
})();`;

module.exports = { JS };
