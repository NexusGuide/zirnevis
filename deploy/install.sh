#!/usr/bin/env bash
# نصب یک‌خطی ربات «زیرنویس فارسی» روی یک سرور لینوکس (Ubuntu/Debian/…):
#
#   curl -fsSL https://raw.githubusercontent.com/NexusGuide/zirnevis-install/main/install.sh | sudo bash
#
# فقط دامنه پرسیده می‌شود (رکورد A آن به IP همین سرور). نصب‌کننده گواهی SSL را می‌گیرد (Caddy، Let's Encrypt)، منتظر
# می‌ماند تا https://DOMAIN بالا بیاید و یک لینک یک‌بارمصرف https://DOMAIN/admin/setup/… (۲۴ ساعت) چاپ می‌کند. با آن
# نام کاربری و رمز مدیر را می‌سازید و بقیه (توکن ربات، ادمین، کلیدها، قیمت‌ها، گفتار به متن، پشتیبان، به‌روزرسانی)
# از پنل وب https://DOMAIN/admin انجام می‌شود.
#
# این فایل چیزی از مخزن اصلی (که ممکن است خصوصی باشد) دانلود نمی‌کند: docker-compose.yml و Caddyfile و دستیار zbot
# همین‌جا هستند و ربات از ایمیج عمومی ghcr.io/nexusguide/zirnevis-bot می‌آید.
# اجرای دوباره = به‌روزرسانی (تنظیمات قبلی حفظ می‌شود).
#
# بدون پرسش (مثلاً در cloud-init):  DOMAIN=bot.example.com ZBOT_NONINTERACTIVE=1 bash install.sh
# متغیرهای اختیاری: ZBOT_DIR (پیش‌فرض /opt/zirnevis-bot)، BOT_TAG (پیش‌فرض latest)، ZBOT_SKIP_WAIT=1 (منتظر SSL نماند)،
#   LOCAL_API=1 + TELEGRAM_API_ID + TELEGRAM_API_HASH (فایل تا ۲۰۰۰ MB؛ بعداً هم با «zbot localapi»)،
#   و برای نصب‌های خودکار قدیمی: BOT_TOKEN، ADMIN_IDS، STORAGE_CHANNEL، LINK_SECRET، DEEPSEEK_API_KEY، GROQ_API_KEY
#   (همه از پنل وب هم تنظیم می‌شوند و مقدار پنل بر .env مقدم است)
set -euo pipefail

ZBOT_DIR="${ZBOT_DIR:-/opt/zirnevis-bot}"
ZBOT_BIN="${ZBOT_BIN:-/usr/local/bin/zbot}"
IMAGE="ghcr.io/nexusguide/zirnevis-bot"
DRY="${ZBOT_DRY_RUN:-}"   # tests: write the files only, no root, no Docker, no systemd

say() { printf '%s\n' "$*"; }
die() { printf '❌ %s\n' "$*" >&2; exit 1; }
can_ask() { [ -z "${ZBOT_NONINTERACTIVE:-}" ] && [ -r /dev/tty ] && [ -w /dev/tty ]; }
# ask VAR "question" [default] — keeps a value already in the environment
ask() {
  local var="$1" q="$2" def="${3:-}" val=""
  if [ -n "${!var:-}" ]; then return 0; fi
  if can_ask; then read -r -p "$q" val < /dev/tty || true; fi
  printf -v "$var" '%s' "${val:-$def}"
}
yes_no() { # yes_no "question" default(y|n)
  local a=""
  if can_ask; then read -r -p "$1" a < /dev/tty || true; fi
  a="${a:-$2}"
  case "$a" in [yY]*|بله|آره) return 0 ;; *) return 1 ;; esac
}
rand_secret() { head -c 32 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n'; }
# ZBOT_MASTER_KEY (base64 of 32 bytes) encrypts the provider API keys in bot.db: keep the one in .env or the environment;
# else adopt data/master.key that a bot without it generated; else a new one
master_key_value() {
  local k="${ZBOT_MASTER_KEY:-}"
  [ -n "$k" ] || k="$(env_get ZBOT_MASTER_KEY)"
  if [ -z "$k" ] && [ -f "$ZBOT_DIR/data/master.key" ]; then k="$(tr -d '[:space:]' < "$ZBOT_DIR/data/master.key")"; fi
  [ -n "$k" ] || k="$(head -c 32 /dev/urandom | base64 | tr -d '\n')"
  printf '%s' "$k"
}
clean_domain() { printf '%s' "$1" | tr -d '[:space:]' | tr 'A-Z' 'a-z' | sed -E 's#^https?://##; s#/.*$##; s#:.*$##'; }
valid_domain() { [[ "$1" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]]; }
env_get() { [ -f "$ZBOT_DIR/.env" ] && sed -nE "s/^$1=(.*)$/\1/p" "$ZBOT_DIR/.env" | tail -n1 || true; }
env_set() { # env_set KEY VALUE — replace or append in .env
  local k="$1" v="$2" f="$ZBOT_DIR/.env"
  if grep -qE "^$k=" "$f"; then
    local tmp; tmp="$(mktemp)"; awk -v k="$k" -v v="$v" 'BEGIN{FS=OFS="="} $1==k{print k"="v; next} {print}' "$f" > "$tmp" && cat "$tmp" > "$f" && rm -f "$tmp"
  else printf '%s=%s\n' "$k" "$v" >> "$f"; fi
}

if [ -z "$DRY" ]; then
  [ "$(id -u)" -eq 0 ] || die "با دسترسی root اجرا کنید:  curl -fsSL …/install.sh | sudo bash"
fi

say "🤖 نصب ربات «زیرنویس فارسی» در $ZBOT_DIR"

# ---------- Docker ----------
if [ -z "$DRY" ]; then
  if ! command -v docker >/dev/null 2>&1; then
    say "Docker نصب نیست؛ نصب از get.docker.com …"
    curl -fsSL https://get.docker.com | sh || die "نصب Docker نشد. Docker را دستی نصب کنید و دوباره اجرا کنید."
  fi
  if command -v systemctl >/dev/null 2>&1; then systemctl enable --now docker >/dev/null 2>&1 || true; fi
  if ! docker compose version >/dev/null 2>&1; then
    if command -v apt-get >/dev/null 2>&1; then apt-get update -qq && apt-get install -y -qq docker-compose-plugin || true; fi
    docker compose version >/dev/null 2>&1 || die "docker compose (v2) پیدا نشد. بستهٔ docker-compose-plugin را نصب کنید."
  fi
fi

mkdir -p "$ZBOT_DIR/data"
cd "$ZBOT_DIR"

# ---------- files (the same text as deploy/docker-compose.yml and deploy/Caddyfile in the repo) ----------
write_files() {
cat > "$ZBOT_DIR/docker-compose.yml" <<'ZBOT_COMPOSE'
# ربات «زیرنویس فارسی» — نوشته‌شده به‌دست deploy/install.sh در /opt/zirnevis-bot (همین متن داخل install.sh هم هست)
# پروفایل‌ها با COMPOSE_PROFILES در .env روشن می‌شوند: https (Caddy برای دامنه) و localapi (سرور Bot API شخصی، فایل تا ۲۰۰۰ MB)
services:
  bot:
    image: ghcr.io/nexusguide/zirnevis-bot:${BOT_TAG:-latest}
    restart: unless-stopped
    env_file: .env
    environment:
      DATA_DIR: /data
      PORT: "8080"
    volumes:
      - ./data:/data
      # حالت local سرور Bot API: getFile مسیر فایل روی همین volume را می‌دهد
      - bot-api-data:/var/lib/telegram-bot-api:ro
    ports:
      - "${API_BIND:-127.0.0.1}:${API_PORT:-8080}:8080"
    logging:
      driver: json-file
      options: { max-size: "10m", max-file: "3" }

  telegram-bot-api:
    image: aiogram/telegram-bot-api:latest
    restart: unless-stopped
    profiles: ["localapi"]
    environment:
      TELEGRAM_API_ID: ${TELEGRAM_API_ID:-}
      TELEGRAM_API_HASH: ${TELEGRAM_API_HASH:-}
      TELEGRAM_LOCAL: "1"
    # با کاربر uid 1000 (همان کاربر ربات) اجرا می‌شود: پوشه‌هایی که telegram-bot-api می‌سازد فقط برای صاحبشان خواناست و
    # ربات ویدیوهای تا ۲۰۰۰ MB را مستقیم از همین volume می‌خواند (گفتار به متن)
    entrypoint:
      - /bin/sh
      - -c
      - >-
        (grep -q '^zbot:' /etc/passwd || adduser -D -H -u 1000 zbot) &&
        chown -R zbot /var/lib/telegram-bot-api /tmp/telegram-bot-api &&
        exec telegram-bot-api --local --http-port=8081 --dir=/var/lib/telegram-bot-api --temp-dir=/tmp/telegram-bot-api
        --api-id="$$TELEGRAM_API_ID" --api-hash="$$TELEGRAM_API_HASH" --username=zbot --groupname="$$(id -gn zbot)"
    volumes:
      - bot-api-data:/var/lib/telegram-bot-api
    expose:
      - "8081"

  caddy:
    image: caddy:2
    restart: unless-stopped
    profiles: ["https"]
    depends_on:
      - bot
    ports:
      - "80:80"
      - "443:443"
      - "443:443/udp"
    environment:
      DOMAIN: ${DOMAIN:-localhost}
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
      - caddy-config:/config

volumes:
  bot-api-data:
  caddy-data:
  caddy-config:
ZBOT_COMPOSE

cat > "$ZBOT_DIR/Caddyfile" <<'ZBOT_CADDY'
# HTTPS خودکار (Let's Encrypt) برای API ربات؛ CORS را خود ربات می‌دهد. (همین متن داخل install.sh هم هست)
{
	servers {
		timeouts {
			read_body 2h
			read_header 30s
			write 2h
			idle 10m
		}
	}
}

{$DOMAIN} {
	request_body {
		max_size 2100MB
	}
	reverse_proxy bot:8080 {
		flush_interval -1
		transport http {
			dial_timeout 30s
			response_header_timeout 2h
			read_timeout 2h
			write_timeout 2h
		}
	}
}
ZBOT_CADDY
}

write_zbot() {
cat > "$ZBOT_BIN" <<'ZBOT_HELPER'
#!/usr/bin/env bash
# zbot — دستیار ربات «زیرنویس فارسی»
set -euo pipefail
ZBOT_DIR="${ZBOT_DIR:-__ZBOT_DIR__}"
cd "$ZBOT_DIR" || { echo "پوشهٔ $ZBOT_DIR پیدا نشد" >&2; exit 1; }
dc() { docker compose "$@"; }
node_bot() { dc exec -T bot node --disable-warning=ExperimentalWarning "$@"; }
envv() { sed -nE "s/^$1=(.*)$/\1/p" .env | tail -n1; }
do_update() {
  dc pull
  dc up -d --remove-orphans
  docker image prune -f >/dev/null 2>&1 || true
  img="$(docker inspect --format '{{index .RepoDigests 0}}' "$(dc images -q bot | head -n1)" 2>/dev/null || echo bot)"
  printf '{"at":%s,"ok":true,"image":"%s"}\n' "$(date +%s)" "$img" > data/update-status.json
  chown 1000:1000 data/update-status.json 2>/dev/null || true
  echo "✅ به‌روز شد: $img"
}
case "${1:-help}" in
  status|ps) dc ps ;;
  logs) dc logs -f --tail="${2:-200}" "${3:-bot}" ;;
  update) do_update ;;
  panel-update)
    # run by the zbot-update systemd unit when the web panel asks (data/update-request)
    [ -f data/update-request ] || exit 0
    rm -f data/update-request
    if out="$(do_update 2>&1)"; then echo "$out"; else
      msg="$(printf '%s' "$out" | tail -n 3 | tr '"\\\n' "'/ ")"
      printf '{"at":%s,"ok":false,"message":"%s"}\n' "$(date +%s)" "$msg" > data/update-status.json; chown 1000:1000 data/update-status.json 2>/dev/null || true
      echo "$out" >&2; exit 1
    fi ;;
  admin-link)
    link="$(node_bot bot/src/web/setup-link.js)"
    echo "🔐 لینک یک‌بارمصرف ساخت حساب مدیر پنل وب (۲۴ ساعت):"
    echo "   $link"
    echo "(اگر حسابی از قبل هست، ساختن حساب با این لینک آن را جایگزین می‌کند.)" ;;
  localapi)
    # the self-hosted Bot API server: files up to 2000 MB (needs api_id/api_hash from my.telegram.org)
    read -r -p "api_id: " id < /dev/tty; read -r -p "api_hash: " hash < /dev/tty
    [[ "$id" =~ ^[0-9]+$ ]] && [ -n "$hash" ] || { echo "api_id و api_hash لازم‌اند." >&2; exit 1; }
    tok="$(node_bot -e "const c=require('./bot/src/config').loadConfig();const {Store}=require('./bot/src/db');const s=new Store(require('path').join(c.dataDir,'bot.db'));require('./bot/src/runtime').applyRuntime(c,s);console.log(c.token)" | tr -d '\r')"
    [ -n "$tok" ] && { curl -fsS --max-time 10 "https://api.telegram.org/bot$tok/logOut" >/dev/null 2>&1 || echo "⚠️ logOut انجام نشد؛ اگر ربات پیام نگرفت دستی بزنید."; }
    for kv in "BOT_API=http://telegram-bot-api:8081" "LOCAL_BOT_API=1" "TELEGRAM_API_ID=$id" "TELEGRAM_API_HASH=$hash"; do
      k="${kv%%=*}"; v="${kv#*=}"; if grep -qE "^$k=" .env; then sed -i "s#^$k=.*#$k=$v#" .env; else echo "$k=$v" >> .env; fi
    done
    p="$(envv COMPOSE_PROFILES)"; case ",$p," in *,localapi,*) ;; *) p="${p:+$p,}localapi"; sed -i "s#^COMPOSE_PROFILES=.*#COMPOSE_PROFILES=$p#" .env ;; esac
    dc up -d --remove-orphans && echo "✅ سرور Bot API شخصی روشن شد (فایل تا ۲۰۰۰ مگابایت)." ;;
  restart) dc up -d && dc restart bot ;;
  start) dc up -d ;;
  stop) dc stop ;;
  config|env) "${EDITOR:-nano}" .env && dc up -d && echo "✅ با تنظیمات تازه روشن شد." ;;
  backup)
    ts="$(date +%Y%m%d-%H%M%S)"; mkdir -p backups data/backups
    node_bot bot/src/backup.js "/data/backups/bot-$ts.db" >/dev/null
    files=(.env docker-compose.yml); [ -f Caddyfile ] && files+=(Caddyfile)
    tar czf "backups/zbot-$ts.tar.gz" "${files[@]}" -C data "backups/bot-$ts.db"
    rm -f "data/backups/bot-$ts.db"
    chmod 600 "backups/zbot-$ts.tar.gz"
    echo "✅ پشتیبان: $ZBOT_DIR/backups/zbot-$ts.tar.gz" ;;
  restore)
    f="${2:-}"; [ -f "$f" ] || { echo "zbot restore <فایل پشتیبان .tar.gz یا .db>" >&2; exit 1; }
    read -r -p "پایگاه دادهٔ فعلی با پشتیبان جایگزین شود؟ [y/N] " a; [[ "$a" =~ ^[yY] ]] || exit 0
    tmp="$(mktemp -d)"
    case "$f" in *.db) db="$f" ;; *) tar xzf "$f" -C "$tmp"; db="$(ls "$tmp"/backups/bot-*.db | head -n1)" ;; esac
    [ -f "$db" ] || { echo "پایگاه داده در پشتیبان نیست" >&2; exit 1; }
    dc stop bot
    cp "data/bot.db" "data/bot.db.before-restore" 2>/dev/null || true
    cp "$db" data/bot.db; rm -f data/bot.db-wal data/bot.db-shm; chown 1000:1000 data/bot.db
    rm -rf "$tmp"; dc up -d; echo "✅ بازگردانی شد (نسخهٔ قبلی: data/bot.db.before-restore)" ;;
  uninstall)
    read -r -p "ربات متوقف و حذف شود؟ [y/N] " a; [[ "$a" =~ ^[yY] ]] || exit 0
    read -r -p "داده‌ها (کاربران، اعتبارها، پرداخت‌ها) هم پاک شود؟ این کار برگشت ندارد. [y/N] " b
    if command -v systemctl >/dev/null 2>&1; then systemctl disable --now zbot-update.path >/dev/null 2>&1 || true; rm -f /etc/systemd/system/zbot-update.path /etc/systemd/system/zbot-update.service; systemctl daemon-reload || true; fi
    if [[ "$b" =~ ^[yY] ]]; then dc down -v; cd /; rm -rf "$ZBOT_DIR"; else dc down; fi
    rm -f "$0"; echo "✅ حذف شد." ;;
  *)
    cat <<'HELP'
zbot status          وضعیت سرویس‌ها
zbot logs [n] [svc]  گزارش ربات (یا caddy، telegram-bot-api)؛ Ctrl+C برای خروج
zbot admin-link      لینک یک‌بارمصرف ساخت/بازیابی حساب مدیر پنل وب
zbot update          گرفتن آخرین نسخه و روشن کردن دوباره (از پنل وب هم می‌شود)
zbot localapi        روشن کردن سرور Bot API شخصی (فایل تا ۲۰۰۰ مگابایت)
zbot restart | stop | start
zbot config          ویرایش .env و اعمال آن
zbot backup          پشتیبان از پایگاه داده و تنظیمات (در backups/)
zbot restore <file>
zbot uninstall       حذف ربات
HELP
    ;;
esac
ZBOT_HELPER
sed -i "s#__ZBOT_DIR__#$ZBOT_DIR#" "$ZBOT_BIN"
chmod 755 "$ZBOT_BIN"
}

# the web panel's «به‌روزرسانی» button: the bot (no Docker access) writes data/update-request; this systemd path unit sees
# it and runs `zbot panel-update` as root on the host. Only that fixed command can be triggered.
write_updater() {
  if [ -n "$DRY" ] || ! command -v systemctl >/dev/null 2>&1 || [ ! -d /etc/systemd/system ]; then return 0; fi
  cat > /etc/systemd/system/zbot-update.service <<ZBOT_UNIT
[Unit]
Description=zirnevis bot: update requested from the web panel
[Service]
Type=oneshot
ExecStart=$ZBOT_BIN panel-update
ZBOT_UNIT
  cat > /etc/systemd/system/zbot-update.path <<ZBOT_UNIT
[Unit]
Description=zirnevis bot: watch for an update request from the web panel
[Path]
PathExists=$ZBOT_DIR/data/update-request
[Install]
WantedBy=multi-user.target
ZBOT_UNIT
  systemctl daemon-reload && systemctl enable --now zbot-update.path >/dev/null 2>&1 || { say "⚠️ به‌روزرسان پنل فعال نشد (systemd)؛ به‌روزرسانی با zbot update."; return 0; }
  printf '{"installed":true,"at":%s}\n' "$(date +%s)" > "$ZBOT_DIR/data/updater.json"
}

start_bot() {
  if [ -n "$DRY" ]; then say "(dry run: Docker اجرا نشد)"; return 0; fi
  chown -R 1000:1000 "$ZBOT_DIR/data"
  docker compose pull
  docker compose up -d --remove-orphans
}

# wait for the bot, then for https://DOMAIN (Caddy gets the certificate on the first request)
wait_ready() {
  local domain="$1" i
  if [ -n "$DRY" ]; then return 0; fi
  say "⏳ منتظر روشن شدن ربات…"
  for i in $(seq 1 60); do docker compose exec -T bot wget -qO- http://127.0.0.1:8080/healthz >/dev/null 2>&1 && break; sleep 2; done
  [ -n "$domain" ] || return 0
  [ -n "${ZBOT_SKIP_WAIT:-}" ] && return 0
  say "🔒 گرفتن گواهی SSL برای $domain (تا ۳ دقیقه)…"
  for i in $(seq 1 36); do
    if curl -fsS --max-time 8 "https://$domain/healthz" >/dev/null 2>&1; then say "✅ https://$domain آماده است."; return 0; fi
    sleep 5
  done
  say "⚠️ https://$domain هنوز جواب نمی‌دهد. بررسی کنید: رکورد A دامنه به IP همین سرور باشد، پورت‌های 80 و 443 باز باشند (فایروال/ابر)، و گزارش: zbot logs 200 caddy"
  say "   گواهی که گرفته شود، لینک زیر کار می‌کند."
}

print_link() {
  local domain="$1" link=""
  if [ -n "$DRY" ]; then return 0; fi
  link="$(docker compose exec -T bot node --disable-warning=ExperimentalWarning bot/src/web/setup-link.js ${2:-} 2>/dev/null | tr -d '\r' || true)"
  if [ -n "$link" ]; then
    say ""
    say "🔐 لینک یک‌بارمصرف ساخت حساب مدیر (۲۴ ساعت اعتبار دارد؛ به کسی ندهید):"
    say ""
    say "   $link"
    say ""
    say "در آن نام کاربری و رمز بسازید؛ بعد پنل https://$domain/admin شما را قدم‌به‌قدم می‌برد: توکن ربات ← ادمین ← کلیدها."
    say "لینک تازه هر وقت لازم شد: zbot admin-link"
  fi
}

# dns check: a warning only (a CDN or NAT can make it differ)
check_dns() {
  local domain="$1" ips="" me=""
  [ -n "$DRY" ] && return 0
  ips="$(getent ahostsv4 "$domain" 2>/dev/null | awk '{print $1}' | sort -u | tr '\\n' ' ')"
  me="$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)"
  if [ -z "$ips" ]; then say "⚠️ دامنهٔ $domain هنوز به هیچ IP اشاره نمی‌کند. رکورد A آن را به IP این سرور${me:+ ($me)} بدهید."; 
  elif [ -n "$me" ] && ! printf '%s' "$ips" | grep -qw "$me"; then say "⚠️ $domain به $ips اشاره می‌کند ولی IP این سرور $me است؛ گواهی SSL فقط وقتی گرفته می‌شود که این دو یکی باشند."; fi
}

# ---------- an earlier install: keep its settings, refresh the files and the image ----------
if [ -f "$ZBOT_DIR/.env" ] && [ -z "${ZBOT_RECONFIGURE:-}" ]; then
  if yes_no "نصب قبلی پیدا شد. تنظیمات حفظ شود و فقط به‌روز شود؟ [Y/n] " y; then
    DOMAIN="$(env_get DOMAIN)"
    if [ -z "$DOMAIN" ]; then
      # installs from before the web panel may have no domain: the panel needs one (HTTPS)
      NEWDOMAIN="${NEWDOMAIN:-}"
      ask NEWDOMAIN "پنل وب مدیریت به دامنه نیاز دارد. دامنه (رکورد A به IP همین سرور؛ خالی = بدون پنل وب): "
      NEWDOMAIN="$(clean_domain "$NEWDOMAIN")"
      if [ -n "$NEWDOMAIN" ]; then
        valid_domain "$NEWDOMAIN" || die "دامنه درست نیست: $NEWDOMAIN"
        DOMAIN="$NEWDOMAIN"; env_set DOMAIN "$DOMAIN"; env_set PUBLIC_URL "https://$DOMAIN"
        p="$(env_get COMPOSE_PROFILES)"; case ",$p," in *,https,*) ;; *) env_set COMPOSE_PROFILES "${p:+$p,}https" ;; esac
        check_dns "$DOMAIN"
      fi
    fi
    if [ -z "$(env_get ZBOT_MASTER_KEY)" ]; then
      env_set ZBOT_MASTER_KEY "$(master_key_value)"
      say "🔐 کلید اصلی رمزگذاری (ZBOT_MASTER_KEY) به ‎.env‎ اضافه شد؛ کلیدهای سرویس‌ها با آن رمز می‌شوند. از ‎.env‎ نسخهٔ امن نگه دارید (zbot backup)."
    fi
    write_files; write_zbot; write_updater; start_bot; wait_ready "$DOMAIN"
    [ -n "$DOMAIN" ] && print_link "$DOMAIN" --if-none
    say "✅ به‌روز شد. گزارش: zbot logs"
    [ -n "$DOMAIN" ] && say "   پنل وب: https://$DOMAIN/admin   (لینک ساخت حساب مدیر: zbot admin-link)"
    exit 0
  fi
fi

# ---------- the only question: the domain ----------
ask DOMAIN "دامنهٔ ربات (مثلاً bot.example.com؛ رکورد A آن باید به IP همین سرور اشاره کند): "
DOMAIN="$(clean_domain "${DOMAIN:-}")"
[ -n "$DOMAIN" ] || die "دامنه لازم است: پنل مدیریت و اتصال برنامه روی https://دامنه کار می‌کنند."
valid_domain "$DOMAIN" || die "دامنه درست نیست: $DOMAIN"
check_dns "$DOMAIN"

# optional values for unattended installs (cloud-init) — never asked; the panel sets them otherwise
BOT_TOKEN="$(printf '%s' "${BOT_TOKEN:-}" | tr -d '[:space:]')"
if [ -n "$BOT_TOKEN" ] && ! [[ "$BOT_TOKEN" =~ ^[0-9]{5,}:[A-Za-z0-9_-]{30,}$ ]]; then die "توکن ربات درست نیست (شکلش 123456:ABC… است)."; fi
ADMIN_IDS="$(printf '%s' "${ADMIN_IDS:-}" | tr -d '[:space:]')"
if [ -n "$ADMIN_IDS" ] && ! [[ "$ADMIN_IDS" =~ ^[0-9]+(,[0-9]+)*$ ]]; then die "ADMIN_IDS باید عدد (یا چند عدد با ویرگول) باشد."; fi
STORAGE_CHANNEL="$(printf '%s' "${STORAGE_CHANNEL:-}" | tr -d '[:space:]')"
LINK_SECRET="$(printf '%s' "${LINK_SECRET:-}" | tr -d '[:space:]')"
[ -n "$LINK_SECRET" ] || LINK_SECRET="$(rand_secret)"
[ "${#LINK_SECRET}" -ge 16 ] || die "LINK_SECRET دست‌کم ۱۶ نویسه باشد."
LOCAL_API="${LOCAL_API:-}"
if [ "$LOCAL_API" = "1" ]; then
  [[ "${TELEGRAM_API_ID:-}" =~ ^[0-9]+$ ]] && [ -n "${TELEGRAM_API_HASH:-}" ] || die "LOCAL_API=1 به TELEGRAM_API_ID و TELEGRAM_API_HASH نیاز دارد."
fi

# ---------- .env ----------
MASTER_KEY="$(master_key_value)"
profiles="https"
[ "$LOCAL_API" = "1" ] && profiles="https,localapi"
umask 077
{
  echo "# ربات «زیرنویس فارسی» — ساخته‌شده با install.sh در $(date -u +%Y-%m-%dT%H:%MZ). توکن، ادمین‌ها و کلیدها در پنل وب: https://$DOMAIN/admin"
  echo "DOMAIN=$DOMAIN"
  echo "PUBLIC_URL=https://$DOMAIN"
  echo "COMPOSE_PROFILES=$profiles"
  echo "BOT_TAG=${BOT_TAG:-latest}"
  echo "LINK_SECRET=$LINK_SECRET"
  echo "# کلید اصلی رمزگذاری کلیدهای سرویس‌ها در bot.db؛ عوضش نکنید و نسخهٔ امنش را نگه دارید (بدون آن، کلیدها در پشتیبان باز نمی‌شوند)"
  echo "ZBOT_MASTER_KEY=$MASTER_KEY"
  [ -n "$BOT_TOKEN" ] && echo "BOT_TOKEN=$BOT_TOKEN"
  [ -n "$ADMIN_IDS" ] && echo "ADMIN_IDS=$ADMIN_IDS"
  [ -n "$STORAGE_CHANNEL" ] && echo "STORAGE_CHANNELS=$STORAGE_CHANNEL"
  if [ "$LOCAL_API" = "1" ]; then
    echo "BOT_API=http://telegram-bot-api:8081"
    echo "LOCAL_BOT_API=1"
    echo "TELEGRAM_API_ID=$TELEGRAM_API_ID"
    echo "TELEGRAM_API_HASH=$TELEGRAM_API_HASH"
  else
    echo "BOT_API=https://api.telegram.org"
  fi
  [ -n "${DEEPSEEK_API_KEY:-}" ] && echo "DEEPSEEK_API_KEY=$DEEPSEEK_API_KEY"
  [ -n "${GROQ_API_KEY:-}" ] && echo "GROQ_API_KEY=$GROQ_API_KEY"
  echo "# اختیاری: FORCE_JOIN=@channel  AUTO_DELETE=600  PROTECT_CONTENT=1  ALLOWED_CHATS=-100…  WEBHOOK=1  WEBHOOK_SECRET=…"
} > "$ZBOT_DIR/.env"
umask 022
chmod 600 "$ZBOT_DIR/.env"

# a bot moved to a self-hosted Bot API server must log out of api.telegram.org once
if [ "$LOCAL_API" = "1" ] && [ -n "$BOT_TOKEN" ] && [ -z "$DRY" ]; then
  curl -fsS --max-time 10 "https://api.telegram.org/bot$BOT_TOKEN/logOut" >/dev/null 2>&1 || say "⚠️ logOut انجام نشد؛ اگر ربات پیام نگرفت، یک بار دستی بزنید: curl https://api.telegram.org/bot<TOKEN>/logOut"
fi

write_files
write_zbot
write_updater
start_bot
wait_ready "$DOMAIN"
print_link "$DOMAIN"

say ""
say "✅ نصب شد."
say "   پنل وب:      https://$DOMAIN/admin"
say "   گزارش‌ها:    zbot logs        راهنما: zbot help"
say "   🔐 ZBOT_MASTER_KEY در $ZBOT_DIR/.env کلیدهای سرویس‌ها را رمز می‌کند؛ از ‎.env‎ نسخهٔ امن نگه دارید (zbot backup)."
exit 0
