# Zirnevis bot ⇄ app connection API v1 (shared contract for both branches)

## Connection code (what the admin copies from the bot panel)
- Admin: web panel https://DOMAIN/admin → «اتصال برنامه» → «ساخت کلید» (shows the same values and QR), or in the bot «🛠 مدیریت» (/panel) → «اتصال برنامه» → «کلید تازه» → bot replies with:
  - one connection code: `zfb1.` + base64url(JSON {"u": "<base url, https, no trailing slash>", "k": "<api key>", "n": "<label>"})
  - the same two values separately (Base URL + API key) and a QR image of the code
- Keys: random 32 bytes, base64url, prefix `zfk_`. Stored hashed (sha256) in SQLite with label, created, last_used, revoked. Admin can list/revoke keys from the panel.
- The app accepts either the single code OR base URL + key in two fields.

## HTTP API (JSON, `Authorization: Bearer zfk_...`, CORS allowed for the app's origins incl. capacitor://localhost, https://localhost, http://localhost, and the GitHub Pages origin; errors: {ok:false, error:"code", message:"Persian text"} with 401 bad key, 403 revoked, 413 too large, 429 rate limit)
- GET  /api/v1/info → {ok, version, bot:{id, username}, channels:[{id, title}], default_channel, link_ttl_days, max_upload_mb, models:[{id, title, description, model, mult}], features:{upload:true, links:true, translate:bool}}
  - `models` = the enabled translation entries of the bot's model catalog that the key's owner may see (panel › کاتالوگ مدل‌ها; an entry can be for everyone or for some users only)
- POST /api/v1/uploads {name, size, mime, kind:"video"|"subtitle"|"document", caption?, channel?, thumb?} → {ok, id, chunk_size}
- PUT  /api/v1/uploads/{id}  headers `Upload-Offset: N`, body = raw bytes → {ok, offset}   (resumable: GET /api/v1/uploads/{id} → {ok, offset, size})
- POST /api/v1/uploads/{id}/finish → {ok, chat_id, message_id, link: "https://t.me/<bot>?start=<signed code>", post_url?}
- POST /api/v1/links {chat_id, message_ids:[..], days?} → {ok, link}
- POST /api/v1/translate {segments:[{id, text}], src:"en", settings:{series?, tone?, style?, context?, profanity?, glossary?, model?, normalize?}} → {ok, job}  ; GET /api/v1/jobs/{job} → {ok, status:"queued"|"running"|"done"|"failed", progress:0..1, segments?:[{id, fa}], cost?}
  - settings: `tone` = a tone id of zf-prompt.js; `style` = faithful | balanced | free; `context` = text about the video (≤ 1500 characters); `profanity` = "soften"; `model` = a model id of the bot's catalog (GET /info › models) or the provider model name of one of its entries; anything unknown is ignored (the bot's default model / tone / style).
  (translate is only advertised when the operator enabled it; jobs bill the key owner's credits.)
