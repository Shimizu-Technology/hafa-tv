#!/bin/bash
# Runs the relay for one evening with somebody far away. launchd starts this as root while the game server's file `open`
# is there, and nothing of it runs at any other time. install-games.sh puts it in place.
#
# The relay runs only behind two walls: the firewall rule in far-wall.rules, and the sandbox in far-wall.sb. The rule is
# tried each time: the account can call itself before it's in, and no longer after. Then again every half minute, and
# every five seconds everything that makes it work is looked at. When anything isn't as it should be, the relay is killed
# and the evening is over.
#
#   far-run.sh evening     until `open` is gone, or too old
#   far-run.sh try         puts the rule in, tries it, takes it out again. The relay isn't started
#   far-run.sh clear       takes out what a run that was killed left in the firewall. It needs no settings
#
# Only one of them runs at a time.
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
TABLE=hafa_far_cloudflare
TOKEN=$ROOT/private/var/run/hafa-far.token # What gives the firewall back: it goes off again if nobody else wants it.
LOCK=$ROOT/private/var/run/hafa-far.lock
OPEN=${HAFA_FAR_SOCKETS:-}/open
LOOK_EVERY=5
TRY_EVERY=30
LONGEST=11400 # The longest evening in seconds (EVENING_MS in games/far/rules.mjs) and ten minutes.
ulimit -c 0 # The relay has the key in its memory, so it never leaves a core file.

say() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { say "Stopped: $*"; exit 1; }

case ${1:-} in
  evening|try|clear) ;;
  *) echo 'far-run.sh evening | try | clear' >&2; exit 2 ;;
esac
FAR_UID=${HAFA_FAR_UID:-}
[ "$1$FAR_UID" = clear ] || [[ $FAR_UID =~ ^[2-4][0-9][0-9]$ ]] || die 'HAFA_FAR_UID is wrong.'

# The system lets go of the lock when the last program that has it open is gone, however that ended. So it's kept from the
# account's programs: one that survives must not hold up the run that ends it.
{ exec 9>>"$LOCK"; } 2>/dev/null && [ -O "$LOCK" ] || die "$LOCK isn't root's."
lockf -s -t 5 9 || die 'Another far-run.sh is at work. This one changed nothing.'

as_far() { sudo -n -H -u "$HAFA_FAR_ACCOUNT" -- "$@" 9>&-; }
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
# What pf will say about our rules and their addresses once they're loaded, in its own words.
read_rules() {
  local said
  said=$(pfctl -a "$ANCHOR" -nvf - <<< "$(rules)" 2>/dev/null) || return 1
  WANT_RULES=$(sed -n -e '/^pass /p' -e '/^block /p' <<< "$said")
  WANT_TABLE=$(sed -n "s/^table <$TABLE>.*{ *\(.*[^ ]\) *}.*/\1/p" <<< "$said" | in_order)
  [ -n "$WANT_RULES" ] && [ -n "$WANT_TABLE" ]
}
in_order() { tr -s ' \t' '\n\n' | sed '/^$/d' | LC_ALL=C sort; }
# Everything that's read before our rule has to be what macOS comes with. Asked before our rule goes in, and at every look.
# Collected first and then looked at: a reader that stops early would turn a yes into a no.
MAIN_RULES='scrub-anchor "com.apple/*" all fragment reassemble
anchor "com.apple/*" all'
is_first() {
  local interfaces name said
  [ "$(pfctl -sr 2>/dev/null)" = "$MAIN_RULES" ] || { WHY="The firewall's main rules aren't the two that macOS comes with."; return 1; }
  interfaces=$(pfctl -v -s Interfaces 2>/dev/null)
  [[ $'\n'$interfaces$'\n' == *$'\n'lo0[$' \t\n']* ]] || { WHY="The firewall doesn't say which interfaces it covers."; return 1; }
  [[ $interfaces != *'(skip)'* ]] || { WHY='The firewall leaves out an interface.'; return 1; }
  # pf reads the corners in the order of their names. The ones before ours have to be empty.
  CORNERS=$(pfctl -a "${ANCHOR%/*}" -s Anchors 2>/dev/null | in_order)
  [ -n "$CORNERS" ] || { WHY="The firewall doesn't say which corners it has."; return 1; }
  while read -r name; do
    [ "$name" != "$ANCHOR" ] || break
    # An error counts as a rule. Every answer comes with two lines about ALTQ, which macOS doesn't have.
    said=$(pfctl -a "$name" -sr 2>&1 </dev/null | sed -e '/^No ALTQ support in kernel$/d' -e '/^ALTQ related functions disabled$/d')
    [ -z "$said" ] || { WHY="Another firewall rule comes before the relay's."; return 1; }
  done <<< "$(in_order <<< "$CORNERS $ANCHOR")"
}
# Everything the wall needs once it's in.
is_whole() {
  local ours addresses
  [[ $(pfctl -s info 2>/dev/null) == *'Status: Enabled'* ]] || { WHY='The firewall is off.'; return 1; }
  is_first || return 1
  ours=$(pfctl -a "$ANCHOR" -sr 2>/dev/null)
  [ "$ours" = "$WANT_RULES" ] || { WHY="The firewall rule isn't the one that was loaded."; return 1; }
  addresses=$(pfctl -a "$ANCHOR" -t "$TABLE" -T show 2>/dev/null | in_order)
  [ "$addresses" = "$WANT_TABLE" ] || { WHY="The firewall rule's addresses aren't the ones that were loaded."; return 1; }
  [[ $'\n'$CORNERS$'\n' == *$'\n'"$ANCHOR"$'\n'* ]] || { WHY="The firewall doesn't have the relay's corner."; return 1; }
}
is_shut() { [ "$(probe)" = 'shut shut shut shut' ] || { WHY="The firewall rule doesn't hold the relay's account."; return 1; }; }

wall_in() {
  is_first || die "$WHY Nothing was started."
  # Without this, a check that can't work at all would look like a wall that holds.
  [ "$(probe)" = 'open open open open' ] || die "There's no telling whether the firewall rule would hold."
  read_rules || die "The firewall rule couldn't be read."
  pfctl -a "$ANCHOR" -f - <<< "$(rules)" 2>/dev/null || die "The firewall rule couldn't be loaded."
  # Straight into the file: from here on it's written down what has to be given back.
  pfctl -E > "$TOKEN" 2>&1
  [ -n "$(token)" ] || die "The firewall couldn't be switched on."
  is_whole && is_shut || die "$WHY Nothing was started."
}

# Nothing, unless the whole line is there, with its end.
token() { [ -n "$(tail -c 1 "$TOKEN")" ] || sed -n 's/^Token : *\([0-9][0-9]*\)$/\1/p' "$TOKEN"; }
is_number() { [[ $1 =~ ^[0-9]+$ ]]; }
is_held() { # NUMBER, or nothing for anybody's. Also when there's no telling.
  local list
  list=$(pfctl -s References 2>&1)
  case $list in
    *'No pf starter references held'*) return 1 ;;
    *TOKENS*) ;;
    *) return 0 ;;
  esac
  [ -z "$1" ] || [[ " ${list//$'\n'/ } " == *" $1 "* ]]
}
is_empty() { # Our corner. A pfctl that says nothing at all isn't believed.
  [[ $(pfctl -s info 2>/dev/null) == *'Status: '* ]] && [ -z "$(pfctl -a "$ANCHOR" -sr 2>/dev/null)" ] && [ -z "$(pfctl -a "$ANCHOR" -s Tables 2>/dev/null)" ]
}
wall_out() { # Judged by what's left, because pf also calls it an error when there was nothing. What didn't work is tried again by the next run.
  local number made boot failed=0
  pfctl -a "$ANCHOR" -F rules >/dev/null 2>&1
  pfctl -a "$ANCHOR" -F Tables >/dev/null 2>&1
  is_empty || { say "The firewall rule couldn't be taken out."; failed=1; }
  [ -e "$TOKEN" ] || return "$failed"
  number=$(token)
  made=$(changed "$TOKEN")
  boot=$(booted)
  if ! is_number "$made" || ! is_number "$boot"; then
    say "There's no telling whether $TOKEN is from before the last restart, so the firewall wasn't given back. A restart of this Mac clears it."
    return 1
  fi
  # A restart forgets every number, and may give the same one to somebody else.
  if [ "$made" -ge "$boot" ]; then
    if is_number "$number"; then
      pfctl -X "$number" >/dev/null 2>&1
      if is_held "$number"; then say "The firewall couldn't be given back. What it takes is still in $TOKEN."; return 1; fi
    elif is_held ''; then
      say "$TOKEN has no whole number in it, and somebody has the firewall on. It may be the relay, so nothing was given back. A restart of this Mac clears it."
      return 1
    fi
  fi
  rm -f "$TOKEN"
  return "$failed"
}

# --- How long ---------------------------------------------------------------

changed() { stat -f %m "$1" 2>/dev/null; }
booted() { sysctl -n kern.boottime 2>/dev/null | sed -n 's/^{ sec = \([0-9][0-9]*\),.*/\1/p'; } # When this Mac started.
# `open` stays behind when the game server never comes back. So it only counts for as long as an evening can last, and
# not after a restart. And one run never goes on for longer, even if somebody keeps making it new.
is_fresh() {
  local made now boot
  made=$(changed "$OPEN")
  now=$(date +%s)
  boot=$(booted)
  [ -n "$made" ] && [ -n "$boot" ] && [ "$made" -ge "$boot" ] && [ "$made" -le $((now + 60)) ] && [ $((now - made)) -le "$LONGEST" ] && [ $((now - BEGAN)) -le "$LONGEST" ]
}
drop_open() { # Otherwise launchd would start this again every ten seconds.
  say "The file 'open' is from an evening that's over. It's taken away."
  rm -f "$OPEN"
}

finish() {
  local code=$?
  trap - EXIT
  trap '' INT TERM HUP
  if end_all; then wall_out || code=1; else say "Something of $HAFA_FAR_ACCOUNT is still running, so the firewall rule stays in."; code=1; fi
  exit "$code"
}

# --- One evening ------------------------------------------------------------

lost() { # At once: without its wall the relay gets no time to say goodbye.
  pkill -KILL -u "$FAR_UID"
  die "$WHY The relay was killed."
}
evening() {
  local relay seconds=0
  [ -e "$OPEN" ] || return 0
  is_fresh || { drop_open; return 0; }
  wall_in
  ( exec 9>&-
    as_far /usr/bin/env HAFA_FAR_SOCKET="$HAFA_FAR_SOCKETS/far.sock" HAFA_FAR_MESSENGER="$HAFA_FAR_MESSENGER" HAFA_FAR_KEY="$HAFA_FAR_KEY" \
      sandbox-exec -f "$HERE/far-wall.sb" -D "SOCKET=$HAFA_FAR_SOCKETS/far.sock" "$HAFA_FAR_NODE" "$CODE/games/far/messenger/service.mjs" </dev/null
  ) &
  relay=$!
  say 'relayStarted'
  while [ -e "$OPEN" ]; do
    sleep 1
    seconds=$((seconds + 1))
    if [ $((seconds % LOOK_EVERY)) = 0 ]; then
      is_whole || lost
      [ ! -e "$OPEN" ] || is_fresh || { drop_open; break; }
    fi
    kill -0 "$relay" 2>/dev/null || die 'The relay has ended by itself.'
    [ $((seconds % TRY_EVERY)) != 0 ] || is_shut || lost
  done
  say 'relayStopping'
}

BEGAN=$(date +%s)
WHY=
if [ "$1" = clear ]; then
  FAR_UID=${FAR_UID:-$(id -u _hafafar 2>/dev/null)} # By hand, nobody says which account.
  [ -z "$FAR_UID" ] || ! is_running || die 'The relay is still running, so the firewall rule stays in.'
  wall_out
  exit
fi
if [ "$1" = try ] && [ -e "$OPEN" ]; then
  ! is_fresh || die 'An evening is open. Close it first.'
  drop_open
fi
trap finish EXIT
trap 'exit 143' INT TERM HUP
end_all || die "Something of $HAFA_FAR_ACCOUNT is still running."
wall_out || die "What an earlier run left in the firewall is still there, so nothing was started."
case $1 in
  evening) evening ;;
  try) wall_in; echo 'The firewall rule holds.' ;;
esac
