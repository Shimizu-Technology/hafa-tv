#!/bin/bash
# Keeps the Hafa TV launcher hostname pointed at this Mac's LAN address and its
# Let's Encrypt certificate current. Runs as the service user from launchd.
# Never prints the API token, the address or the record id.
set -euo pipefail
umask 077

ROOT="${HAFA_TV_ROOT:-$HOME/.local/share/hafa-tv-home}"
IFACE="${HAFA_TV_IFACE:-en0}"
LEGO="${LEGO_BIN:-$HOME/.local/bin/lego}"
SECRETS="$ROOT/secrets/cloudflare.env"
CERTS="$ROOT/acme"

LOG="${HAFA_TV_LOG:-$ROOT/logs/dns-cert.log}"
if [[ ! -t 2 || -z ${HAFA_TV_LOG_ON_TTY:-} ]]; then
  logdir=$(dirname "$LOG")
  [[ -d "$logdir" && ! -L "$logdir" && -O "$logdir" && $(stat -f '%Lp' "$logdir") == 700 ]] || exit 2
  [[ ! -L "$LOG" ]] || exit 2
  if [[ ! -e "$LOG" ]]; then
    (set -o noclobber; : >"$LOG") || exit 2
  fi
  [[ -f "$LOG" && ! -L "$LOG" && -O "$LOG" && $(stat -f '%Lp %l' "$LOG") == '600 1' ]] || exit 2
  exec >>"$LOG" 2>&1
fi

log() { printf '%s dns-cert-keeper: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

check_private() {
  local f="$1"
  [[ -f "$f" && ! -L "$f" ]] || { log "missing or unsafe secrets file"; exit 2; }
  [ "$(stat -f '%Su %Lp' "$f")" = "$(id -un) 600" ] || { log "bad owner or mode on secrets file"; exit 2; }
}

check_private "$SECRETS"
set -a
# shellcheck disable=SC1090
. "$SECRETS"
set +a
: "${CF_DNS_API_TOKEN:?}" "${CF_ZONE_ID:?}" "${HAFA_TV_HOST:?}"
HOST=$HAFA_TV_HOST
[[ "$HOST" =~ ^[a-z][a-z0-9-]*\.shimizu-technology\.com$ ]] || { log "invalid launcher host"; exit 2; }

ip="$(ipconfig getifaddr "$IFACE" 2>/dev/null || true)"
case "$ip" in
  10.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[0-1].*) ;;
  *) log "no private LAN address; leaving DNS unchanged"; ip="" ;;
esac

api() { # method path [json]
  local args=(-fsS --max-time 20 -X "$1" -H @- -H "Content-Type: application/json")
  [ $# -ge 3 ] && args+=(--data "$3")
  printf 'Authorization: Bearer %s\n' "$CF_DNS_API_TOKEN" |
    curl -q "${args[@]}" "https://api.cloudflare.com/client/v4/zones/$CF_ZONE_ID$2" 2>/dev/null
}

if [ -n "$ip" ]; then
  rec="$(api GET "/dns_records?type=A&name=$HOST")" || { log "DNS lookup failed"; exit 1; }
  read -r count rid current < <(printf '%s' "$rec" | /usr/bin/python3 -c '
import json,sys
r=json.load(sys.stdin)["result"]
print(len(r), r[0]["id"] if r else "-", r[0]["content"] if r else "-")')
  body="{\"type\":\"A\",\"name\":\"$HOST\",\"content\":\"$ip\",\"ttl\":60,\"proxied\":false,\"comment\":\"Hafa TV launcher (LAN only)\"}"
  if [ "$count" = 0 ]; then
    api POST "/dns_records" "$body" >/dev/null || { log "DNS create failed"; exit 1; }
    log "created A record"
  elif [ "$count" = 1 ] && [ "$current" != "$ip" ]; then
    api PUT "/dns_records/$rid" "$body" >/dev/null || { log "DNS update failed"; exit 1; }
    log "updated A record to the current LAN address"
  elif [ "$count" != 1 ]; then
    log "found $count A records for the host; not touching them"
  fi
fi

mkdir -p "$CERTS"; chmod 700 "$CERTS"
crt="$CERTS/certificates/$HOST.crt"
if [ -f "$crt" ] && openssl x509 -in "$crt" -noout -checkend $((30*86400)) >/dev/null 2>&1; then
  exit 0  # more than 30 days left: no ACME traffic
fi
log "certificate missing or within 30 days of expiry; running ACME"
# Provider errors can contain the hostname or account details. Keep only the exit status.
args=(run --renew-days 30 --accept-tos --dns cloudflare --domains "$HOST" --key-type RSA2048
      --path "$CERTS" --log.format text --log.level warn)
if [[ -n ${HAFA_TV_NO_SLEEP:-} ]]; then args+=(--no-random-sleep); fi
"$LEGO" "${args[@]}" >/dev/null 2>&1 || { status=$?; log "ACME failed ($status)"; exit "$status"; }
log "certificate checked or renewed"
