#!/bin/bash
# Keeps the Hafa TV launcher hostname (and optional control and games hostnames) pointed at
# this Mac's LAN address and their Let's Encrypt certificates current. The control
# page can have a second hostname, in the same certificate, at this Mac's Tailscale address.
# Runs as the service user from launchd.
# Never prints the API token, hostnames, addresses or record ids.
set -euo pipefail
umask 077

ROOT="${HAFA_TV_ROOT:-$HOME/.local/share/hafa-tv-home}"
IFACE="${HAFA_TV_IFACE:-en0}"
LEGO="${LEGO_BIN:-$HOME/.local/bin/lego}"
PYTHON3="${PYTHON3_BIN:-/usr/bin/python3}"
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
CONTROL_HOST="${HAFA_CONTROL_HOST:-}"
CONTROL_TLS_DIR="${HAFA_CONTROL_TLS_DIR:-/Library/Application Support/HafaTVShared/control-tls}"
CONTROL_TLS_GROUP="${HAFA_CONTROL_TLS_GROUP:-_hafashare}"
GAMES_HOST="${HAFA_GAMES_HOST:-}"
GAMES_TLS_DIR="${HAFA_GAMES_TLS_DIR:-/Library/Application Support/HafaTVShared/games-tls}"
GAMES_TLS_GROUP="${HAFA_GAMES_TLS_GROUP:-_hafagameshare}"
# The optional hosts share one time limit.
CONTROL_LEGO_TIMEOUT="${HAFA_CONTROL_LEGO_TIMEOUT:-300}"
[[ "$CONTROL_LEGO_TIMEOUT" =~ ^[1-9][0-9]{0,3}$ ]] || CONTROL_LEGO_TIMEOUT=300

valid_host() {
  [[ "$1" =~ ^[a-z][a-z0-9-]*\.shimizu-technology\.com$ ]]
}

if [[ -z "$CONTROL_HOST$GAMES_HOST" ]]; then
  valid_host "$HOST" || { log "invalid launcher host"; exit 2; }
fi

# Prints the interface's private address, or nothing. DNS then stays as it is.
lan_address() {
  local found
  found="$(ipconfig getifaddr "$1" 2>/dev/null || true)"
  case "$found" in
    10.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[0-1].*) printf '%s' "$found" ;;
  esac
}

ip="$(lan_address "$IFACE")"
[[ -n "$ip" ]] || log "no private LAN address; leaving DNS unchanged"
# The control page and the games may use another interface than the TV service.
control_ip="$ip"
if [[ -n "$CONTROL_HOST" && -n "${HAFA_CONTROL_IFACE:-}" ]]; then
  control_ip="$(lan_address "$HAFA_CONTROL_IFACE")"
  [[ -n "$control_ip" ]] || log "control: no private LAN address; leaving DNS unchanged"
fi
games_ip="$ip"
if [[ -n "$GAMES_HOST" && -n "${HAFA_GAMES_IFACE:-}" ]]; then
  games_ip="$(lan_address "$HAFA_GAMES_IFACE")"
  [[ -n "$games_ip" ]] || log "games: no private LAN address; leaving DNS unchanged"
fi

# This Mac's own Tailscale address, or nothing. The interface's number changes, so only the
# address range tells which tunnel it is. With more than one, any choice would be a guess.
tailscale_address() {
  local found
  found="$(ifconfig 2>/dev/null | awk '
    /^[^ \t]/ { tunnel = /^utun[0-9]+:/ }
    tunnel && $1 == "inet" && $2 ~ /^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]+\.[0-9]+$/ { print $2 }' || true)"
  [[ "$found" == *$'\n'* ]] || printf '%s' "$found"
}

# A second name that can't be used must not stop the first one.
AWAY_HOST="${HAFA_CONTROL_AWAY_HOST:-}"
away_status=0
if [[ -n "$AWAY_HOST" ]]; then
  if [[ -z "$CONTROL_HOST" ]] || ! valid_host "$AWAY_HOST"; then
    log "control: the away host is invalid or has no control host"
    AWAY_HOST="" away_status=2
  elif [[ "$AWAY_HOST" == "$HOST" || "$AWAY_HOST" == "$CONTROL_HOST" || "$AWAY_HOST" == "$GAMES_HOST" ]]; then
    log "control: the away host must differ from the other hosts"
    AWAY_HOST="" away_status=2
  fi
fi

api() { # method path [json]
  local args=(-fsS --max-time 20 -X "$1" -H @- -H "Content-Type: application/json")
  [ $# -ge 3 ] && args+=(--data "$3")
  printf 'Authorization: Bearer %s\n' "$CF_DNS_API_TOKEN" |
    curl -q "${args[@]}" "https://api.cloudflare.com/client/v4/zones/$CF_ZONE_ID$2" 2>/dev/null
}

mkdir -p "$CERTS"; chmod 700 "$CERTS"

pair_matches() {
  local crt="$1" key="$2" public cert_public
  [[ -f "$crt" && ! -L "$crt" && -f "$key" && ! -L "$key" ]] || return 1
  cert_public=$(openssl x509 -in "$crt" -noout -pubkey 2>/dev/null) || return 1
  public=$(openssl pkey -in "$key" -passin pass: -pubout 2>/dev/null) || return 1
  [[ -n "$public" && "$public" = "$cert_public" ]]
}

covers() { # CERTIFICATE HOST
  local names
  names=$(openssl x509 -in "$1" -noout -text 2>/dev/null | tr -d ' ' | tr '\n' ',') || return 1
  [[ "$names" == *",DNS:$2,"* ]]
}

sync_dns() {
  local role="$1" target="$2" comment="$3" rec count rid current proxy body
  local ip="$ip"
  [[ "$role" == control ]] && ip="$control_ip"
  [[ "$role" == games ]] && ip="$games_ip"
  if [ -z "$ip" ]; then
    return 0
  fi
  rec="$(api GET "/dns_records?type=A&name=$target")" || { log "$role: DNS lookup failed"; return 1; }
  read -r count rid current proxy < <(printf '%s' "$rec" | "$PYTHON3" -c '
import json,sys
data=json.load(sys.stdin)
if not isinstance(data, dict) or not isinstance(data.get("result"), list):
    sys.exit(1)
r=data["result"]
print(len(r), r[0]["id"] if r else "-", r[0]["content"] if r else "-",
      "off" if r and r[0].get("proxied") is False else "unknown-or-on")' 2>/dev/null) || {
    log "$role: DNS lookup failed"
    return 1
  }
  body="{\"type\":\"A\",\"name\":\"$target\",\"content\":\"$ip\",\"ttl\":60,\"proxied\":false,\"comment\":\"$comment\"}"
  if [ "$count" = 0 ]; then
    api POST "/dns_records" "$body" >/dev/null || { log "$role: DNS create failed"; return 1; }
    log "$role: created A record"
  elif [[ "$count" = 1 && ( "$current" != "$ip" || "$proxy" != off ) ]]; then
    api PUT "/dns_records/$rid" "$body" >/dev/null || { log "$role: DNS update failed"; return 1; }
    log "$role: updated unproxied A record"
  elif [ "$count" != 1 ]; then
    log "$role: found $count A records for the host; not touching them"
  fi
  return 0
}

sync_cert() {
  local role="$1" target="$2" crt key resource backup status second=""
  local args
  crt="$CERTS/certificates/$target.crt"
  key="$CERTS/certificates/$target.key"
  resource="$CERTS/certificates/$target.json"

  # Provider errors can contain the hostname or account details. Keep only the exit status.
  args=(run --accept-tos --dns cloudflare --domains "$target" --key-type RSA2048
        --path "$CERTS" --log.format text --log.level warn)
  # lego would first wait up to 8 minutes, which is longer than the time limit below and would look like a refusal.
  if [[ "$role" != launcher ]]; then args+=(--no-random-sleep); fi
  # lego files the certificate under the first name, and asks for a new one when a name is added.
  if [[ "$role" == control ]]; then
    # lego would ask again for every name the old certificate has, wanted or not.
    args+=(--force-cert-domains)
    if [[ -n "$AWAY_HOST" && -z "${home_alone:-}" ]]; then second="$AWAY_HOST" args+=(--domains "$AWAY_HOST"); fi
  fi
  if pair_matches "$crt" "$key"; then
    if ! openssl x509 -in "$crt" -noout -checkend $((30*86400)) >/dev/null 2>&1; then
      log "$role: certificate due for renewal"
    elif [[ -n "$second" ]] && ! covers "$crt" "$second"; then
      log "$role: adding the away host to the certificate"
    else
      return 0
    fi
    args+=(--renew-days 30)
  else
    # lego 5 reads the old certificate before checking --renew-force if
    # resource metadata exists. Preserve orphaned metadata and obtain anew.
    if [[ -f "$resource" && ! -L "$resource" ]] && ! openssl x509 -in "$crt" -noout >/dev/null 2>&1; then
      backup=$(mktemp "$resource.interrupted.XXXXXX" 2>/dev/null) || { log "$role: metadata backup failed"; return 1; }
      mv "$resource" "$backup" 2>/dev/null || { log "$role: metadata backup failed"; return 1; }
    fi
    log "$role: certificate or key missing or mismatched; requesting a new pair"
    args+=(--renew-force)
  fi
  if [[ -n ${HAFA_TV_NO_SLEEP:-} && "$role" == launcher ]]; then args+=(--no-random-sleep); fi
  if [[ "$role" != "launcher" ]]; then
    /usr/bin/perl -e '
      my $t = shift; my $pid = fork(); die $! unless defined $pid;
      if ($pid == 0) { exec @ARGV or exit 127; }
      local $SIG{ALRM} = sub { kill "TERM", $pid; sleep 1; kill "KILL", $pid; exit 124; };
      alarm $t; waitpid($pid, 0); exit($? & 127 ? 128 + ($? & 127) : $? >> 8);
    ' "$CONTROL_LEGO_TIMEOUT" "$LEGO" "${args[@]}" >/dev/null 2>&1 || {
      status=$?
      log "$role: ACME failed ($status)"
      [[ -n "$second" ]] || return "$status"
      # The away host must never cost the control host its certificate. This renews that one alone if it's due.
      log "$role: carrying on without the away host until the next run"
      away_status=1
      home_alone=yes sync_cert "$role" "$target"
      return
    }
  else
    "$LEGO" "${args[@]}" >/dev/null 2>&1 || { status=$?; log "$role: ACME failed ($status)"; return "$status"; }
  fi
  pair_matches "$crt" "$key" || { log "$role: ACME left an incomplete certificate pair"; return 1; }
  [[ -z "$second" ]] || covers "$crt" "$second" || log "$role: the new certificate lacks the away host"
  log "$role: certificate checked or renewed"
  return 0
}

install_pem() { # ROLE HOST FOLDER GROUP
  local role="$1" target="$2" tls_dir="$3" tls_group="$4" crt key status_msg
  crt="$CERTS/certificates/$target.crt"
  key="$CERTS/certificates/$target.key"
  pair_matches "$crt" "$key" || { log "$role: certificate pair invalid before install"; return 1; }

  status_msg=$("$PYTHON3" - "$crt" "$key" "$tls_dir" "$tls_group" 2>/dev/null <<'PY'
import grp, os, secrets, stat, sys

crt_path, key_path, tls_dir, tls_group = sys.argv[1:5]
MAX_BYTES = 65536
TARGET_NAME = "identity.pem"
TMP_PREFIX = ".identity.pem."
TMP_SUFFIX = ".tmp"
euid = os.geteuid()

try:
    expected_gid = int(tls_group) if tls_group.isdigit() else grp.getgrnam(tls_group).gr_gid
except Exception:
    sys.exit(2)

if not os.path.isabs(tls_dir):
    sys.exit(3)
norm_dir = os.path.normpath(tls_dir)
if os.path.realpath(norm_dir) != norm_dir:
    sys.exit(3)

def read_private(path):
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    fd = os.open(path, flags)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_uid != euid or st.st_nlink != 1 or st.st_size <= 0 or st.st_size > MAX_BYTES:
            sys.exit(4)
        data = b""
        while True:
            chunk = os.read(fd, 65536)
            if not chunk:
                break
            data += chunk
            if len(data) > MAX_BYTES:
                sys.exit(4)
        return data
    finally:
        os.close(fd)

crt_bytes = read_private(crt_path)
key_bytes = read_private(key_path)
if not crt_bytes.endswith(b"\n"):
    crt_bytes += b"\n"
combined = crt_bytes + key_bytes
if len(combined) == 0 or len(combined) > MAX_BYTES:
    sys.exit(4)

dir_flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
dir_fd = os.open(norm_dir, dir_flags)
tmp_path = None
tmp_fd = None
renamed = False
try:
    dir_st = os.fstat(dir_fd)
    if (not stat.S_ISDIR(dir_st.st_mode) or dir_st.st_uid != euid or
            dir_st.st_gid != expected_gid or (dir_st.st_mode & 0o7777) != 0o750):
        sys.exit(5)

    # Clean up stale temporary files left by any previously interrupted run.
    for name in os.listdir(norm_dir):
        if name.startswith(TMP_PREFIX) and name.endswith(TMP_SUFFIX):
            candidate = os.path.join(norm_dir, name)
            try:
                cst = os.lstat(candidate)
                if stat.S_ISREG(cst.st_mode) and cst.st_uid == euid and cst.st_nlink == 1:
                    os.unlink(candidate)
            except OSError:
                pass

    target_path = os.path.join(norm_dir, TARGET_NAME)
    try:
        tst = os.lstat(target_path)
    except FileNotFoundError:
        tst = None
    if tst is not None:
        if not stat.S_ISREG(tst.st_mode):
            sys.exit(6)
        if (tst.st_uid == euid and tst.st_gid == expected_gid and
                (tst.st_mode & 0o7777) == 0o640 and tst.st_nlink == 1 and
                tst.st_size == len(combined)):
            rfd = os.open(target_path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
            try:
                rst = os.fstat(rfd)
                if (rst.st_dev == tst.st_dev and rst.st_ino == tst.st_ino and
                        rst.st_uid == euid and rst.st_gid == expected_gid and
                        (rst.st_mode & 0o7777) == 0o640 and rst.st_nlink == 1):
                    existing = b""
                    while len(existing) <= MAX_BYTES:
                        chunk = os.read(rfd, 65536)
                        if not chunk:
                            break
                        existing += chunk
                    if existing == combined:
                        print("unchanged")
                        sys.exit(0)
            finally:
                os.close(rfd)

    tmp_name = TMP_PREFIX + secrets.token_hex(8) + TMP_SUFFIX
    tmp_path = os.path.join(norm_dir, tmp_name)
    tmp_flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    tmp_fd = os.open(tmp_path, tmp_flags, 0o600)

    view = memoryview(combined)
    written = 0
    while written < len(combined):
        n = os.write(tmp_fd, view[written:])
        if n <= 0:
            sys.exit(7)
        written += n

    os.fchown(tmp_fd, -1, expected_gid)
    os.fchmod(tmp_fd, 0o640)
    pst = os.fstat(tmp_fd)
    if (not stat.S_ISREG(pst.st_mode) or pst.st_uid != euid or pst.st_gid != expected_gid or
            (pst.st_mode & 0o7777) != 0o640 or pst.st_nlink != 1 or pst.st_size != len(combined)):
        sys.exit(8)

    os.fsync(tmp_fd)
    os.close(tmp_fd)
    tmp_fd = None

    cur_dir = os.lstat(norm_dir)
    if (cur_dir.st_dev != dir_st.st_dev or cur_dir.st_ino != dir_st.st_ino or
            not stat.S_ISDIR(cur_dir.st_mode) or cur_dir.st_uid != euid or
            cur_dir.st_gid != expected_gid or (cur_dir.st_mode & 0o7777) != 0o750):
        sys.exit(9)

    os.replace(tmp_path, target_path)
    renamed = True
    os.fsync(dir_fd)
    print("installed")
except SystemExit:
    raise
except Exception:
    sys.exit(10)
finally:
    if tmp_fd is not None:
        try:
            os.close(tmp_fd)
        except OSError:
            pass
    if tmp_path is not None and not renamed:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
    try:
        os.close(dir_fd)
    except OSError:
        pass
PY
  ) || {
    log "$role: combined certificate install failed"
    return 1
  }
  if [[ "$status_msg" == "installed" ]]; then
    log "$role: installed combined certificate"
  fi
  return 0
}

manage_host() { # ROLE HOST COMMENT [FOLDER GROUP]
  local role="$1" target="$2" comment="$3" status=0
  if ! valid_host "$target"; then
    log "$role: invalid host"
    return 2
  fi
  if ! sync_dns "$role" "$target" "$comment"; then
    return 1
  fi
  if sync_cert "$role" "$target"; then
    :
  else
    status=$?
    return "$status"
  fi
  if [[ $# -gt 3 ]]; then
    if ! install_pem "$role" "$target" "$4" "$5"; then
      return 1
    fi
  fi
  return 0
}

overall_status=0

if manage_host "launcher" "$HOST" "Hafa TV launcher (LAN only)"; then
  :
else
  overall_status=$?
fi

if [[ -n "$CONTROL_HOST" ]]; then
  if [[ "$CONTROL_HOST" == "$HOST" ]]; then
    log "control: control host must differ from launcher host"
    overall_status=2
  else
    if manage_host "control" "$CONTROL_HOST" "Hafa TV control (LAN only)" "$CONTROL_TLS_DIR" "$CONTROL_TLS_GROUP"; then
      :
    else
      control_status=$?
      if [[ "$overall_status" -eq 0 ]]; then
        overall_status=$control_status
      fi
    fi
  fi
fi

if [[ -n "$AWAY_HOST" ]]; then
  away_ip="$(tailscale_address)"
  [[ -n "$away_ip" ]] || log "away: no Tailscale address; leaving DNS unchanged"
  ip="$away_ip" sync_dns "away" "$AWAY_HOST" "Hafa TV control (Tailscale only)" || away_status=1
fi
if [[ "$overall_status" -eq 0 ]]; then overall_status=$away_status; fi

# Games go last, so whatever is wrong with them can't hold up the other two.
if [[ -n "$GAMES_HOST" ]]; then
  if [[ "$GAMES_HOST" == "$HOST" || "$GAMES_HOST" == "$CONTROL_HOST" ]]; then
    log "games: games host must differ from the other hosts"
    games_status=2
  elif manage_host "games" "$GAMES_HOST" "Hafa TV games (LAN only)" "$GAMES_TLS_DIR" "$GAMES_TLS_GROUP"; then
    games_status=0
  else
    games_status=$?
  fi
  [[ "$overall_status" -ne 0 ]] || overall_status=$games_status
fi

exit "$overall_status"
