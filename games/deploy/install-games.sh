#!/bin/bash
# Installs the Hafa TV game service on the Mac that runs the TV service.
# README.md beside this file is the runbook.
#
# How it stays safe:
# - It never stops, starts or changes the TV service or the control service.
# - Root only works in folders that root alone can change. Anything inside the
#   shared folders is done as the account that owns them.
# - A new version is built beside the old one as FOLDER.new and swapped in by
#   rename. Only a version that has worked is kept as FOLDER.previous.
# - A step that stopped halfway is finished by running it again.
set -euo pipefail
shopt -s nullglob
umask 077
warn() { printf '%s\n' "$*" >&2; }
die() { warn "Stopped: $*"; EXPLAINED=1; exit 1; }

usage() {
  cat <<'TEXT'
Usage: sudo install-games.sh STEP [--dry-run]

  account    create the game account and its groups with the TV and control accounts
  folders    create the certificate folder, the socket folders and the log
  code       install the game server from this release
  start      start the game server, or restart it on the installed version
  verify     check accounts and folders, and who can and can't open what
  rollback   go back to the last version that worked, and start it
  radio      keep the AirDrop and AirPlay radio off while the games are open on the TV
  radio-off  take that away again, and turn the radio on
  quiet      slow the programs of GAMES_SLOW_ACCOUNT while the games are open on the TV
  quiet-off  take that away again, and put them all back

--dry-run prints every command that would change something and runs none.
TEXT
}

# --- Fixed places -----------------------------------------------------------

PATH=/usr/bin:/bin:/usr/sbin:/sbin
ROOT=${HAFA_TEST_ROOT:-}
if [ "$(id -u)" = 0 ]; then
  [ -z "$ROOT" ] || die "HAFA_TEST_ROOT is for tests. A real run can't use it."
else
  [ -n "$ROOT" ] || die "Run this with sudo."
  ROOT=$(cd "$ROOT" && pwd -P)
  [ -x "$ROOT/fakes/launchctl" ] || die "HAFA_TEST_ROOT has no fake commands."
  PATH=$ROOT/fakes:$PATH
fi
export PATH

RELEASE=$(cd "$(dirname "$0")/../.." && pwd -P)
cd / # The service accounts can't read the folder this was started from.

TV_USER=agent
CONTROL_USER=_hafacontrol
GAMES_USER=_hafagames
OTHER_USER=_www
GROUP=_hafagameshare
CONTROL_GROUP=_hafagamectl
FAR_USER=_hafafar # The account and its group. Only for players far away.

INSTALL=$ROOT/private/var/db/hafa-games-install
CONFIG=$INSTALL/config
CODE=$ROOT/usr/local/lib/hafa-games
SHARED="$ROOT/Library/Application Support/HafaTVShared"
TLS=$SHARED/games-tls             # The keeper writes identity.pem here.
LINK=$SHARED/games-tv             # The TV service makes games.sock here.
CONTROL_LINK=$SHARED/games-control # The game server makes control.sock here.
PHOTOS=$SHARED/games-photos       # The control server writes the photos for the games here.
STATE=$ROOT/private/var/db/hafa-games-state # Which device is the house camera. Only with the camera page, and only the game account can open it.
LOG=$ROOT/private/var/log/hafa-games.log
NODE=$ROOT/opt/homebrew/bin/node
JOB=com.shimizu.hafa-games
PLIST=$ROOT/Library/LaunchDaemons/$JOB.plist

# Players far away: only with the GAMES_FAR settings.
FAR_LINK=$SHARED/games-far                 # The game server makes far.sock here.
FAR_STATE=$ROOT/private/var/db/hafa-far
FAR_KEY=$FAR_STATE/key                     # Put there by hand. This script never prints it.
FAR_LOG=$ROOT/private/var/log/hafa-far.log
FAR_JOB=com.shimizu.hafa-games-far
FAR_PLIST=$ROOT/Library/LaunchDaemons/$FAR_JOB.plist
FAR_ANCHOR=com.apple/000.hafa-far            # These two are far-run.sh's.
FAR_TOKEN=$ROOT/private/var/run/hafa-far.token
FAR_FILES=(games/far/messenger/service.mjs games/far/messenger/wall.mjs games/deploy/far-run.sh games/deploy/far-wall.rules
  games/deploy/far-wall.sb "games/deploy/$FAR_JOB.plist.tmpl")

# The program that turns the AirDrop and AirPlay radio off while the games are open on the TV. It stands apart from the
# versions of the game server, so none of them can take it away while the radio is off.
RADIO_JOB=com.shimizu.hafa-games-radio
RADIO_PLIST=$ROOT/Library/LaunchDaemons/$RADIO_JOB.plist
RADIO_CODE=$ROOT/usr/local/lib/hafa-games-radio
RADIO_LOG=$ROOT/private/var/log/hafa-games-radio.log
RADIO_OFF=$INSTALL/radio-off # quiet-radio.sh's note that it's off.

# The program that slows one account's programs meanwhile. Apart from everything else for the same reason.
QUIET_JOB=com.shimizu.hafa-games-quiet
QUIET_PLIST=$ROOT/Library/LaunchDaemons/$QUIET_JOB.plist
QUIET_CODE=$ROOT/usr/local/lib/hafa-games-quiet
QUIET_LOG=$ROOT/private/var/log/hafa-games-quiet.log
QUIET_NOTE=$INSTALL/quiet-mac # quiet-mac.pl's note of who's slow.
PERL=$ROOT/usr/bin/perl

# Other people's folders. 'verify' checks that the game account is kept out of them.
CONTROL_STATE="$ROOT/Library/Application Support/HafaControl"
TV_LIB=$ROOT/Users/agent/.local/lib/hafa-tv-home
TV_STATE=$ROOT/Users/agent/.local/share/hafa-tv-home

# --- Running things ---------------------------------------------------------

DRY='' DOING='' EXPLAINED='' FAR_STUCK=''
run() {
  if [ -n "$DRY" ]; then printf '+'; printf ' %q' "$@"; printf '\n'; return; fi
  DOING=$*
  "$@"
}
as() { # ACCOUNT COMMAND...
  local account=$1; shift
  if [ "$account" = root ]; then "$@"; else sudo -n -H -u "$account" -- "$@"; fi
}

wait_for() { # SECONDS PROBLEM COMMAND...
  local left=$1 problem=$2; shift 2
  if [ -n "$DRY" ]; then echo "+ wait up to $left s for: $*"; return; fi
  until "$@"; do
    [ "$left" -gt 0 ] || die "$problem"
    left=$((left - 1))
    sleep 1
  done
}

GAMES_STOPPED=
finish() {
  local code=$?
  trap - EXIT INT TERM HUP
  set +e
  [ "$code" = 0 ] || [ -n "$EXPLAINED" ] || warn "Stopped: '$STEP' failed (code $code). Last change it tried: ${DOING:-none}"
  if [ "$code" != 0 ] && [ -n "$GAMES_STOPPED" ]; then
    warn "The game service isn't running normally. The TV and the control page aren't affected. Try one of:"
    warn "  sudo $0 start"
    warn "  sudo $0 rollback"
  fi
  exit "$code"
}

# --- Who can change a path --------------------------------------------------

# Reads "owner mode path" lines. Prints the links, and what anyone but root owns or can write to.
not_roots() { awk '$1 != 0 || $2 ~ /^l/ || substr($2, 6, 1) == "w" || substr($2, 9, 1) == "w"'; }
allow_acl() { awk '/^ [0-9]+: / { if ($0 ~ / allow /) print path $0; next } { path = $0 "\n" }'; }

root_path() { # Root alone controls this path and every folder above it.
  local path=$1 paths=() bad
  while [ -n "$path" ] && [ "$path" != "$ROOT" ]; do
    if [ -e "$path" ] || [ -L "$path" ]; then paths+=("$path"); else [ -n "$DRY" ] || die "$path is missing."; fi
    path=${path%/*}
  done
  bad=$(stat -f '%u %Sp %N' "${paths[@]}" | not_roots)
  [ -z "$bad" ] || die "Only root may own or change $1. Found: $bad"
  bad=$(ls -lde "${paths[@]}" | allow_acl)
  [ -z "$bad" ] || die "$1 has an access rule that allows access. Found: $bad"
}

root_tree() { # The same for everything inside a folder.
  local bad
  root_path "$1"
  bad=$(find "$1" -exec stat -f '%u %Sp %N' {} + | not_roots)
  [ -z "$bad" ] || die "Only root may own or change the files in $1. Found: $bad"
  bad=$(find "$1" -exec ls -lde {} + | allow_acl)
  [ -z "$bad" ] || die "Files in $1 have an access rule that allows access. Found: $bad"
}

folder() { # PATH OWNER GROUP MODE
  root_path "${1%/*}"
  [ ! -L "$1" ] || die "$1 is a link. It should be a folder."
  [ -d "$1" ] || run mkdir "$1"
  run chmod -N "$1" # Drops access rules inherited from the parent folder.
  run chown "$2:$3" "$1"
  run chmod "$4" "$1"
}

has_rules() { [ -n "$(ls -lde "$1" | sed -n '/^ [0-9]*: /p')" ]; }

expect_folder() { # PATH OWNER GROUP MODE HOW-TO-FIX
  local now
  root_path "${1%/*}"
  now=$(stat -f '%u %g %Lp %HT' "$1") || die "$1 is missing. $5"
  [ "$now" = "$2 $3 $4 Directory" ] || die "$1 is '$now'. It should be '$2 $3 $4 Directory'. $5"
  ! has_rules "$1" || die "$1 has access rules. It should have none. $5"
}

shared_folder() { expect_folder "$SHARED" 0 0 755 "The control service's installer makes it."; }

can() { as "$1" test "$2" "$3" || die "$1 should have access to $3 (test $2)."; }
cannot() { ! as "$1" test "$2" "$3" || die "$1 must not have access to $3 (test $2)."; }

closed() { # ACCOUNT OWNER PATH. OWNER is an account that can see PATH.
  local access
  if ! as "$2" test -e "$3"; then
    case "$3" in *.sock|*.pem) echo "Not there yet, so not checked: $3"; return ;; esac
    die "$3 is missing, so there's no telling whether $1 is kept out of it."
  fi
  for access in -r -w -x; do cannot "$1" "$access" "$3"; done
}

# --- Settings ---------------------------------------------------------------

GAMES_HOST='' GAMES_INTERFACE='' GAMES_UID='' GAMES_GID='' GAMES_CONTROL_GID='' GAMES_PHOTOS='' GAMES_CAMERA='' GAMES_STAGE=''
GAMES_FAR_MESSENGER='' GAMES_FAR_UID='' GAMES_FAR_GID='' FAR='' GAMES_SLOW_ACCOUNT='' GAMES_SLOW_LEVEL=''

setting() { # NAME PATTERN
  [[ ${!1} =~ ^($2)$ ]] || die "$1 is missing or wrong in $CONFIG."
}

load_config() {
  local key value
  root_path "$CONFIG"
  [ "$(stat -f '%Lp %HT' "$CONFIG")" = '600 Regular File' ] || die "$CONFIG must be a file with mode 0600."
  while IFS='=' read -r key value || [ -n "$key" ]; do
    case "$key" in
      ''|'#'*) ;;
      GAMES_HOST|GAMES_INTERFACE|GAMES_UID|GAMES_GID|GAMES_CONTROL_GID|GAMES_PHOTOS|GAMES_CAMERA|GAMES_STAGE|GAMES_FAR_MESSENGER|GAMES_FAR_UID|GAMES_FAR_GID|GAMES_SLOW_ACCOUNT|GAMES_SLOW_LEVEL) printf -v "$key" '%s' "$value" ;;
      *) die "$CONFIG has an unknown setting: $key" ;;
    esac
  done < "$CONFIG"
  # The same rule as HAFA_CONTROL_GAMES in the control installer.
  setting GAMES_HOST '[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]([a-z0-9-]*[a-z0-9])?'
  [ ${#GAMES_HOST} -le 43 ] || die "GAMES_HOST is too long for the QR code. It can have 43 letters."
  setting GAMES_INTERFACE '[a-z]+[0-9]+'
  setting GAMES_UID '[2-4][0-9][0-9]'
  setting GAMES_GID '[2-4][0-9][0-9]'
  setting GAMES_CONTROL_GID '[2-4][0-9][0-9]'
  [ "$GAMES_CONTROL_GID" != "$GAMES_GID" ] || die "GAMES_GID and GAMES_CONTROL_GID must be different."
  [ -z "$GAMES_PHOTOS" ] || setting GAMES_PHOTOS 'on'
  [ -z "$GAMES_CAMERA" ] || setting GAMES_CAMERA 'on'
  [ -z "$GAMES_STAGE" ] || setting GAMES_STAGE '1080|720'
  [ -z "$GAMES_SLOW_ACCOUNT" ] || setting GAMES_SLOW_ACCOUNT "$TV_USER" # quiet-mac.pl takes no other either.
  [ -z "$GAMES_SLOW_LEVEL" ] || setting GAMES_SLOW_LEVEL 'all|busy'
  if [ -n "$GAMES_FAR_MESSENGER$GAMES_FAR_UID$GAMES_FAR_GID" ]; then
    FAR=1 # All three or none.
    setting GAMES_FAR_MESSENGER 'https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+'
    setting GAMES_FAR_UID '[2-4][0-9][0-9]'
    setting GAMES_FAR_GID '[2-4][0-9][0-9]'
    [ "$GAMES_FAR_UID" != "$GAMES_UID" ] || die "GAMES_UID and GAMES_FAR_UID must be different."
    [[ " $GAMES_GID $GAMES_CONTROL_GID " != *" $GAMES_FAR_GID "* ]] || die "GAMES_FAR_GID must be different from the other two."
  fi
  TV_UID=$(attribute "/Users/$TV_USER" UniqueID)
  [ -n "$TV_UID" ] || die "This Mac has no $TV_USER account."
  CONTROL_UID=$(attribute "/Users/$CONTROL_USER" UniqueID)
}

# --- Account and group ------------------------------------------------------

# One value from a directory record. dscl may put a dsAttrType prefix before the
# name, and puts a value with spaces on the next line.
attribute() { # RECORD NAME
  { dscl . -read "$1" "$2" 2>/dev/null || true; } | awk -v name="$2:" '
    { sub(/^dsAttrType[A-Za-z]*:/, "") }
    /^ / { if (found) value = value $0; next }
    { found = index($0, name) == 1 }
    found { value = substr($0, length(name) + 1) }
    END { sub(/^ +/, "", value); print value }'
}

record() { # could|make|has RECORD NAME VALUE...
  local how=$1 path=$2 now; shift 2
  while [ $# -gt 0 ]; do
    now=$(attribute "$path" "$1")
    if [ "$now" != "$2" ]; then
      [ -z "$now" ] || die "$path already has $1 '$now', not '$2'. Sort that out by hand first."
      [ "$how" != has ] || die "$path has no $1. Run 'account'."
      [ "$how" != make ] || run dscl . -create "$path" "$1" "$2"
    fi
    shift 2
  done
}

records() { # could: nothing is in the way. make: fill in what's unset. has: all of it is there.
  record "$1" "/Groups/$GROUP" PrimaryGroupID "$GAMES_GID" Password '*' RealName 'Hafa TV game files'
  record "$1" "/Groups/$CONTROL_GROUP" PrimaryGroupID "$GAMES_CONTROL_GID" Password '*' RealName 'Hafa TV game control'
  record "$1" "/Users/$GAMES_USER" UniqueID "$GAMES_UID" PrimaryGroupID "$GAMES_GID" Password '*' \
    UserShell /usr/bin/false NFSHomeDirectory /var/empty IsHidden 1 RealName 'Hafa TV games'
  [ -n "$FAR" ] || return 0
  record "$1" "/Groups/$FAR_USER" PrimaryGroupID "$GAMES_FAR_GID" Password '*' RealName 'Hafa TV players far away'
  record "$1" "/Users/$FAR_USER" UniqueID "$GAMES_FAR_UID" PrimaryGroupID "$GAMES_FAR_GID" Password '*' \
    UserShell /usr/bin/false NFSHomeDirectory /var/empty IsHidden 1 RealName 'Hafa TV players far away'
}

others() { # VALUES ALLOWED... Prints the values that aren't allowed.
  local values=$1; shift
  tr ' ' '\n' <<< "$values" | awk 'NF' | grep -vxF -e "$(printf '%s\n' "$@")" | tr '\n' ' ' || true
}

group_members() { # could|has GROUP FIRST [SECOND] (in LC_ALL=C order)
  local how=$1 group=$2 first=$3 second=${4:-} now extra who
  who=$first${second:+ and $second}
  [ -z "$(attribute "/Groups/$group" NestedGroups)" ] || die "$group should hold no other group."
  now=$(attribute "/Groups/$group" GroupMembership | tr ' ' '\n' | awk 'NF' | LC_ALL=C sort | tr '\n' ' ')
  extra=$(others "$now" "$first" "$second")
  if [ -n "$extra" ] || { [ "$how" = has ] && [ "$now" != "$first ${second:+$second }" ]; }; then
    die "$group should hold exactly $who. It holds: $now"
  fi
  # The directory lists members by ID too, and being on that list alone is enough to be in the group.
  extra=$(others "$(attribute "/Groups/$group" GroupMembers)" \
    "$(attribute "/Users/$first" GeneratedUID)" "${second:+$(attribute "/Users/$second" GeneratedUID)}")
  [ -z "$extra" ] || die "$group should hold exactly $who. By ID it also holds: $extra"
}

members() { # [could|has]. Exactly these accounts in each group, and nobody through another group.
  local how=${1:-has}
  group_members "$how" "$GROUP" "$GAMES_USER" "$TV_USER"
  group_members "$how" "$CONTROL_GROUP" "$CONTROL_USER" "$GAMES_USER"
  [ -z "$FAR" ] || group_members "$how" "$FAR_USER" "$FAR_USER"
}

ids_free() {
  id_free Users UniqueID "$GAMES_UID" "$GAMES_USER"
  id_free Groups PrimaryGroupID "$GAMES_GID" "$GROUP"
  id_free Users PrimaryGroupID "$GAMES_GID" "$GAMES_USER"
  id_free Groups PrimaryGroupID "$GAMES_CONTROL_GID" "$CONTROL_GROUP"
  id_free Users PrimaryGroupID "$GAMES_CONTROL_GID" ""
  [ -n "$FAR" ] || return 0
  id_free Users UniqueID "$GAMES_FAR_UID" "$FAR_USER"
  id_free Groups PrimaryGroupID "$GAMES_FAR_GID" "$FAR_USER"
  id_free Users PrimaryGroupID "$GAMES_FAR_GID" "$FAR_USER"
}
id_free() { # Users|Groups ATTRIBUTE ID OUR-NAME
  local other
  other=$(dscl . -list "/$1" "$2" | awk -v id="$3" -v ours="$4" '$NF == id && $1 != ours { print $1 }')
  [ -z "$other" ] || die "$2 $3 already belongs to $other. Choose a free one."
}

step_account() {
  local path
  [ -n "$(attribute "/Users/$CONTROL_USER" UniqueID)" ] || die "This Mac has no $CONTROL_USER account. Install the control service first."
  ids_free
  records could
  members could
  for path in "/Groups/$GROUP" "/Groups/$CONTROL_GROUP" "/Users/$GAMES_USER" ${FAR:+"/Groups/$FAR_USER" "/Users/$FAR_USER"}; do
    dscl . -read "$path" >/dev/null 2>&1 || run dscl . -create "$path"
  done
  records make
  # Always add both. A membership check says yes through the primary group alone.
  run dseditgroup -o edit -a "$TV_USER" -t user "$GROUP"
  run dseditgroup -o edit -a "$GAMES_USER" -t user "$GROUP"
  run dseditgroup -o edit -a "$CONTROL_USER" -t user "$CONTROL_GROUP"
  run dseditgroup -o edit -a "$GAMES_USER" -t user "$CONTROL_GROUP"
  [ -z "$FAR" ] || run dseditgroup -o edit -a "$FAR_USER" -t user "$FAR_USER"
  run records has
  run members
}

# --- Folders and access -----------------------------------------------------

step_folders() {
  ids_free
  records has
  members
  shared_folder
  folder "$TLS" "$TV_UID" "$GAMES_GID" 750
  folder "$LINK" "$TV_UID" "$GAMES_GID" 750
  folder "$CONTROL_LINK" "$GAMES_UID" "$GAMES_CONTROL_GID" 750
  [ -z "$GAMES_PHOTOS" ] || folder "$PHOTOS" "$CONTROL_UID" "$GAMES_CONTROL_GID" 750
  log_file "$LOG" "$GAMES_UID"
  [ -n "$FAR" ] || return 0
  folder "$FAR_LINK" "$GAMES_UID" "$GAMES_FAR_GID" 750
  folder "$FAR_STATE" 0 "$GAMES_FAR_GID" 750
  log_file "$FAR_LOG" 0
}

log_file() { # PATH OWNER
  root_path "${1%/*}"
  [ ! -L "$1" ] || die "$1 is a link."
  [ ! -e "$1" ] || [ -f "$1" ] || die "$1 must be a plain file."
  [ -f "$1" ] || run touch "$1"
  run chmod -N "$1"
  run chown "$2:0" "$1"
  run chmod 600 "$1"
}
expect_log() { # PATH OWNER
  [ "$(stat -f '%u %g %Lp %HT' "$1")" = "$2 0 600 Regular File" ] && ! has_rules "$1" || die "$1 is wrong. Run 'folders'."
}

far_key() { # The key is there, only root can change it, only the relay's account can read it, and it can be a key.
  local now
  now=$(stat -f '%u %g %Lp %HT' "$FAR_KEY" 2>/dev/null) || die "There's no key at $FAR_KEY. See 'Players far away' in the runbook."
  [ "$now" = "0 $GAMES_FAR_GID 440 Regular File" ] || die "$FAR_KEY is '$now'. It should be '0 $GAMES_FAR_GID 440 Regular File'."
  ! has_rules "$FAR_KEY" || die "$FAR_KEY has access rules. It should have none."
  awk '/[^A-Za-z0-9_-]/ || length($0) < 43 || length($0) > 128 { bad = 1 } END { exit bad || NR != 1 }' "$FAR_KEY" ||
    die "$FAR_KEY doesn't hold one key: a single line of 43 letters, digits, '-' and '_', or more."
}

ready() { # VERSION. Everything 'account', 'folders' and 'code' set up is still as it should be.
  local path changed
  ids_free
  records has
  members
  shared_folder
  for path in "$TLS" "$LINK"; do expect_folder "$path" "$TV_UID" "$GAMES_GID" 750 "Run 'folders'."; done
  expect_folder "$CONTROL_LINK" "$GAMES_UID" "$GAMES_CONTROL_GID" 750 "Run 'folders'."
  [ -z "$GAMES_PHOTOS" ] || expect_folder "$PHOTOS" "$CONTROL_UID" "$GAMES_CONTROL_GID" 750 "Run 'folders'."
  expect_log "$LOG" "$GAMES_UID"
  if [ -n "$FAR" ]; then
    expect_folder "$FAR_LINK" "$GAMES_UID" "$GAMES_FAR_GID" 750 "Run 'folders'."
    expect_folder "$FAR_STATE" 0 "$GAMES_FAR_GID" 750 "Run 'folders'."
    expect_log "$FAR_LOG" 0
  fi
  [ -d "$1" ] || die "The game server isn't installed. Run 'code', or 'rollback' if an update was interrupted."
  root_tree "$1"
  [ -f "$1/$LIST" ] || echo "An earlier installer put $1 there without a list of its files, so they're not compared."
  changed=$(changed_files "$1")
  [ -z "$changed" ] || die "These files in $1 were changed, lost or added since 'code' put it there: ${changed//$'\n'/, }"
}

step_verify() {
  local path
  ready "$CODE"
  # These come first. If sudo couldn't act as an account, every "can't open" below would look right.
  for path in "$GAMES_USER" "$CONTROL_USER" "$TV_USER" "$OTHER_USER"; do can "$path" -x "$SHARED"; done
  can "$GAMES_USER" -r "$CODE/games/server.mjs"
  for path in "$TLS" "$LINK"; do
    can "$TV_USER" -w "$path"
    can "$GAMES_USER" -r "$path"
    can "$GAMES_USER" -x "$path"
    cannot "$GAMES_USER" -w "$path"
  done
  # The control socket folder: the game account owns it, the control account can enter it.
  can "$GAMES_USER" -r "$CONTROL_LINK"
  can "$GAMES_USER" -w "$CONTROL_LINK"
  can "$GAMES_USER" -x "$CONTROL_LINK"
  can "$CONTROL_USER" -r "$CONTROL_LINK"
  can "$CONTROL_USER" -x "$CONTROL_LINK"
  cannot "$CONTROL_USER" -w "$CONTROL_LINK"
  for path in "$SHARED" "$CODE" "$CODE/games/server.mjs"; do cannot "$GAMES_USER" -w "$path"; done
  # Photos and the control page.
  for path in "$CONTROL_STATE" "$CONTROL_STATE/control.sock" "$SHARED/published"; do
    closed "$GAMES_USER" "$CONTROL_USER" "$path"
  done
  # Phone actions, the control page's certificate, pairing and the TV service's own files.
  for path in "$SHARED/status" "$SHARED/status/tv.sock" "$SHARED/control-tls" "$SHARED/control-tls/identity.pem" \
    "$TV_LIB" "$TV_STATE" "$TV_STATE/Pairing.json" "$TV_STATE/photos"; do
    closed "$GAMES_USER" "$TV_USER" "$path"
  done
  for path in "$INSTALL" "$ROOT/private/var/db/hafa-control-install"; do closed "$GAMES_USER" root "$path"; done
  # The control account can't reach the game certificate, TV socket or log.
  for path in "$TLS" "$TLS/identity.pem" "$LINK" "$LINK/games.sock"; do closed "$CONTROL_USER" "$TV_USER" "$path"; done
  cannot "$CONTROL_USER" -r "$LOG"
  ! as "$TV_USER" test -e "$LINK/games.sock" || can "$GAMES_USER" -w "$LINK/games.sock"
  # The TV account can't reach the control socket folder or game log.
  for path in "$CONTROL_LINK" "$CONTROL_LINK/control.sock"; do closed "$TV_USER" "$GAMES_USER" "$path"; done
  cannot "$TV_USER" -r "$LOG"
  ! as "$GAMES_USER" test -e "$CONTROL_LINK/control.sock" || can "$CONTROL_USER" -w "$CONTROL_LINK/control.sock"
  # Every other account is refused from all three game folders, their files and the log.
  for path in "$TLS" "$TLS/identity.pem" "$LINK" "$LINK/games.sock"; do closed "$OTHER_USER" "$TV_USER" "$path"; done
  for path in "$CONTROL_LINK" "$CONTROL_LINK/control.sock"; do closed "$OTHER_USER" "$GAMES_USER" "$path"; done
  closed "$OTHER_USER" "$GAMES_USER" "$LOG"
  # Which device is the house camera is for the game account alone.
  if grep -q '<key>HAFA_GAMES_STATE<' "$PLIST" 2>/dev/null; then
    expect_folder "$STATE" "$GAMES_UID" 0 700 "Run 'start'."
    can "$GAMES_USER" -w "$STATE"
    for path in "$OTHER_USER" "$CONTROL_USER" "$TV_USER"; do closed "$path" "$GAMES_USER" "$STATE"; done
  fi
  [ -z "$GAMES_PHOTOS" ] || verify_photos
  [ -z "$FAR" ] || verify_far
  [ ! -e "$RADIO_PLIST" ] || verify_radio
  [ ! -e "$QUIET_PLIST" ] || verify_quiet
}

verify_far() { # The relay's account has the one socket and its key. Nobody else has the key, and it has nothing else.
  local path owner
  far_key
  can "$FAR_USER" -x "$SHARED"
  [ ! -e "$CODE/games/far/messenger/service.mjs" ] || can "$FAR_USER" -r "$CODE/games/far/messenger/service.mjs"
  can "$FAR_USER" -r "$FAR_KEY"
  can "$FAR_USER" -x "$FAR_LINK"
  ! as "$GAMES_USER" test -e "$FAR_LINK/far.sock" || can "$FAR_USER" -w "$FAR_LINK/far.sock"
  for path in "$FAR_LINK" "$FAR_STATE" "$FAR_KEY" "$SHARED" "$CODE" "$CODE/games/deploy/far-run.sh"; do cannot "$FAR_USER" -w "$path"; done
  for path in -r -w -x; do can "$GAMES_USER" "$path" "$FAR_LINK"; done
  for owner in "$GAMES_USER" "$CONTROL_USER" "$TV_USER" "$OTHER_USER"; do
    for path in "$FAR_STATE" "$FAR_KEY"; do closed "$owner" "$FAR_USER" "$path"; done
    cannot "$owner" -r "$FAR_LOG"
  done
  for owner in "$CONTROL_USER" "$TV_USER" "$OTHER_USER"; do
    for path in "$FAR_LINK" "$FAR_LINK/far.sock"; do closed "$owner" "$GAMES_USER" "$path"; done
  done
  cannot "$FAR_USER" -r "$FAR_LOG"
  closed "$FAR_USER" "$GAMES_USER" "$LOG"
  for path in "$CONTROL_LINK" "$CONTROL_LINK/control.sock"; do closed "$FAR_USER" "$GAMES_USER" "$path"; done
  for path in "$CONTROL_STATE" "$CONTROL_STATE/control.sock" "$SHARED/published" ${GAMES_PHOTOS:+"$PHOTOS"}; do
    closed "$FAR_USER" "$CONTROL_USER" "$path"
  done
  for path in "$TLS" "$TLS/identity.pem" "$LINK" "$LINK/games.sock" "$SHARED/status" "$SHARED/status/tv.sock" "$SHARED/control-tls" \
    "$SHARED/control-tls/identity.pem" "$TV_LIB" "$TV_STATE" "$TV_STATE/Pairing.json" "$TV_STATE/photos"; do
    closed "$FAR_USER" "$TV_USER" "$path"
  done
  for path in "$INSTALL" "$ROOT/private/var/db/hafa-control-install"; do closed "$FAR_USER" root "$path"; done
  if as "$GAMES_USER" test -e "$FAR_LINK/open"; then echo "An evening with players far away is open right now."
  else
    far_idle || die "Something of $FAR_USER is running, and no evening is open. Look with: sudo ps -U $FAR_USER"
    ! far_left || die "No evening is open, and the relay's firewall rule is still there. 'start' takes it out."
  fi
}

verify_photos() { # The control account writes the photos for the games, the game account reads them, and nobody else does.
  local path
  for path in -r -w -x; do can "$CONTROL_USER" "$path" "$PHOTOS"; done
  can "$GAMES_USER" -r "$PHOTOS"
  can "$GAMES_USER" -x "$PHOTOS"
  cannot "$GAMES_USER" -w "$PHOTOS"
  if as "$CONTROL_USER" test -e "$PHOTOS/list.json"; then
    can "$GAMES_USER" -r "$PHOTOS/list.json"
    cannot "$GAMES_USER" -w "$PHOTOS/list.json"
  else
    echo "Not there yet, so not checked: $PHOTOS/list.json"
  fi
  for path in "$TV_USER" "$OTHER_USER"; do closed "$path" "$CONTROL_USER" "$PHOTOS"; done
}

# --- Versions ---------------------------------------------------------------

drop() { # Renamed first, so a half-deleted version never keeps its name.
  run rm -rf "$1.trash"
  if [ -e "$1" ]; then
    run mv "$1" "$1.trash"
    run rm -rf "$1.trash"
  fi
}

# What a release's games/ folder holds that the game server doesn't need. Anything else in there has to be
# a file the server reads when it loads, or 'code' stops and names it. What the server reads is always
# installed, also from a folder on this list.
left_out() { # FILE
  case "${1##*/}" in .*|*.md|*.test.mjs) return 0 ;; esac
  case "$1" in
    games/deploy/*|games/party/*) ;; # This installer, and the party version's scripts.
    games/look/*) ;; # Shared drawings and styles. Each game has its own copy of what it needs. all_covered counts these.
    # What lies beside a game's painter, right under the game: its studio and tools. What the painter itself is made of is read at the start.
    games/modules/*/look/*) [[ $1 =~ ^games/modules/[^/]+/look/ ]] || return 1 ;;
    games/painting/three-entry.mjs|games/painting/LICENSE.three.txt) ;; # How its three.js was made. What the painters share is read at the start, like they are.
    # What a game's sounds are made with. The sounds themselves are read, so they're installed.
    games/modules/*/sound/*.mjs|games/modules/*/sound/samples.json) [[ $1 =~ ^games/modules/[^/]+/sound/[^/]+$ ]] || return 1 ;;
    games/far/page/*|games/far/messenger/*|games/far/site.mjs) ;; # A far player's page and messenger. FAR_FILES brings the relay.
    games/try/*|games/samples/*|games/recorded/*) ;; # For trying games out and for tests, like the rest.
    games/fixture-server.mjs|games/record-games.mjs|games/table.mjs|games/pretend-tv.mjs|games/test-*.mjs) ;;
    games/camera/fetch-model.mjs|games/camera/measure.mjs|games/camera/recorded.json) ;; # Camera tools and recorded test joints.
    "$CAMERA_FILES"/*) ;; # camera_files has looked at these.
    games/live/measure.mjs|games/live/play.mjs|games/live/tv-server.mjs) ;;
    *) return 1 ;;
  esac
}

# The camera page's body model isn't in Git: games/camera/fetch-model.mjs puts it in this folder of the release.
# With GAMES_CAMERA=on it's installed, exactly the files in model.sha256 with those checksums, and nothing else.
CAMERA_FILES=games/camera/files
CAMERA_SUMS=games/camera/model.sha256
camera_files() {
  local sum size name now
  [ -n "$GAMES_CAMERA" ] || return 0
  [ -f "$RELEASE/$CAMERA_SUMS" ] || { echo "This release has no camera page, so it's left out."; return; }
  [ -d "$RELEASE/$CAMERA_FILES" ] || die "$RELEASE/$CAMERA_FILES is missing. See 'The camera page' in the runbook. Nothing was changed."
  while read -r sum size name; do
    add FILES "$CAMERA_FILES/$name"
    now=$(shasum -a 256 < "$RELEASE/$CAMERA_FILES/$name")
    [ "${now%% *}" = "$sum" ] || die "$RELEASE/$CAMERA_FILES/$name isn't the file it should be. Nothing was changed."
  done < "$RELEASE/$CAMERA_SUMS"
  while IFS= read -r name; do
    [[ " ${FILES[*]} " == *" $name "* ]] || die "$RELEASE/$name doesn't belong there. Nothing was changed."
  done <<< "$(cd "$RELEASE" && find "$CAMERA_FILES" ! -type d -print)"
}

# Adds a file or a folder of the release, once. The server's own code has a say in these names, and root
# uses them, so they're plain names: nothing absolute, no '..', no leading '-' or '.', no spaces. The
# release holds no links (root_tree), so such a name can't lead out of it.
add() { # FILES|FOLDERS NAME
  local name='[A-Za-z0-9_][A-Za-z0-9_.-]*'
  [[ $2 =~ ^$name(/$name)*$ ]] || die "The game server uses '$2', which isn't a name this installer accepts. Nothing was changed."
  if [ "$1" = FOLDERS ]; then
    [ -d "$RELEASE/$2" ] || die "$RELEASE/$2 isn't a folder. Nothing was changed."
    [[ " ${FOLDERS[*]-} " == *" $2 "* ]] || FOLDERS+=("$2")
  else
    [ -f "$RELEASE/$2" ] || die "$RELEASE/$2 is missing. See 'Prepare a release' in the runbook. Nothing was changed."
    [[ " ${FILES[*]-} " == *" $2 "* ]] || FILES+=("$2")
  fi
}

# Fills FILES with what the server needs: the modules it imports, and every file it reads when all of
# them are loaded. Those can bring more modules, so it goes round until nothing new turns up.
# FOLDERS gets the folders it lists, because one of them can be empty.
find_files() {
  local at=0 loaded=0 file how next path found
  FILES=() FOLDERS=()
  add FILES games/server.mjs
  add FILES "games/deploy/$JOB.plist.tmpl"
  # The relay for players far away is a program of its own. It's always installed, and runs only with its settings.
  for file in "${FAR_FILES[@]}"; do add FILES "$file"; done
  while [ "$loaded" -lt "${#FILES[@]}" ]; do
    while [ "$at" -lt "${#FILES[@]}" ]; do
      file=${FILES[$at]}
      at=$((at + 1))
      case "$file" in *.mjs) ;; *) continue ;; esac
      found=$(sed -nE "s/.*(from|import)[ (]*['\"](\.\.?\/[^'\"]+)['\"].*/\2/p" "$RELEASE/$file")
      while IFS= read -r next; do
        [ -n "$next" ] || continue
        path=$(cd "$RELEASE/$(dirname "$file")/$(dirname "$next")" && pwd -P)/${next##*/} || die "$file uses $next, which is missing."
        [[ $path == "$RELEASE"/* ]] || die "$file uses $next, which is outside the release."
        add FILES "${path#"$RELEASE"/}"
      done <<< "$found"
    done
    loaded=${#FILES[@]}
    found=$(load_all "$RELEASE" "${FILES[@]}") || die "The game server in $RELEASE doesn't load. Nothing was changed."
    while read -r how file; do
      case "$how" in
        "$MARK-reads") add FILES "$file" ;;
        "$MARK-lists") add FOLDERS "$file" ;;
      esac
    done <<< "$found"
  done
  camera_files
  all_covered
}

all_covered() { # Nothing the server may want later, in the middle of a game, is left behind.
  local file name all look=0
  all=$(cd "$RELEASE" && find games ! -type d -print)
  while IFS= read -r file; do
    [[ " ${FILES[*]} " != *" $file "* ]] || continue
    left_out "$file" ||
      die "$RELEASE/$file isn't read when the game server loads, and isn't in this installer's list of what to leave out."
    case "$file" in games/look/*) look=$((look + 1)) ;; esac
  done <<< "$all"
  [ "$look" = 0 ] || echo "Files of games/look left out, because the game server doesn't read them: $look"
  # A module that names something beside itself (MODULE_DIR) has to read it when it loads.
  for file in "${FILES[@]}"; do
    case "$file" in *.mjs) ;; *) continue ;; esac
    while IFS= read -r name; do
      [ -n "$name" ] || continue
      name=$(dirname "$file")/$name
      [[ " ${FILES[*]} ${FOLDERS[*]-} " == *" $name"[\ /]* ]] || die "$file names $name, but nothing there is read when the game server loads."
    done <<< "$(sed -nE "s/.*MODULE_DIR, '([^']+)'.*/\1/p" "$RELEASE/$file")"
  done
}

# The list of what was installed: the owner and mode of every file and folder, and each file's checksum.
# It stays beside the files.
LIST=files.sha256
release_sums() { (cd "$RELEASE" && shasum -a 256 "${FILES[@]/#/./}") | LC_ALL=C sort; }
listing() { # VERSION
  {
    find "$1" ! -path "$1/worked" ! -path "$1/$LIST" -exec stat -f '%Sp %u:%g %N' {} +
    find "$1" -type f ! -path "$1/worked" ! -path "$1/$LIST" -exec shasum -a 256 {} +
  } | sed "s|$1|.|" | LC_ALL=C sort
}
changed_files() { # VERSION. Prints what was changed, lost or added since 'code' put it there.
  local now
  [ -f "$1/$LIST" ] || return 0 # From an installer that didn't keep a list.
  now=$(listing "$1")
  { cat "$1/$LIST"; printf '%s\n' "$now"; } | LC_ALL=C sort | uniq -u | sed 's/^[^.]*//' | LC_ALL=C sort -u
}
intact() { # VERSION. It's still as 'code' put it there, and root's alone.
  [ -d "$1" ] && (root_tree "$1") 2>/dev/null && [ -z "$(changed_files "$1")" ]
}
same_release() { [ -f "$CODE/$LIST" ] && [ "$(release_sums)" = "$(grep -E '^[0-9a-f]{64} ' "$CODE/$LIST")" ] && intact "$CODE"; }

copy_files() {
  COPYFILE_DISABLE=1 tar -C "$RELEASE" -cf - -- "${FILES[@]}" | tar -C "$CODE.new" -xf -
  [ -z "${FOLDERS[*]-}" ] || (cd "$CODE.new" && mkdir -p -- "${FOLDERS[@]}")
}
write_list() { listing "$CODE.new" > "$CODE.new/$LIST"; }

# Runs a script that loads the server's code. That code may be new, and this happens in a dry run too. What
# keeps bad code out is that root alone can change the release (root_tree). This limits the harm of a mistake:
# the code runs as an account that owns nothing here and is in none of the groups, and Node lets it read that
# one folder, and write no file and start no program (--permission needs Node 22.13 or later). It can still
# use the network.
# It ends when the script does, whatever the code still has running, such as a timer. The time limit is for
# code that keeps the script waiting. It can't stop a loop that never lets go; Control-C does.
try_code() { # FOLDER SCRIPT [ARGUMENTS...]
  local code=$1 script="
    setTimeout(() => { console.error('Loading took more than a minute.'); process.exit(1) }, 60000).unref()
    $2
    process.stdout.write('', () => process.exit(0))"
  shift 2
  as "$OTHER_USER" "$NODE" --permission "--allow-fs-read=$code" --input-type=module -e "$script" "$code" "$@"
}

check_code() { # FOLDER. Every module and page in it loads.
  load_all "$1" >/dev/null || die "The game server in $1 doesn't load."
}
load_all() { # FOLDER [FILE...]. Without files, loads every module in the folder.
  local code=$1; shift
  try_code "$code" "$LOAD_ALL" "$MARK" "$@"
}
# Loads the modules and then all that the server loads when it starts. It prints each file that is read
# ("reads") and each folder that is listed ("lists"), on a line of its own whatever else the modules print.
# Only lines with this run's MARK count, so what the modules print doesn't pass for one by accident. Code
# that copies the mark gains nothing: 'add' takes only plain names of files in the release.
# A file that isn't there is an error, also when the server itself would go on without it.
# The server loads some modules only once it runs, so this doesn't stop at what server.mjs imports.
MARK=$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
# shellcheck disable=SC2016
LOAD_ALL='
  import fs from "node:fs"
  import { syncBuiltinESMExports } from "node:module"
  import { resolve } from "node:path"
  import { fileURLToPath } from "node:url"
  const [code, mark, ...files] = process.argv.splice(1), loaded = {}, missing = new Set()
  if (!files.length) files.push(...fs.readdirSync(code, { recursive: true }).sort())
  for (const [name, what] of [["readFileSync", "reads"], ["readdirSync", "lists"], ["lstatSync", "looks-at"]]) {
    const real = fs[name]
    fs[name] = (path, ...rest) => {
      const file = resolve(path instanceof URL ? fileURLToPath(path) : String(path))
      if (file.startsWith(code + "/")) {
        if (fs.existsSync(file)) console.log("\n" + mark + "-" + what + " " + file.slice(code.length + 1))
        else if (!missing.has(file)) { missing.add(file); console.error(file + " is missing.") }
      }
      return real(path, ...rest)
    }
  }
  syncBuiltinESMExports()
  for (const file of files) if (file.endsWith(".mjs")) loaded[file] = await import(code + "/" + file)
  const { DEFAULT_PUBLIC_DIR: publicDir, DEFAULT_SCREEN_DIR: screenDir } = loaded["games/server.mjs"]
  const { art, rejectedPacks } = loaded["games/content.mjs"].loadContent()
  if (rejectedPacks.length) throw Error("a word pack is damaged")
  const games = await loaded["games/modules.mjs"]?.loadModules()
  if (games?.rejected.length) throw Error("a game is damaged: " + JSON.stringify(games.rejected))
  loaded["games/http.mjs"].loadGuestAssets({ publicDir, art, modules: games?.modules })
  loaded["games/screen.mjs"].loadTvScreenAssets({ screenDir, art, modules: games?.modules })
  loaded["games/party.mjs"].loadPartyAssets({ screenDir, art, modules: games?.modules })
  if (missing.size) throw Error("files are missing")'

knows() { # FOLDER SETTING. That version reads the setting, a folder, and its launchd template has it.
  local said
  said=$(try_code "$1" "$READS_SETTING" "$MARK" "$2") || die "The game server in $1 doesn't load."
  grep -qx "$MARK-reads-setting" <<< "$said" && grep -q "<key>$2</key>" "$1/games/deploy/$JOB.plist.tmpl"
}
# The answer is a line of its own with this run's MARK, whatever else the modules print.
# shellcheck disable=SC2016
READS_SETTING='
  const [code, mark, name] = process.argv.splice(1)
  const { configFromEnv } = await import(code + "/games/server.mjs")
  const known = Object.values(configFromEnv({ [name]: "/a/folder" })).includes("/a/folder")
  if (known) console.log("\n" + mark + "-reads-setting")'

step_code() {
  ids_free
  records has
  root_path "${CODE%/*}"
  root_tree "$RELEASE" # Root installs only from a folder that root alone can change.
  find_files
  run rm -rf "$CODE.new" "$CODE.trash"
  if same_release; then echo "This release is already installed."; return; fi
  run mkdir "$CODE.new"
  run copy_files
  run chown -R 0:0 "$CODE.new"
  run find "$CODE.new" -type d -exec chmod 755 {} +
  run find "$CODE.new" -type f -exec chmod 644 {} + # Whatever Git says.
  run write_list
  run check_code "$CODE.new"
  # The running server has read its files already, so it doesn't notice the swap.
  if [ -e "$CODE/worked" ] && intact "$CODE"; then
    drop "$CODE.previous"
    run mv "$CODE" "$CODE.previous"
  else
    drop "$CODE" # Never seen working, or damaged since, so it isn't worth going back to.
  fi
  run mv "$CODE.new" "$CODE"
  echo "Run 'start' to use this version."
}

# --- Stopping and starting --------------------------------------------------

stopped() {
  local found=0
  ! launchctl print "system/$JOB" >/dev/null 2>&1 || return 1
  pgrep -u "$GAMES_UID" -f "${CODE//./\\.}/games/server\\.mjs" >/dev/null || found=$?
  [ "$found" = 1 ] # 1 means none. Anything else is a match or an error.
}

certificate() { # VERSION. Its own checks: owner, mode, host name, dates and key.
  # Only the game account can read the key, so this one can't use try_code. It can't write either.
  as "$GAMES_USER" "$NODE" --permission "--allow-fs-read=$1" "--allow-fs-read=$TLS" --input-type=module -e "$CHECK_CERTIFICATE" "$1" "$TLS" "$TV_UID" "$GAMES_GID" "$GAMES_HOST"
}
# shellcheck disable=SC2016
CHECK_CERTIFICATE='
  const [code, tlsDirectory, uid, gid, name] = process.argv.slice(1)
  const { readTLS, validateTLS } = await import(code + "/lan-tls.mjs")
  try { validateTLS(readTLS({ tlsDirectory, tlsUid: Number(uid), tlsGid: Number(gid) }), name) }
  catch (error) { console.error(error.message); process.exit(1) }'

# An older release closes connections from this Mac's own address, so this doesn't ask for a page. The server
# opens the port only after it has accepted the certificate, so our job's own process holding the port at this address is
# the proof.
answers() {
  local pid
  pid=$(launchctl print "system/$JOB" 2>/dev/null | awk '$1 == "pid" { print $3; exit }')
  [ -n "$pid" ] && [ -n "$(lsof -nP -t -a -p "$pid" "-iTCP@$ADDRESS:8756" -sTCP:LISTEN)" ]
}

make_plist() { # VERSION. Fills JOB_FILE with its launchd file, without writing it anywhere.
  local leave_out=()
  KEEPS_CAMERA=
  if ! knows "$1" HAFA_GAMES_CONTROL; then
    echo "This version of the game server doesn't know HAFA_GAMES_CONTROL yet, so it's left out of the job."
    leave_out+=(-e '/<key>HAFA_GAMES_CONTROL<\/key>/d')
  fi
  if [ -z "$GAMES_PHOTOS" ]; then
    leave_out+=(-e '/<key>HAFA_GAMES_PHOTOS/d')
  elif ! knows "$1" HAFA_GAMES_PHOTOS; then
    echo "This version of the game server doesn't know HAFA_GAMES_PHOTOS yet, so it's left out of the job."
    leave_out+=(-e '/<key>HAFA_GAMES_PHOTOS/d')
  fi
  if [ -z "$GAMES_CAMERA" ]; then
    leave_out+=(-e '/<key>HAFA_GAMES_CAMERA<\/key>/d')
  elif ! knows "$1" HAFA_GAMES_CAMERA || [ ! -d "$1/$CAMERA_FILES" ]; then
    echo "This version of the game server was installed without the camera page, so it's left out of the job. 'code' and then 'start' add it."
    leave_out+=(-e '/<key>HAFA_GAMES_CAMERA<\/key>/d')
  elif ! knows "$1" HAFA_GAMES_STATE; then
    echo "This version of the game server doesn't know the house camera yet, so HAFA_GAMES_STATE is left out of the job."
  else
    KEEPS_CAMERA=1
  fi
  [ -n "$KEEPS_CAMERA" ] || leave_out+=(-e '/<key>HAFA_GAMES_STATE<\/key>/d')
  if [ -z "$GAMES_STAGE" ]; then
    leave_out+=(-e '/<key>HAFA_GAMES_STAGE</d')
  elif ! knows "$1" HAFA_GAMES_STAGE; then
    echo "This version of the game server can't draw a game for the TV yet, so HAFA_GAMES_STAGE is left out of the job."
    leave_out+=(-e '/<key>HAFA_GAMES_STAGE</d')
  fi
  FAR_JOB_FILE=
  if [ -z "$FAR" ]; then
    leave_out+=(-e '/<key>HAFA_GAMES_FAR</d')
  elif [ ! -f "$1/games/deploy/$FAR_JOB.plist.tmpl" ] || ! knows "$1" HAFA_GAMES_FAR; then
    echo "This version of the game server has no relay yet, so nobody can play from far away with it."
    leave_out+=(-e '/<key>HAFA_GAMES_FAR</d')
  else
    FAR_JOB_FILE=$(sed -e "s|@NODE@|$NODE|" -e "s|@CODE@|$CODE|" -e "s|@ACCOUNT@|$FAR_USER|" -e "s|@ACCOUNT_UID@|$GAMES_FAR_UID|" \
      -e "s|@SOCKETS@|$FAR_LINK|" -e "s|@MESSENGER@|$GAMES_FAR_MESSENGER|" -e "s|@KEY@|$FAR_KEY|" -e "s|@LOG@|$FAR_LOG|" \
      "$1/games/deploy/$FAR_JOB.plist.tmpl")
    filled_in "$FAR_JOB_FILE"
  fi
  JOB_FILE=$(sed ${leave_out[@]+"${leave_out[@]}"} \
    -e "s|@NODE@|$NODE|" -e "s|@CODE@|$CODE|g" -e "s|@NAME@|$GAMES_HOST|" -e "s|@INTERFACE@|$GAMES_INTERFACE|" \
    -e "s|@TLS@|$TLS|" -e "s|@LINK@|$LINK|" -e "s|@CONTROL@|$CONTROL_LINK|" \
    -e "s|@PHOTOS@|$PHOTOS|" -e "s|@CONTROL_UID@|$CONTROL_UID|" -e "s|@GAMES_CONTROL_GID@|$GAMES_CONTROL_GID|" \
    -e "s|@STATE@|$STATE|" -e "s|@STAGE@|$GAMES_STAGE|" -e "s|@TV_UID@|$TV_UID|" -e "s|@GAMES_GID@|$GAMES_GID|" -e "s|@LOG@|$LOG|" -e "s|@FAR@|$FAR_LINK|" \
    "$1/games/deploy/$JOB.plist.tmpl")
  filled_in "$JOB_FILE"
}
filled_in() { # TEXT
  ! grep '@[A-Z_]*@' <<< "$1" || die "The launchd template has a name this script doesn't fill in."
  plutil -lint - <<< "$1" >/dev/null || die "The launchd file is not valid."
}

write_plist() { # PATH TEXT
  printf '%s\n' "$2" > "$1.new"
  chown 0:0 "$1.new"
  chmod 644 "$1.new"
}

can_start() { # VERSION. Everything that could refuse a start, checked while nothing has changed.
  local other
  ready "$1"
  root_path "${PLIST%/*}"
  check_code "$1"
  certificate "$1" || die "There's no good certificate copy for $GAMES_HOST in $TLS. See 'The certificate' in the runbook."
  ADDRESS=$(ipconfig getifaddr "$GAMES_INTERFACE") || die "$GAMES_INTERFACE has no address."
  other=$(lsof -nP -t -a -u "^$GAMES_UID" -iTCP:8756 -iTCP:8757 -sTCP:LISTEN || true)
  [ -z "$other" ] || die "Another program uses port 8756 or 8757 (process ${other//$'\n'/, }). If it's the party version, stop that first."
  if [ -n "$FAR" ]; then
    far_key
    for other in pfctl pkill sandbox-exec; do command -v "$other" >/dev/null || die "$other isn't on this Mac."; done
  fi
  make_plist "$1"
}

# --- The relay for players far away -----------------------------------------
# launchd starts far-run.sh when the game server opens an evening. In between nothing of it runs.

far_idle() { # No process of its account.
  local uid found=0
  uid=$(attribute "/Users/$FAR_USER" UniqueID)
  [ -n "$uid" ] || return 0
  pgrep -u "$uid" >/dev/null || found=$?
  [ "$found" = 1 ]
}
far_stopped() { ! launchctl print "system/$FAR_JOB" >/dev/null 2>&1 && far_idle; }

# What a run that was killed left in the firewall. This installer's own far-run.sh takes it out, because the installed
# version may be too old to have one.
far_left() {
  [ -e "$FAR_TOKEN" ] || [ -n "$(pfctl -a "$FAR_ANCHOR" -sr 2>/dev/null)" ] || [ -n "$(pfctl -a "$FAR_ANCHOR" -s Tables 2>/dev/null)" ]
}
far_clear() { HAFA_FAR_UID=$(attribute "/Users/$FAR_USER" UniqueID) /bin/bash "$RELEASE/games/deploy/far-run.sh" clear; }

far_off() { # Also when its settings have gone since. Its account, folders and key stay.
  ! launchctl print "system/$FAR_JOB" >/dev/null 2>&1 || run launchctl bootout "system/$FAR_JOB" || true
  far_stopped || wait_for 45 "The relay for players far away is still running after 45 seconds." far_stopped
  run rm -f "$FAR_PLIST" "$FAR_PLIST.new"
  # The games don't wait for this. The command says it at the end, and ends with an error.
  FAR_STUCK=
  ! far_left || run far_clear || FAR_STUCK=1
}

far_try() {
  HAFA_FAR_ACCOUNT=$FAR_USER HAFA_FAR_UID=$GAMES_FAR_UID HAFA_FAR_NODE=$NODE HAFA_FAR_SOCKETS=$FAR_LINK HAFA_FAR_MESSENGER=$GAMES_FAR_MESSENGER \
    HAFA_FAR_KEY=$FAR_KEY /bin/bash "$CODE/games/deploy/far-run.sh" try
}
far_on() {
  [ -z "$FAR_STUCK" ] || die "The games run. Players far away stay off, because what the relay left in the firewall couldn't be taken out. The lines from far-run.sh above say what. Run '$STEP' again. If it says the same, restart this Mac: that clears it."
  [ -n "$FAR_JOB_FILE" ] || return 0
  run far_try || die "The games run. Players far away stay off, because the firewall rule for them couldn't be shown to hold."
  run write_plist "$FAR_PLIST" "$FAR_JOB_FILE"
  run mv "$FAR_PLIST.new" "$FAR_PLIST"
  run launchctl bootstrap system "$FAR_PLIST" || die "The games run. Players far away stay off, because launchd didn't take their job."
  echo "Players far away can be let in. Nothing is open until somebody at home opens an evening."
}

step_start() {
  can_start "$CODE"
  restart
}

restart() {
  [ -z "$KEEPS_CAMERA" ] || folder "$STATE" "$GAMES_UID" 0 700
  run write_plist "$PLIST" "$JOB_FILE" # Whatever can go wrong with it does so while the old server still runs.
  far_off
  [ -n "$DRY" ] || GAMES_STOPPED=1
  # bootout can report an error while the job is still shutting down. Only the wait decides.
  ! launchctl print "system/$JOB" >/dev/null 2>&1 || run launchctl bootout "system/$JOB" || true
  wait_for 45 "The game server is still running after 45 seconds." stopped
  run mv "$PLIST.new" "$PLIST"
  run launchctl bootstrap system "$PLIST"
  wait_for 30 "The game server didn't open its port. See why: sudo tail -20 $LOG" answers
  run touch "$CODE/worked"
  GAMES_STOPPED=
  far_on
  echo "From a phone on the home Wi-Fi, open https://$GAMES_HOST:8756/ and check that the page loads with no warning."
}

step_rollback() {
  root_path "${CODE%/*}"
  if [ -d "$CODE.previous" ]; then
    can_start "$CODE.previous"
    drop "$CODE"
    run mv "$CODE.previous" "$CODE"
  else
    can_start "$CODE"
    echo "There's no earlier version to go back to, so this starts the one that's installed."
    run rm -rf "$CODE.trash"
  fi
  restart
}

# --- The radio of AirDrop and AirPlay ----------------------------------------
# quiet-radio.sh says what it does, and how the radio comes on again.

radio_job() {
  RADIO_JOB_FILE=$(sed -e "s|@RADIO_CODE@|$RADIO_CODE|" -e "s|@LOG@|$RADIO_LOG|" "$RELEASE/games/deploy/$RADIO_JOB.plist.tmpl")
  filled_in "$RADIO_JOB_FILE"
}
radio_gone() { ! launchctl print "system/$RADIO_JOB" >/dev/null 2>&1; }
radio_runs() { [[ $(launchctl print "system/$RADIO_JOB" 2>/dev/null) == *'state = running'* ]]; }
radio_stop() { # It turns the radio on itself before it ends.
  radio_gone || run launchctl bootout "system/$RADIO_JOB" || true
  wait_for 45 "The radio's program is still running after 45 seconds." radio_gone
}
radio_copy() {
  cp "$RELEASE/games/deploy/quiet-radio.sh" "$RADIO_CODE/quiet-radio.sh.new"
  chown 0:0 "$RADIO_CODE/quiet-radio.sh.new"
  chmod 644 "$RADIO_CODE/quiet-radio.sh.new"
  mv "$RADIO_CODE/quiet-radio.sh.new" "$RADIO_CODE/quiet-radio.sh"
}

step_radio() {
  root_tree "$RELEASE"
  root_path "${RADIO_PLIST%/*}"
  [[ $(ifconfig -v "$GAMES_INTERFACE" 2>/dev/null)$'\n' == *$'\n\ttype: Wi-Fi\n'* ]] ||
    die "$GAMES_INTERFACE isn't this Mac's Wi-Fi, so the radio is nothing to the games. Nothing was changed."
  ifconfig awdl0 >/dev/null 2>&1 || die "This Mac has no awdl0. Nothing was changed."
  radio_job
  log_file "$RADIO_LOG" 0
  radio_stop
  folder "$RADIO_CODE" 0 0 755
  run radio_copy
  run write_plist "$RADIO_PLIST" "$RADIO_JOB_FILE"
  run mv "$RADIO_PLIST.new" "$RADIO_PLIST"
  run launchctl bootstrap system "$RADIO_PLIST"
  wait_for 15 "The radio's program doesn't run. See why: sudo tail -20 $RADIO_LOG" radio_runs
  radio_heard
}

radio_heard() {
  [ -f "$CODE/games/tv-open.mjs" ] || echo "The installed game server doesn't say yet when it's open on the TV, so the radio stays on. 'code' and then 'start' change that."
}

step_radio_off() {
  root_tree "$RELEASE"
  radio_stop
  # Also when it was killed and had no time to. What it needs for that stays until it has worked.
  run /bin/bash "$RELEASE/games/deploy/quiet-radio.sh" up || die "The radio couldn't be turned on. Run 'radio-off' again, or restart this Mac: that turns it on."
  run rm -f "$RADIO_PLIST" "$RADIO_PLIST.new" "$INSTALL/radio-lock"
  drop "$RADIO_CODE"
  echo "Its log stays: $RADIO_LOG"
}

radio_rests() { [ ! -e "$RADIO_OFF" ]; }
verify_radio() {
  local path
  root_tree "$RADIO_CODE"
  root_path "$RADIO_PLIST"
  radio_job
  [ "$(< "$RADIO_CODE/quiet-radio.sh")" = "$(< "$RELEASE/games/deploy/quiet-radio.sh")" ] && [ "$(< "$RADIO_PLIST")" = "$RADIO_JOB_FILE" ] ||
    die "The radio's program isn't the one in this release. Run 'radio'."
  expect_log "$RADIO_LOG" 0
  for path in "$GAMES_USER" "$OTHER_USER"; do cannot "$path" -w "$RADIO_CODE/quiet-radio.sh"; done
  radio_runs || die "The radio's program doesn't run. Run 'radio'."
  radio_heard
  if as "$GAMES_USER" test -e "$CONTROL_LINK/tv-open"; then echo "The games are open on the TV right now."
  else wait_for 10 "The games aren't open on the TV, and the radio is still off. See why: sudo tail -20 $RADIO_LOG" radio_rests; fi
}

# --- Other programs on this Mac ----------------------------------------------
# quiet-mac.pl says what it does, and how everything is as it was again.

quiet_job() {
  QUIET_JOB_FILE=$(sed -e "s|@QUIET_CODE@|$QUIET_CODE|" -e "s|@LOG@|$QUIET_LOG|" "$RELEASE/games/deploy/$QUIET_JOB.plist.tmpl")
  filled_in "$QUIET_JOB_FILE"
}
quiet_gone() { ! launchctl print "system/$QUIET_JOB" >/dev/null 2>&1; }
quiet_runs() { [[ $(launchctl print "system/$QUIET_JOB" 2>/dev/null) == *'state = running'* ]]; }
quiet_stop() { # It puts everything back itself before it ends.
  quiet_gone || run launchctl bootout "system/$QUIET_JOB" || true
  wait_for 45 "quiet-mac.pl is still running after 45 seconds." quiet_gone
}
quiet_copy() {
  cp "$RELEASE/games/deploy/quiet-mac.pl" "$QUIET_CODE/quiet-mac.pl.new"
  chown 0:0 "$QUIET_CODE/quiet-mac.pl.new"
  chmod 644 "$QUIET_CODE/quiet-mac.pl.new"
  mv "$QUIET_CODE/quiet-mac.pl.new" "$QUIET_CODE/quiet-mac.pl"
}

step_quiet() {
  root_tree "$RELEASE"
  root_path "${QUIET_PLIST%/*}"
  [ -n "$GAMES_SLOW_ACCOUNT" ] || die "Whose programs? Add GAMES_SLOW_ACCOUNT=$TV_USER to $CONFIG. Nothing was changed."
  quiet_job
  log_file "$QUIET_LOG" 0
  quiet_stop
  folder "$QUIET_CODE" 0 0 755
  run quiet_copy
  run write_plist "$QUIET_PLIST" "$QUIET_JOB_FILE"
  run mv "$QUIET_PLIST.new" "$QUIET_PLIST"
  run launchctl bootstrap system "$QUIET_PLIST"
  wait_for 15 "quiet-mac.pl doesn't run. See why: sudo tail -20 $QUIET_LOG" quiet_runs
  quiet_heard
}

quiet_heard() {
  [ -f "$CODE/games/tv-open.mjs" ] || echo "The installed game server doesn't say yet when it's open on the TV, so nothing gets slow. 'code' and then 'start' change that."
}

step_quiet_off() {
  root_tree "$RELEASE"
  quiet_stop
  # Also when it was killed and had no time to. What it needs for that stays until it has worked.
  run "$PERL" "$RELEASE/games/deploy/quiet-mac.pl" back || die "Not every program could be put back. Run 'quiet-off' again, or restart this Mac: that puts them back."
  run rm -f "$QUIET_PLIST" "$QUIET_PLIST.new" "$INSTALL/quiet-lock" "$QUIET_NOTE.new"
  drop "$QUIET_CODE"
  echo "Its log stays: $QUIET_LOG"
}

quiet_rests() { [ ! -e "$QUIET_NOTE" ]; }
verify_quiet() {
  local path
  root_tree "$QUIET_CODE"
  root_path "$QUIET_PLIST"
  quiet_job
  [ "$(< "$QUIET_CODE/quiet-mac.pl")" = "$(< "$RELEASE/games/deploy/quiet-mac.pl")" ] && [ "$(< "$QUIET_PLIST")" = "$QUIET_JOB_FILE" ] ||
    die "quiet-mac.pl isn't the one in this release. Run 'quiet'."
  expect_log "$QUIET_LOG" 0
  for path in "$GAMES_USER" "$OTHER_USER"; do cannot "$path" -w "$QUIET_CODE/quiet-mac.pl"; done
  quiet_runs || die "quiet-mac.pl doesn't run. Run 'quiet'."
  quiet_heard
  if [ -z "$GAMES_SLOW_ACCOUNT" ]; then echo "GAMES_SLOW_ACCOUNT isn't set, so quiet-mac.pl slows nobody."
  else echo "While the games are open on the TV, programs of $GAMES_SLOW_ACCOUNT are slow: ${GAMES_SLOW_LEVEL:-all}."; fi
  as "$GAMES_USER" test -e "$CONTROL_LINK/tv-open" ||
    wait_for 10 "The games aren't open on the TV, and some programs are still slow. See why: sudo tail -20 $QUIET_LOG" quiet_rests
}

# --- Command line -----------------------------------------------------------

STEP=${1:-}
case "$STEP" in
  account|folders|code|start|verify|rollback|radio|radio-off|quiet|quiet-off) ;;
  *) usage; exit 2 ;;
esac
case "${2:-}" in
  '') ;;
  --dry-run) DRY=1 ;;
  *) usage; exit 2 ;;
esac
[ $# -le 2 ] || { usage; exit 2; }
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
for tool in awk dscl dseditgroup find ifconfig ipconfig launchctl lsof pgrep plutil shasum stat sudo tar; do
  command -v "$tool" >/dev/null || die "$tool isn't on this Mac."
done
load_config
"step_${STEP//-/_}"
if [ -n "$DRY" ]; then echo "Dry run of '$STEP'. Nothing was changed."; else echo "OK: $STEP"; fi
