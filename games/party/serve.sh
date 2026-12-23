#!/usr/bin/env bash
# Keep the Hafa TV party game server running until Ctrl-C or SIGTERM.
# Safe to run under nohup after its terminal closes.
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
NODE_BIN="${HAFA_GAMES_NODE:-node}"
SERVER_SCRIPT="${HAFA_GAMES_SERVER:-$SCRIPT_DIR/../server.mjs}"
RESTART_DELAY="${HAFA_GAMES_RESTART_DELAY:-3}"

STOPPING=0
CHILD_PID=""
SLEEP_PID=""

stop_all() {
  STOPPING=1
  if [ -n "$SLEEP_PID" ]; then
    kill -TERM "$SLEEP_PID" 2>/dev/null || true
  fi
  if [ -n "$CHILD_PID" ]; then
    kill -TERM "$CHILD_PID" 2>/dev/null || true
  fi
}

trap 'stop_all' INT TERM
trap '' HUP

while [ "$STOPPING" -eq 0 ]; do
  "$NODE_BIN" "$SERVER_SCRIPT" ${1+"$@"} </dev/null &
  CHILD_PID=$!
  wait "$CHILD_PID" 2>/dev/null || true

  if [ "$STOPPING" -ne 0 ]; then
    wait "$CHILD_PID" 2>/dev/null || true
    CHILD_PID=""
    break
  fi

  CHILD_PID=""
  sleep "$RESTART_DELAY" </dev/null &
  SLEEP_PID=$!
  wait "$SLEEP_PID" 2>/dev/null || true
  SLEEP_PID=""
done
