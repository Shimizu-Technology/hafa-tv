#!/bin/bash
# Runs the relay for one evening with somebody far away. launchd starts this as root while the game server's file `open`
# is there, and nothing of it runs at any other time. install-games.sh puts it in place.
#
# The relay runs only behind two walls: the firewall rule in far-wall.rules, and the sandbox in far-wall.sb. The rule is
# tried each time: the account can call itself before it's in, and no longer after. Then again every half minute. When
# anything isn't as it should be, the relay is stopped and the evening is over.
#
#   far-run.sh evening     until `open` is gone
#   far-run.sh try         puts the rule in, tries it, takes it out again. The relay isn't started
#
# It needs HAFA_FAR_ACCOUNT and its number HAFA_FAR_UID, HAFA_FAR_NODE, HAFA_FAR_SOCKETS (a folder), HAFA_FAR_MESSENGER and HAFA_FAR_KEY (a file).
set -uo pipefail
umask 077
PATH=/usr/bin:/bin:/usr/sbin:/sbin
ROOT=${HAFA_TEST_ROOT:-}
if [ "$(id -u)" = 0 ]; then
  [ -z "$ROOT" ] || exit 2 # For tests only.
else
  [ -n "$ROOT" ] && [ -x "$ROOT/fakes/pfctl" ] || { echo 'far-run.sh is for root.' >&2; exit 2; }
  PATH=$ROOT/fakes:$PATH
fi
export PATH
HERE=$(cd "$(dirname "$0")" && pwd -P)
CODE=${HERE%/games/deploy}
cd /

ANCHOR=com.apple/000.hafa-far # /etc/pf.conf already looks into com.apple/*, so no file of the system changes.
TOKEN=$ROOT/private/var/run/hafa-far.token # What gives the firewall back: it goes off again if nobody else wants it.
OPEN=$HAFA_FAR_SOCKETS/open
CHECK_EVERY=30

say() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { say "Stopped: $*"; exit 1; }

FAR_UID=$HAFA_FAR_UID
[[ $FAR_UID =~ ^[2-4][0-9][0-9]$ ]] || die 'HAFA_FAR_UID is wrong.'

as_far() { sudo -n -H -u "$HAFA_FAR_ACCOUNT" -- "$@"; }
is_running() { # 1 means none. Anything else is a match or an error.
  local found=0
  pgrep -u "$FAR_UID" >/dev/null || found=$?
  [ "$found" != 1 ]
}
end_all() { # Everything that belongs to the account. The relay gets a moment to say goodbye.
  local left=20
  pkill -TERM -u "$FAR_UID"
  while is_running && [ "$left" -gt 0 ]; do sleep 0.1; left=$((left - 1)); done
  ! is_running || pkill -KILL -u "$FAR_UID"
  left=20
  while is_running && [ "$left" -gt 0 ]; do sleep 0.1; left=$((left - 1)); done
  ! is_running
}

# --- The wall ---------------------------------------------------------------

rules() { sed "s/@ACCOUNT@/$FAR_UID/g" "$HERE/far-wall.rules"; }
probe() { as_far "$HAFA_FAR_NODE" "$CODE/games/far/messenger/wall.mjs"; }
# Collected first and then looked at: a reader that stops early would turn a yes into a no.
is_loaded() {
  local info ours
  info=$(pfctl -s info 2>/dev/null)
  ours=$(pfctl -a "$ANCHOR" -sr 2>/dev/null)
  [[ $info == *'Status: Enabled'* && $ours == *"block drop quick proto tcp all user = $FAR_UID"* && $ours == *"block drop quick proto udp all user = $FAR_UID"* ]]
}
wall_out() {
  pfctl -a "$ANCHOR" -F rules >/dev/null 2>&1
  pfctl -a "$ANCHOR" -F Tables >/dev/null 2>&1
  if [ -s "$TOKEN" ]; then pfctl -X "$(cat "$TOKEN")" >/dev/null 2>&1; fi
  rm -f "$TOKEN"
}
wall_in() {
  local main
  main=$(pfctl -sr 2>/dev/null)
  [[ $'\n'$main == *$'\n''anchor "com.apple/*" all'* ]] || die "The firewall's main rules don't look into com.apple/*."
  # Without this, a check that can't work at all would look like a wall that holds.
  [ "$(probe)" = 'open open' ] || die "There's no telling whether the firewall rule would hold."
  pfctl -a "$ANCHOR" -f - <<< "$(rules)" 2>/dev/null || die "The firewall rule couldn't be loaded."
  pfctl -E 2>&1 | sed -n 's/^Token : *//p' > "$TOKEN"
  [ -s "$TOKEN" ] || die "The firewall couldn't be switched on."
  holds || die "The firewall rule doesn't hold the relay's account. Nothing was started."
}
holds() { is_loaded && [ "$(probe)" = 'shut shut' ]; }

finish() {
  local code=$?
  trap - EXIT INT TERM HUP
  if end_all; then wall_out; else say "Something of $HAFA_FAR_ACCOUNT is still running, so the firewall rule stays in."; code=1; fi
  exit "$code"
}

# --- One evening ------------------------------------------------------------

evening() {
  local relay seconds=0
  [ -e "$OPEN" ] || return 0
  wall_in
  as_far /usr/bin/env HAFA_FAR_SOCKET="$HAFA_FAR_SOCKETS/far.sock" HAFA_FAR_MESSENGER="$HAFA_FAR_MESSENGER" HAFA_FAR_KEY="$HAFA_FAR_KEY" \
    sandbox-exec -f "$HERE/far-wall.sb" -D "SOCKET=$HAFA_FAR_SOCKETS/far.sock" "$HAFA_FAR_NODE" "$CODE/games/far/messenger/service.mjs" </dev/null &
  relay=$!
  say 'relayStarted'
  while [ -e "$OPEN" ]; do
    sleep 1
    kill -0 "$relay" 2>/dev/null || die 'The relay has ended by itself.'
    seconds=$((seconds + 1))
    [ $((seconds % CHECK_EVERY)) != 0 ] || holds || die "The firewall rule doesn't hold any more."
  done
  say 'relayStopping'
}

case ${1:-} in
  evening|try) ;;
  *) echo 'far-run.sh evening | try' >&2; exit 2 ;;
esac
if [ "$1" = try ] && [ -e "$OPEN" ]; then die 'An evening is open. Close it first.'; fi
trap finish EXIT
trap 'exit 143' INT TERM HUP
end_all || die "Something of $HAFA_FAR_ACCOUNT is still running."
wall_out # What a run that was killed left behind.
case $1 in
  evening) evening ;;
  try) wall_in; echo 'The firewall rule holds.' ;;
esac
