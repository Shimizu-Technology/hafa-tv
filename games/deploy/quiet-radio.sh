#!/bin/bash
# Keeps the Mac's AirDrop and AirPlay radio (awdl0) off while the games are open on the TV. It shares its antenna with the
# Wi-Fi, which then has a hole of about 90 ms every two seconds, and the video of a game goes over that Wi-Fi. The radio is
# on at all other times. Only root can turn it off, so launchd runs this as root. 'install-games.sh radio' puts it in place.
#
# It hears one yes or no from the game server and nothing else: the file `tv-open`, which only the game account can make. It
# looks at whose it is and how old it is, and never into it. A yes that isn't said again within a minute is a no.
#
#   quiet-radio.sh keep    for launchd: looks every two seconds, until it's stopped
#   quiet-radio.sh up      turns the radio on again if a `keep` that's gone left it off
#
# Before it turns the radio off it writes that down, in a folder only root can enter, and the note goes when the radio is on
# again. So whoever comes next finishes it, however the one before ended, and a radio that somebody else turned off stays off.
# A restart of the Mac turns it on by itself.
#
# Only awdl0, and only where the games use the Wi-Fi. When anything isn't clear, the radio is on.
set -uo pipefail
umask 077
PATH=/usr/bin:/bin:/usr/sbin:/sbin
ROOT=${HAFA_TEST_ROOT:-}
if [ "$(id -u)" = 0 ]; then
  [ -z "$ROOT" ] || exit 2 # For tests only.
else
  [ -n "$ROOT" ] && [ -x "$ROOT/fakes/ifconfig" ] || { echo 'quiet-radio.sh is for root.' >&2; exit 2; }
  PATH=$ROOT/fakes:$PATH
fi
export PATH
cd /

RADIO=awdl0
INSTALL=$ROOT/private/var/db/hafa-games-install
CONFIG=$INSTALL/config
OFF=$INSTALL/radio-off # The note.
LOCK=$INSTALL/radio-lock
OPEN="$ROOT/Library/Application Support/HafaTVShared/games-control/tv-open"
LONGEST=60 # Seconds. The game server says it again every 15 (games/tv-open.mjs).
EVERY=2

say() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
TOLD=
say_once() { [ "$TOLD" = "$1" ] || say "$1"; TOLD=$1; } # Not every two seconds.

case ${1:-} in
  keep|up) ;;
  *) echo 'quiet-radio.sh keep | up' >&2; exit 2 ;;
esac
# The system lets go of the lock when the last program that has it open is gone, however that ended.
{ exec 9>>"$LOCK"; } 2>/dev/null || { say 'radioLeftAlone:reason=noFolder'; exit 1; }
lockf -s -t 5 9 || { say 'radioLeftAlone:reason=anotherOne'; exit 1; }

setting() { sed -n "s/^$1=//p" "$CONFIG" 2>/dev/null; }
is_number() { [[ $1 =~ ^[0-9]+$ ]]; }

# The games are open on the TV, over this Mac's Wi-Fi. If not, WHY says what it is.
is_wanted() {
  local found made owner kind now interface
  WHY=gamesClosed
  [ -e "$OPEN" ] || return 1
  found=$(stat -f '%m %u %HT' "$OPEN" 2>/dev/null) || return 1 # A link isn't followed.
  read -r made owner kind <<< "$found"
  WHY=notClear
  is_number "$made" && [ "$owner" = "$(setting GAMES_UID)" ] && [ "$kind" = 'Regular File' ] || return 1
  now=$(date +%s)
  WHY=gamesSilent
  [ $((now - made)) -le "$LONGEST" ] && [ $((made - now)) -le 5 ] || return 1
  WHY=notWifi
  interface=$(setting GAMES_INTERFACE)
  [[ $interface =~ ^[a-z]+[0-9]+$ ]] && [[ $(ifconfig -v "$interface" 2>/dev/null)$'\n' == *$'\n\ttype: Wi-Fi\n'* ]]
}

radio() { # on, off, or nothing when there's no telling
  local flags="^$RADIO: flags=[0-9a-f]+<([^>]*)>"
  [[ $(ifconfig "$RADIO" 2>/dev/null) =~ $flags ]] || return 0
  if [[ ,${BASH_REMATCH[1]}, == *,UP,* ]]; then echo on; else echo off; fi
}

AGAIN= # How often macOS had turned it on by itself. Nothing while it isn't off because of us.
turn_off() {
  [ "$(radio)" = on ] || return 0
  { : > "$OFF"; } 2>/dev/null || { say_once 'radioLeftAlone:reason=noNote'; return 0; }
  ifconfig "$RADIO" down 2>/dev/null
  [ "$(radio)" = off ] || { say_once 'radioOffFailed'; return 0; }
  TOLD=
  if [ -n "$AGAIN" ]; then AGAIN=$((AGAIN + 1)); else AGAIN=0; say 'radioOff:reason=gamesOpen'; fi
}
turn_on() { # REASON
  [ -e "$OFF" ] || return 0
  ifconfig "$RADIO" up 2>/dev/null
  [ "$(radio)" = on ] || { say_once 'radioOnFailed'; return 1; } # The note stays, so it's tried again.
  rm -f "$OFF"
  say "radioOn:reason=$1:again=${AGAIN:-0}"
  AGAIN= TOLD=
}

finish() { # REASON
  local left=5
  trap '' INT TERM HUP
  until turn_on "$1"; do
    left=$((left - 1))
    [ "$left" -gt 0 ] || return 1
    sleep 1
  done
}

if [ "$1" = up ]; then finish byHand; exit; fi
trap 'finish helperStopped' EXIT
trap 'exit 143' INT TERM HUP
say 'radioHelperStarted'
while :; do
  if is_wanted; then turn_off
  elif [ -e "$OFF" ]; then turn_on "$WHY"
  elif [ "$WHY" = gamesClosed ]; then TOLD=
  else say_once "radioLeftAlone:reason=$WHY"; fi
  sleep "$EVERY"
done
