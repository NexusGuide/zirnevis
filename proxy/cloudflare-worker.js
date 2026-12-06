// CORS proxy for OpenAI-compatible providers that block browser requests.
// Deploy on Cloudflare Workers (free plan is enough), then in the app set
// Base URL = https://<your-worker>.workers.dev/v1  and keep your provider's API key as usual.
//
// TARGET: the provider's origin. Change it, or set a TARGET variable in the Worker settings.
// ALLOW_ORIGIN: who may call this proxy ("*" = anyone). Set it to your app's origin to keep others out,
// e.g. "https://hark.com" or "https://nexusguide.github.io".

const DEFAULT_TARGET = "https://api.cantrustai.xyz";

export default {
  async fetch(request, env) {
    const target = (env.TARGET || DEFAULT_TARGET).replace(/\/+$/, "");
    const allow = env.ALLOW_ORIGIN || "*";
    const origin = request.headers.get("Origin") || "";
    const allowOrigin = allow === "*" ? "*" : (allow.split(",").map(s => s.trim()).includes(origin) ? origin : "");
    const cors = {
      "Access-Control-Allow-Origin": allowOrigin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": request.headers.get("Access-Control-Request-Headers") || "Authorization, Content-Type",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
    };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (!allowOrigin) return new Response("Origin not allowed", { status: 403, headers: cors });

    const url = new URL(request.url);
    const upstream = target + url.pathname + url.search;
    const headers = new Headers(request.headers);
    ["Origin", "Referer", "Host", "Cookie"].forEach(h => headers.delete(h));

    let res = await fetch(upstream, {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
    });
    // Some providers list models at /api/v1/models instead of /v1/models.
    if (res.status === 404 && request.method === "GET" && /\/v1\/models\/?$/.test(url.pathname)) {
      res = await fetch(target + "/api/v1/models" + url.search, { headers });
    }
    const out = new Headers(res.headers);
    Object.entries(cors).forEach(([k, v]) => out.set(k, v));
    out.delete("Access-Control-Allow-Credentials");
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
  },
};
