// CORS proxy for the zirnevis app. Deploy on Cloudflare Workers (the free plan is enough).
//
// 1) OpenAI-compatible providers that block browser requests:
//    in the app set Base URL = https://<your-worker>.workers.dev/v1 and keep your provider's API key as usual.
//    TARGET: the provider's origin. Change DEFAULT_TARGET, or set a TARGET variable in the Worker settings.
//
// 2) Subtitle sources (OpenSubtitles, SubDL) for «پیدا کردن زیرنویس آنلاین»:
//    in the app's «تنظیمات» → «جستجوی زیرنویس آنلاین» set the proxy to https://<your-worker>.workers.dev
//    The app then calls  https://<your-worker>.workers.dev/x?url=<encoded full URL>
//    Only the hosts in SUB_HOSTS are forwarded, so the Worker cannot be used as an open proxy.
//
// ALLOW_ORIGIN: who may call this proxy, comma-separated ("*" = anyone, not recommended: then anybody can relay through
// your Worker). Unset = DEFAULT_ORIGINS below: the GitHub Pages copy of the app and the Android app (https://localhost).
// Hosting the app somewhere else? Add that origin, e.g. "https://nexusguide.github.io,https://example.com".

const DEFAULT_TARGET = "https://api.cantrustai.xyz";
const DEFAULT_ORIGINS = "https://nexusguide.github.io,https://localhost,http://localhost";
const MAX_REDIRECTS = 5;

// exact host, or any subdomain of it
const SUB_HOSTS = ["opensubtitles.com", "opensubtitles.org", "subdl.com"];
const SUB_UA = "zirnevis v1.0";

function hostAllowed(host) {
  host = String(host || "").toLowerCase();
  return SUB_HOSTS.some((h) => host === h || host.endsWith("." + h));
}

export default {
  async fetch(request, env) {
    const target = (env.TARGET || DEFAULT_TARGET).replace(/\/+$/, "");
    const allow = env.ALLOW_ORIGIN || DEFAULT_ORIGINS;
    const origin = request.headers.get("Origin") || "";
    const allowOrigin = allow === "*" ? "*" : (allow.split(",").map(s => s.trim()).includes(origin) ? origin : "");
    const cors = {
      "Access-Control-Allow-Origin": allowOrigin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": request.headers.get("Access-Control-Request-Headers") || "Authorization, Content-Type",
      "Access-Control-Expose-Headers": "X-Auth-Token, Content-Disposition",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
    };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    // No Origin header = not a browser page (the Android app's native HTTP, curl). CORS can't protect
    // those anyway, so let them through; only browser pages from unlisted origins are refused.
    if (!allowOrigin && origin) return new Response("Origin not allowed: " + (origin || "(none)") + ". Add it to the Worker's ALLOW_ORIGIN variable.", { status: 403, headers: cors });

    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    ["Origin", "Referer", "Host", "Cookie"].forEach(h => headers.delete(h));

    let res;
    if (url.pathname === "/x") {
      // subtitle sources: forward to an allowed host only
      let dest;
      try { dest = new URL(url.searchParams.get("url") || ""); } catch (e) { return new Response("Bad url", { status: 400, headers: cors }); }
      if (dest.protocol !== "https:" || !hostAllowed(dest.hostname)) return new Response("Host not allowed", { status: 403, headers: cors });
      // api.opensubtitles.com wants the app's own User-Agent (browsers cannot set it, so the app sends X-User-Agent);
      // the legacy rest.opensubtitles.org sits behind a bot check that only lets browser-like agents through
      if (/(^|\.)opensubtitles\.org$/i.test(dest.hostname)) headers.set("User-Agent", request.headers.get("User-Agent") || "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36");
      else headers.set("User-Agent", headers.get("X-User-Agent") || SUB_UA);
      // redirects are followed by hand so a redirect can never lead outside SUB_HOSTS
      const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();
      for (let hop = 0; ; hop++) {
        res = await fetch(dest.toString(), { method: request.method, headers, body, redirect: "manual" });
        const loc = res.status >= 300 && res.status < 400 ? res.headers.get("Location") : null;
        if (!loc) break;
        if (hop >= MAX_REDIRECTS) return new Response("Too many redirects", { status: 502, headers: cors });
        let next;
        try { next = new URL(loc, dest); } catch (e) { return new Response("Bad redirect", { status: 502, headers: cors }); }
        if (next.protocol !== "https:" || !hostAllowed(next.hostname)) return new Response("Redirect to a host that is not allowed", { status: 403, headers: cors });
        dest = next;
      }
    } else {
      const upstream = target + url.pathname + url.search;
      res = await fetch(upstream, {
        method: request.method,
        headers,
        body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
      });
      // Some providers list models at /api/v1/models instead of /v1/models.
      if (res.status === 404 && request.method === "GET" && /\/v1\/models\/?$/.test(url.pathname)) {
        res = await fetch(target + "/api/v1/models" + url.search, { headers });
      }
    }
    const out = new Headers(res.headers);
    Object.entries(cors).forEach(([k, v]) => out.set(k, v));
    out.delete("Access-Control-Allow-Credentials");
    out.delete("Set-Cookie");
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
  },
};
