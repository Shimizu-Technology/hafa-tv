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
  read -r count rid current proxy < <(printf '%s' "$rec" | /usr/bin/python3 -c '
import json,sys
r=json.load(sys.stdin)["result"]
print(len(r), r[0]["id"] if r else "-", r[0]["content"] if r else "-",
      "off" if r and r[0].get("proxied") is False else "unknown-or-on")')
  body="{\"type\":\"A\",\"name\":\"$HOST\",\"content\":\"$ip\",\"ttl\":60,\"proxied\":false,\"comment\":\"Hafa TV launcher (LAN only)\"}"
  if [ "$count" = 0 ]; then
    api POST "/dns_records" "$body" >/dev/null || { log "DNS create failed"; exit 1; }
    log "created A record"
  elif [[ "$count" = 1 && ( "$current" != "$ip" || "$proxy" != off ) ]]; then
    api PUT "/dns_records/$rid" "$body" >/dev/null || { log "DNS update failed"; exit 1; }
    log "updated unproxied A record"
  elif [ "$count" != 1 ]; then
    log "found $count A records for the host; not touching them"
  fi
fi

mkdir -p "$CERTS"; chmod 700 "$CERTS"
crt="$CERTS/certificates/$HOST.crt"
key="$CERTS/certificates/$HOST.key"
resource="$CERTS/certificates/$HOST.json"

pair_matches() {
  local public cert_public
  [[ -f "$crt" && -f "$key" ]] || return 1
  cert_public=$(openssl x509 -in "$crt" -noout -pubkey 2>/dev/null) || return 1
  public=$(openssl pkey -in "$key" -passin pass: -pubout 2>/dev/null) || return 1
  [[ -n "$public" && "$public" = "$cert_public" ]]
}

# Provider errors can contain the hostname or account details. Keep only the exit status.
args=(run --accept-tos --dns cloudflare --domains "$HOST" --key-type RSA2048
      --path "$CERTS" --log.format text --log.level warn)
if pair_matches; then
  if openssl x509 -in "$crt" -noout -checkend $((30*86400)) >/dev/null 2>&1; then
    exit 0
  fi
  log "certificate due for renewal"
  args+=(--renew-days 30)
else
  # lego 5 reads the old certificate before checking --renew-force if
  # resource metadata exists. Preserve orphaned metadata and obtain anew.
  if [[ -f "$resource" ]] && ! openssl x509 -in "$crt" -noout >/dev/null 2>&1; then
    backup=$(mktemp "$resource.interrupted.XXXXXX" 2>/dev/null) || { log "metadata backup failed"; exit 1; }
    mv "$resource" "$backup" 2>/dev/null || { log "metadata backup failed"; exit 1; }
  fi
  log "certificate or key missing or mismatched; requesting a new pair"
  args+=(--renew-force)
fi
if [[ -n ${HAFA_TV_NO_SLEEP:-} ]]; then args+=(--no-random-sleep); fi
"$LEGO" "${args[@]}" >/dev/null 2>&1 || { status=$?; log "ACME failed ($status)"; exit "$status"; }
pair_matches || { log "ACME left an incomplete certificate pair"; exit 1; }
log "certificate checked or renewed"
