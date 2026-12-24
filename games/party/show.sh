#!/usr/bin/env bash
# Keep the TV display awake, hold an SSH tunnel to the party server, wait until
# the local forwarded port answers, and show the big screen in Google Chrome
# full screen with its own temporary profile.
# Usage: show.sh <ssh-server>
set -u

if [ $# -lt 1 ] || [ -z "$1" ]; then
  echo "Usage: $0 <ssh-server>" >&2
  exit 2
fi

SSH_SERVER="$1"
PARTY_PORT="${HAFA_GAMES_PORT:-8757}"
RETRY_DELAY="${HAFA_GAMES_RETRY_DELAY:-3}"

case "$PARTY_PORT" in
  ''|*[!0-9]*)
    echo "HAFA_GAMES_PORT must be a port number" >&2
    exit 2
    ;;
esac

if [ -n "${HAFA_GAMES_BROWSER:-}" ]; then
  BROWSER_BIN="$HAFA_GAMES_BROWSER"
elif command -v google-chrome >/dev/null 2>&1; then
  BROWSER_BIN="google-chrome"
elif [ -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]; then
  BROWSER_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
else
  echo "Google Chrome not found (install Google Chrome or set HAFA_GAMES_BROWSER)" >&2
  exit 1
fi

PROFILE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/hafa-tv-party.XXXXXX")"
CAFFEINATE_PID=""
TUNNEL_PID=""
BROWSER_PID=""
CURL_PID=""
SLEEP_PID=""
STOPPING=0
CLEANED=0

cleanup() {
  STOPPING=1
  if [ "$CLEANED" -ne 0 ]; then
    return
  fi
  CLEANED=1

  for pid in "$SLEEP_PID" "$CURL_PID" "$TUNNEL_PID" "$BROWSER_PID" "$CAFFEINATE_PID"; do
    if [ -n "$pid" ]; then
      kill -TERM "$pid" 2>/dev/null || true
    fi
  done

  for pid in "$TUNNEL_PID" "$BROWSER_PID" "$CAFFEINATE_PID"; do
    if [ -n "$pid" ]; then
      wait "$pid" 2>/dev/null || true
    fi
  done

  if [ -n "$PROFILE_DIR" ] && [ -d "$PROFILE_DIR" ]; then
    rm -rf "$PROFILE_DIR"
  fi
}

trap 'cleanup; exit 0' INT TERM
trap 'cleanup' EXIT

if command -v caffeinate >/dev/null 2>&1; then
  caffeinate -d </dev/null &
  CAFFEINATE_PID=$!
fi

(
  t_stopping=0
  t_ssh_pid=""
  t_sleep_pid=""

  stop_tunnel() {
    t_stopping=1
    if [ -n "$t_sleep_pid" ]; then
      kill -TERM "$t_sleep_pid" 2>/dev/null || true
    fi
    if [ -n "$t_ssh_pid" ]; then
      kill -TERM "$t_ssh_pid" 2>/dev/null || true
    fi
  }

  trap 'stop_tunnel' INT TERM

  while [ "$t_stopping" -eq 0 ]; do
    ssh -N \
      -o ServerAliveInterval=5 \
      -o ServerAliveCountMax=2 \
      -o ExitOnForwardFailure=yes \
      -L "${PARTY_PORT}:127.0.0.1:${PARTY_PORT}" \
      "$SSH_SERVER" </dev/null &
    t_ssh_pid=$!
    wait "$t_ssh_pid" 2>/dev/null || true

    if [ "$t_stopping" -ne 0 ]; then
      wait "$t_ssh_pid" 2>/dev/null || true
      break
    fi

    t_ssh_pid=""
    sleep "$RETRY_DELAY" </dev/null &
    t_sleep_pid=$!
    wait "$t_sleep_pid" 2>/dev/null || true
    t_sleep_pid=""
  done
) &
TUNNEL_PID=$!

PRINTED_WAIT=0
while [ "$STOPPING" -eq 0 ]; do
  curl -fsS -o /dev/null --max-time 2 "http://127.0.0.1:${PARTY_PORT}/" </dev/null 2>/dev/null &
  CURL_PID=$!
  if wait "$CURL_PID" 2>/dev/null; then
    CURL_PID=""
    break
  fi
  CURL_PID=""

  if [ "$STOPPING" -ne 0 ]; then
    break
  fi

  if [ "$PRINTED_WAIT" -eq 0 ]; then
    echo "Waiting for the game server…" >&2
    PRINTED_WAIT=1
  fi

  sleep 1 </dev/null &
  SLEEP_PID=$!
  wait "$SLEEP_PID" 2>/dev/null || true
  SLEEP_PID=""
done

if [ "$STOPPING" -eq 0 ]; then
  "$BROWSER_BIN" \
    "--user-data-dir=$PROFILE_DIR" \
    "--app=http://127.0.0.1:${PARTY_PORT}/" \
    --no-first-run \
    --no-default-browser-check \
    --start-fullscreen </dev/null &
  BROWSER_PID=$!
  wait "$TUNNEL_PID" 2>/dev/null || true
fi
