#!/usr/bin/env bash
# نصب یک‌خطی ربات «زیرنویس فارسی» روی یک سرور لینوکس (Ubuntu/Debian/…):
#
#   curl -fsSL https://raw.githubusercontent.com/<you>/zirnevis-install/main/install.sh | sudo bash
#
# این فایل چیزی از مخزن اصلی (که ممکن است خصوصی باشد) دانلود نمی‌کند: docker-compose.yml و Caddyfile و دستیار zbot
# همین‌جا هستند و ربات از ایمیج عمومی ghcr.io/nexusguide/zirnevis-bot می‌آید.
# اجرای دوباره = به‌روزرسانی (تنظیمات قبلی حفظ می‌شود).
#
# بدون پرسش (مثلاً در cloud-init):  BOT_TOKEN=… ADMIN_IDS=… DOMAIN=… ZBOT_NONINTERACTIVE=1 bash install.sh
# متغیرهای اختیاری: ZBOT_DIR (پیش‌فرض /opt/zirnevis-bot)، BOT_TAG (پیش‌فرض latest)، STORAGE_CHANNEL، LINK_SECRET،
#   LOCAL_API=1 + TELEGRAM_API_ID + TELEGRAM_API_HASH (فایل تا ۲۰۰۰ MB؛ بدون آن ویدیو/صدا برای زیرنویس فقط تا ۲۰ MB)،
#   DEEPSEEK_API_KEY (ترجمه)، GROQ_API_KEY (گفتار به متن با Whisper large-v3)
set -euo pipefail

ZBOT_DIR="${ZBOT_DIR:-/opt/zirnevis-bot}"
ZBOT_BIN="${ZBOT_BIN:-/usr/local/bin/zbot}"
IMAGE="ghcr.io/nexusguide/zirnevis-bot"
DRY="${ZBOT_DRY_RUN:-}"   # tests: write the files only, no root, no Docker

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
case "${1:-help}" in
  status|ps) dc ps ;;
  logs) dc logs -f --tail="${2:-200}" bot ;;
  update)
    dc pull
    dc up -d --remove-orphans
    docker image prune -f >/dev/null 2>&1 || true
    echo "✅ به‌روز شد: $(docker inspect --format '{{index .RepoDigests 0}}' "$(dc images -q bot | head -n1)" 2>/dev/null || echo bot)" ;;
  restart) dc up -d && dc restart bot ;;
  start) dc up -d ;;
  stop) dc stop ;;
  config|env) "${EDITOR:-nano}" .env && dc up -d && echo "✅ با تنظیمات تازه روشن شد." ;;
  backup)
    ts="$(date +%Y%m%d-%H%M%S)"; mkdir -p backups data/backups
    dc exec -T bot node --disable-warning=ExperimentalWarning bot/src/backup.js "/data/backups/bot-$ts.db" >/dev/null
    files=(.env docker-compose.yml); [ -f Caddyfile ] && files+=(Caddyfile)
    tar czf "backups/zbot-$ts.tar.gz" "${files[@]}" -C data "backups/bot-$ts.db"
    rm -f "data/backups/bot-$ts.db"
    chmod 600 "backups/zbot-$ts.tar.gz"
    echo "✅ پشتیبان: $ZBOT_DIR/backups/zbot-$ts.tar.gz" ;;
  restore)
    f="${2:-}"; [ -f "$f" ] || { echo "zbot restore <فایل پشتیبان .tar.gz>" >&2; exit 1; }
    read -r -p "پایگاه دادهٔ فعلی با پشتیبان جایگزین شود؟ [y/N] " a; [[ "$a" =~ ^[yY] ]] || exit 0
    tmp="$(mktemp -d)"; tar xzf "$f" -C "$tmp"
    db="$(ls "$tmp"/backups/bot-*.db | head -n1)"; [ -f "$db" ] || { echo "پایگاه داده در پشتیبان نیست" >&2; exit 1; }
    dc stop bot
    cp "data/bot.db" "data/bot.db.before-restore" 2>/dev/null || true
    cp "$db" data/bot.db; rm -f data/bot.db-wal data/bot.db-shm; chown 1000:1000 data/bot.db
    rm -rf "$tmp"; dc up -d; echo "✅ بازگردانی شد (نسخهٔ قبلی: data/bot.db.before-restore)" ;;
  uninstall)
    read -r -p "ربات متوقف و حذف شود؟ [y/N] " a; [[ "$a" =~ ^[yY] ]] || exit 0
    read -r -p "داده‌ها (کاربران، اعتبارها، پرداخت‌ها) هم پاک شود؟ این کار برگشت ندارد. [y/N] " b
    if [[ "$b" =~ ^[yY] ]]; then dc down -v; cd /; rm -rf "$ZBOT_DIR"; else dc down; fi
    rm -f "$0"; echo "✅ حذف شد." ;;
  *)
    cat <<'HELP'
zbot status     وضعیت سرویس‌ها
zbot logs [n]   گزارش ربات (Ctrl+C برای خروج)
zbot update     گرفتن آخرین نسخه و روشن کردن دوباره
zbot restart    روشن کردن دوباره
zbot stop | start
zbot config     ویرایش .env و اعمال آن
zbot backup     پشتیبان از پایگاه داده و تنظیمات (در backups/)
zbot restore <file.tar.gz>
zbot uninstall  حذف ربات
HELP
    ;;
esac
ZBOT_HELPER
sed -i "s#__ZBOT_DIR__#$ZBOT_DIR#" "$ZBOT_BIN"
chmod 755 "$ZBOT_BIN"
}

start_bot() {
  if [ -n "$DRY" ]; then say "(dry run: Docker اجرا نشد)"; return 0; fi
  chown -R 1000:1000 "$ZBOT_DIR/data"
  docker compose pull
  docker compose up -d --remove-orphans
}

# ---------- an earlier install: keep its settings, refresh the files and the image ----------
if [ -f "$ZBOT_DIR/.env" ] && [ -z "${ZBOT_RECONFIGURE:-}" ]; then
  if yes_no "نصب قبلی پیدا شد. تنظیمات حفظ شود و فقط به‌روز شود؟ [Y/n] " y; then
    write_files; write_zbot; start_bot
    say "✅ به‌روز شد. گزارش: zbot logs"
    exit 0
  fi
fi

# ---------- questions ----------
ask BOT_TOKEN "توکن ربات (از @BotFather): "
BOT_TOKEN="$(printf '%s' "$BOT_TOKEN" | tr -d '[:space:]')"
[[ "$BOT_TOKEN" =~ ^[0-9]{5,}:[A-Za-z0-9_-]{30,}$ ]] || die "توکن ربات درست نیست (شکلش 123456:ABC… است)."
ask ADMIN_IDS "شناسهٔ عددی تلگرام ادمین‌ها (با ویرگول؛ از @userinfobot): "
ADMIN_IDS="$(printf '%s' "$ADMIN_IDS" | tr -d '[:space:]')"
[[ "$ADMIN_IDS" =~ ^[0-9]+(,[0-9]+)*$ ]] || die "ADMIN_IDS باید عدد (یا چند عدد با ویرگول) باشد."
ask DOMAIN "دامنهٔ API برای اتصال برنامه (اختیاری؛ رکورد A آن به IP همین سرور؛ خالی = بدون HTTPS): "
DOMAIN="$(printf '%s' "$DOMAIN" | tr -d '[:space:]' | sed -E 's#^https?://##; s#/.*$##')"
ask STORAGE_CHANNEL "شناسهٔ کانال ذخیرهٔ فایل‌ها (اختیاری، مثل -1001234567890؛ ربات باید ادمین کانال باشد): "
STORAGE_CHANNEL="$(printf '%s' "$STORAGE_CHANNEL" | tr -d '[:space:]')"
ask LINK_SECRET "کلید امضای لینک (همان کلید «لینک اختصاصی ربات» در برنامه تا لینک‌های قبلی کار کنند؛ خالی = ساخت کلید تازه): "
LINK_SECRET="$(printf '%s' "$LINK_SECRET" | tr -d '[:space:]')"
if [ -z "$LINK_SECRET" ]; then LINK_SECRET="$(rand_secret)"; say "🔑 کلید امضای تازه ساخته شد (در .env)."; fi
[ "${#LINK_SECRET}" -ge 16 ] || die "LINK_SECRET دست‌کم ۱۶ نویسه باشد."

LOCAL_API="${LOCAL_API:-}"
if [ -z "$LOCAL_API" ] && yes_no "سرور Bot API شخصی برای فایل‌های تا ۲۰۰۰ مگابایت هم نصب شود؟ بدون آن ربات فقط ویدیو/صدای تا ۲۰ مگابایت را برای ساخت زیرنویس می‌گیرد. (api_id و api_hash از my.telegram.org لازم است) [y/N] " n; then LOCAL_API=1; fi
if [ "$LOCAL_API" = "1" ]; then
  ask TELEGRAM_API_ID "api_id: "
  ask TELEGRAM_API_HASH "api_hash: "
  [[ "${TELEGRAM_API_ID:-}" =~ ^[0-9]+$ ]] && [ -n "${TELEGRAM_API_HASH:-}" ] || die "api_id و api_hash لازم‌اند."
fi
ask DEEPSEEK_API_KEY "کلید DeepSeek برای ترجمه (اختیاری؛ بعداً هم از /panel می‌شود): "
ask GROQ_API_KEY "کلید Groq برای ساخت زیرنویس از ویدیو و صدا با Whisper large-v3 (اختیاری؛ بعداً هم از /panel می‌شود): "

# ---------- the token works? (a warning only: some networks cannot reach api.telegram.org from here) ----------
if [ -z "$DRY" ] && command -v curl >/dev/null 2>&1; then
  if me="$(curl -fsS --max-time 10 "https://api.telegram.org/bot$BOT_TOKEN/getMe" 2>/dev/null)"; then
    say "✅ ربات: @$(printf '%s' "$me" | sed -nE 's/.*"username":"([^"]+)".*/\1/p')"
  else
    say "⚠️ getMe جواب نداد (توکن نادرست یا api.telegram.org از این سرور در دسترس نیست)."
  fi
fi

# ---------- .env ----------
profiles=""
[ -n "$DOMAIN" ] && profiles="https"
[ "$LOCAL_API" = "1" ] && profiles="${profiles:+$profiles,}localapi"
umask 077
{
  echo "# ربات «زیرنویس فارسی» — ساخته‌شده با install.sh در $(date -u +%Y-%m-%dT%H:%MZ). بعد از ویرایش: zbot restart"
  echo "BOT_TOKEN=$BOT_TOKEN"
  echo "ADMIN_IDS=$ADMIN_IDS"
  echo "LINK_SECRET=$LINK_SECRET"
  echo "STORAGE_CHANNELS=$STORAGE_CHANNEL"
  echo "DOMAIN=$DOMAIN"
  if [ -n "$DOMAIN" ]; then echo "PUBLIC_URL=https://$DOMAIN"; fi
  echo "COMPOSE_PROFILES=$profiles"
  echo "BOT_TAG=${BOT_TAG:-latest}"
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
if [ "$LOCAL_API" = "1" ] && [ -z "$DRY" ]; then
  say "ربات برای کار با سرور Bot API شخصی یک بار از api.telegram.org خارج می‌شود (logOut)…"
  curl -fsS --max-time 10 "https://api.telegram.org/bot$BOT_TOKEN/logOut" >/dev/null 2>&1 || say "⚠️ logOut انجام نشد؛ اگر ربات پیام نگرفت، یک بار دستی بزنید: curl https://api.telegram.org/bot<TOKEN>/logOut"
fi

write_files
write_zbot
start_bot

say ""
say "✅ ربات روشن شد."
say "   گزارش‌ها:   zbot logs"
say "   به‌روزرسانی: zbot update     پشتیبان: zbot backup     راهنما: zbot help"
say ""
say "قدم‌های بعدی در تلگرام:"
say " ۱. ربات را باز کنید و /panel بزنید (فقط ادمین‌ها)."
say " ۲. «🤖 مدل‌ها و کلیدها» ← کلید سرویس ترجمه را بگذارید (اگر بالا نگذاشتید)."
say " ۳. «🎙 گفتار به متن» ← موتورها (پیش‌فرض Groq whisper-large-v3) و کلید Groq/OpenAI برای ساخت زیرنویس از ویدیو."
[ "$LOCAL_API" = "1" ] || say "    (بدون سرور Bot API شخصی، ویدیو/صدا فقط تا ۲۰ مگابایت؛ برای تا ۲۰۰۰ مگابایت: LOCAL_API=1 و اجرای دوبارهٔ نصب.)"
[ -n "$STORAGE_CHANNEL" ] && say " ۴. ربات را ادمین کانال ذخیره ($STORAGE_CHANNEL) کنید."
[ -n "$DOMAIN" ] && say " ۵. «🔗 اتصال برنامه» ← «کلید تازه» و کد اتصال را در برنامه بچسبانید (API: https://$DOMAIN)."
exit 0
