#!/bin/bash
# Installs the Hafa TV control service on one Mac and moves the TV service onto
# its published photos. README.md beside this file is the runbook.
#
# How it stays safe:
# - Root only works in folders that root alone can change. Anything inside the
#   TV service's or the control service's own folders is done as that account.
# - A new version is built beside the old one as FOLDER.new and swapped in by
#   rename. The version to go back to waits as FOLDER.previous.
# - The old photo folder is renamed away before a new version starts, so nothing
#   hidden later can come back from it.
# - "unfinished" marks a step that began replacing versions and hasn't ended.
#   The next run then keeps the FOLDER.previous that's already saved.
# - 'update-page' has its own way back, FOLDER.page-previous, and its own marker,
#   "unfinished-page". It never stops, starts or changes the TV service.
set -euo pipefail
shopt -s nullglob
umask 077
warn() { printf '%s\n' "$*" >&2; }
die() { warn "Stopped: $*"; EXPLAINED=1; exit 1; }

usage() {
  cat <<'EOF'
Usage: sudo install-control.sh STEP [--dry-run]

  account        create the control account and the shared group
  folders        create the service's folders
  code           install the control server from this release
  private        start the control server with no network listener
  verify         check accounts, folders and who can read what
  stage          import the TV's photos into the control server
  switch         move the TV service onto the published photos
  network        open the control page on the home network
  update         install this release over both services
  rollback       go back to the versions before the last switch or update
  update-page    install only this release's control page. The TV service keeps running
  rollback-page  go back to the control page before the last update-page

--dry-run prints every command that would change something and runs none.
EOF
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
GROUP=_hafashare

INSTALL=$ROOT/private/var/db/hafa-control-install
CONFIG=$INSTALL/config
EXPECTED=$INSTALL/expected-hidden          # one file name per line, required
ACCEPTED=$INSTALL/accepted-missing-hidden  # the same, optional
STAGED=$INSTALL/staged                     # what 'stage' imported
UNFINISHED=$INSTALL/unfinished
PAGE_UNFINISHED=$INSTALL/unfinished-page

CODE=$ROOT/usr/local/lib/hafa-control
PAGE_PREVIOUS=$CODE.page-previous
STATE="$ROOT/Library/Application Support/HafaControl"
STAGING="$ROOT/Library/Application Support/HafaControl-staging"
SHARED="$ROOT/Library/Application Support/HafaTVShared"
PUBLISHED=$SHARED/published
GAME_PHOTOS=$SHARED/games-photos # Photos for the games. The games installer makes it, the control server fills it.
GAMES_USER=_hafagames
GAMES_GROUP=_hafagamectl
LOG=$ROOT/private/var/log/hafa-control.log
NODE=$ROOT/opt/homebrew/bin/node
PERL=$ROOT/usr/bin/perl
CONTROL_JOB=com.shimizu.hafa-control
CONTROL_PLIST=$ROOT/Library/LaunchDaemons/$CONTROL_JOB.plist

TV_LIB=$ROOT/Users/agent/.local/lib/hafa-tv-home
TV_STATE=$ROOT/Users/agent/.local/share/hafa-tv-home
TV_JOB=com.shimizu.hafa-tv-home
TV_PLIST=$ROOT/Library/LaunchDaemons/$TV_JOB.plist

# --- Running things ---------------------------------------------------------

DRY= DOING= EXPLAINED=
run() {
  if [ -n "$DRY" ]; then printf '+'; printf ' %q' "$@"; printf '\n'; return; fi
  DOING=$*
  "$@"
}
as() { # ACCOUNT COMMAND...
  local account=$1; shift
  if [ "$account" = root ]; then "$@"; else sudo -n -H -u "$account" -- "$@"; fi
}
tv() { as "$TV_USER" "$@"; }
control() { as "$CONTROL_USER" "$@"; }

wait_for() { # SECONDS PROBLEM COMMAND...
  local left=$1 problem=$2; shift 2
  if [ -n "$DRY" ]; then echo "+ wait up to $left s for: $*"; return; fi
  until "$@"; do
    [ "$left" -gt 0 ] || die "$problem"
    left=$((left - 1))
    sleep 1
  done
}

TV_STOPPED= PAGE_CHANGING=
finish() {
  local code=$?
  trap - EXIT INT TERM HUP
  set +e
  [ "$code" = 0 ] || [ -n "$EXPLAINED" ] || warn "Stopped: '$STEP' failed (code $code). Last change it tried: ${DOING:-none}"
  if [ "$code" != 0 ] && [ -n "$TV_STOPPED" ]; then
    # Whatever was half done, the start command needs a version and a photo folder.
    mend "$TV_USER" "$TV_LIB"
    tv test -d "$SHOWN" || tv mkdir -m 700 "$SHOWN"
    warn "THE TV SERVICE IS NOT RUNNING NORMALLY. Run 'rollback', or start it again:"
    warn "  sudo $0 rollback"
    if loaded "$TV_JOB"; then
      warn "  sudo launchctl kickstart -k system/$TV_JOB"
    else
      warn "  sudo launchctl bootstrap system $TV_PLIST"
    fi
  fi
  if [ "$code" != 0 ] && [ -n "$PAGE_CHANGING" ]; then
    trap '' INT TERM HUP PIPE
    warn "The TV service wasn't touched. Putting the control page from before back."
    (set -e; restore_page)
    if [ $? = 0 ]; then
      warn "The control page from before is running again."
    else
      warn "THE CONTROL PAGE IS NOT RUNNING. Run this to go back to the one from before:"
      warn "  sudo $0 rollback-page"
    fi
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

root_file() { # Root-owned plain file, not a link or folder.
  root_path "$1"
  [ "$(stat -f '%HT' "$1")" = 'Regular File' ] || die "$1 must be a plain file."
}

folder() { # PATH OWNER GROUP MODE
  root_path "${1%/*}"
  [ ! -L "$1" ] || die "$1 is a link. It should be a folder."
  [ -d "$1" ] || run mkdir "$1"
  run chmod -N "$1" # Drops access rules inherited from the parent folder.
  run chown "$2:$3" "$1"
  run chmod "$4" "$1"
}

expect_folder() { # PATH OWNER GROUP MODE
  local now
  root_path "${1%/*}"
  now=$(stat -f '%u %g %Lp %HT' "$1") || die "$1 is missing. Run 'folders'."
  [ "$now" = "$2 $3 $4 Directory" ] || die "$1 is '$now'. It should be '$2 $3 $4 Directory'."
}

each_folder() { # Runs one of the two functions above for each folder. The server makes the rest itself.
  "$1" "$STATE" "$CONTROL_UID" "$SHARED_GID" 700
  "$1" "$SHARED" 0 0 755
  "$1" "$PUBLISHED" "$CONTROL_UID" "$SHARED_GID" 750
  "$1" "$SHARED/status" "$TV_UID" "$SHARED_GID" 750
  "$1" "$SHARED/control-tls" "$TV_UID" "$SHARED_GID" 750
}

can() { as "$1" test "$2" "$3" || die "$1 should have access to $3 (test $2)."; }
cannot() { ! as "$1" test "$2" "$3" || die "$1 must not have access to $3 (test $2)."; }

# --- Settings ---------------------------------------------------------------

CONTROL_HOST= CONTROL_AWAY_HOST= CONTROL_WITHOUT_PORT= CONTROL_INTERFACE= CONTROL_UID= SHARED_GID= SHOWN_DIR= HIDDEN_DIR=
HAFA_CONTROL_IMMICH= HAFA_CONTROL_IMMICH_FROM=
HAFA_CONTROL_GAMES= HAFA_CONTROL_GAMES_DIR= HAFA_CONTROL_GAMES_UID= HAFA_CONTROL_GAMES_GID=
HAFA_CONTROL_MESSENGER=
HAFA_CONTROL_GAME_PHOTOS= HAFA_CONTROL_GAME_PHOTOS_GID=

setting() { # NAME PATTERN
  [[ ${!1} =~ ^($2)$ ]] || die "$1 is missing or wrong in $CONFIG."
}

load_config() {
  local key value folder='/[A-Za-z0-9 ._-]+(/[A-Za-z0-9 ._-]+)*'
  root_path "$CONFIG"
  [ "$(stat -f '%Lp %HT' "$CONFIG")" = '600 Regular File' ] || die "$CONFIG must be a file with mode 0600."
  while IFS='=' read -r key value || [ -n "$key" ]; do
    case "$key" in
      ''|'#'*) ;;
      CONTROL_HOST|CONTROL_AWAY_HOST|CONTROL_WITHOUT_PORT|CONTROL_INTERFACE|CONTROL_UID|SHARED_GID|SHOWN_DIR|HIDDEN_DIR|\
      HAFA_CONTROL_IMMICH|HAFA_CONTROL_IMMICH_FROM|\
      HAFA_CONTROL_MESSENGER|HAFA_CONTROL_GAME_PHOTOS|HAFA_CONTROL_GAME_PHOTOS_GID|\
      HAFA_CONTROL_GAMES|HAFA_CONTROL_GAMES_DIR|HAFA_CONTROL_GAMES_UID|HAFA_CONTROL_GAMES_GID) printf -v "$key" '%s' "$value" ;;
      *) die "$CONFIG has an unknown setting: $key" ;;
    esac
  done < "$CONFIG"
  setting CONTROL_HOST '[a-z][a-z0-9-]*(\.[a-z0-9-]+)+'
  if [ -n "$CONTROL_AWAY_HOST" ]; then
    setting CONTROL_AWAY_HOST '[a-z][a-z0-9-]*(\.[a-z0-9-]+)+'
    [ "$CONTROL_AWAY_HOST" != "$CONTROL_HOST" ] || die "CONTROL_HOST and CONTROL_AWAY_HOST are the same name."
  fi
  [ -z "$CONTROL_WITHOUT_PORT" ] || setting CONTROL_WITHOUT_PORT yes
  setting CONTROL_INTERFACE '[a-z]+[0-9]+'
  setting CONTROL_UID '[2-4][0-9][0-9]'
  setting SHARED_GID '[2-4][0-9][0-9]'
  setting SHOWN_DIR "$folder"
  setting HIDDEN_DIR "$folder"
  [[ $SHOWN_DIR/$HIDDEN_DIR/ != */../* ]] || die "Photo folders can't contain '..'."
  [ "$SHOWN_DIR" != "$HIDDEN_DIR" ] || die "SHOWN_DIR and HIDDEN_DIR are the same folder."
  if [ -n "$HAFA_CONTROL_IMMICH$HAFA_CONTROL_IMMICH_FROM" ]; then
    setting HAFA_CONTROL_IMMICH 'http://127\.0\.0\.1:[0-9]+'
    setting HAFA_CONTROL_IMMICH_FROM '[0-9]{4}-[0-9]{2}-[0-9]{2}'
  fi
  # The control server doesn't start at all with some of these, or with a host name it can't use.
  # The host name has the same rule as GAMES_HOST in the games installer.
  if [ -n "$HAFA_CONTROL_GAMES$HAFA_CONTROL_GAMES_DIR$HAFA_CONTROL_GAMES_UID$HAFA_CONTROL_GAMES_GID" ]; then
    setting HAFA_CONTROL_GAMES '[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]([a-z0-9-]*[a-z0-9])?'
    setting HAFA_CONTROL_GAMES_DIR '/Library/Application Support/HafaTVShared/games-control'
    setting HAFA_CONTROL_GAMES_UID '[2-4][0-9][0-9]'
    setting HAFA_CONTROL_GAMES_GID '[2-4][0-9][0-9]'
  fi
  if [ -n "$HAFA_CONTROL_MESSENGER" ]; then
    # The same rule as GAMES_FAR_MESSENGER in the games installer.
    setting HAFA_CONTROL_MESSENGER 'https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+'
    [ -n "$HAFA_CONTROL_GAMES" ] || die "HAFA_CONTROL_MESSENGER needs the four HAFA_CONTROL_GAMES lines."
  fi
  if [ -n "$HAFA_CONTROL_GAME_PHOTOS$HAFA_CONTROL_GAME_PHOTOS_GID" ]; then
    setting HAFA_CONTROL_GAME_PHOTOS '/Library/Application Support/HafaTVShared/games-photos'
    setting HAFA_CONTROL_GAME_PHOTOS_GID '[2-4][0-9][0-9]'
    [ "$HAFA_CONTROL_GAME_PHOTOS_GID" != "$SHARED_GID" ] || die "HAFA_CONTROL_GAME_PHOTOS_GID is the group of the TV's photos. The game account must not be in it."
  fi
  SHOWN=$ROOT$SHOWN_DIR
  HIDDEN=$ROOT$HIDDEN_DIR
  ARCHIVE=$SHOWN-archive # Once this exists, the photos have been handed over for good.
  TV_UID=$(attribute "/Users/$TV_USER" UniqueID)
  [ -n "$TV_UID" ] || die "This Mac has no $TV_USER account."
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
  record "$1" "/Groups/$GROUP" PrimaryGroupID "$SHARED_GID" Password '*' RealName 'Hafa TV shared files'
  record "$1" "/Users/$CONTROL_USER" UniqueID "$CONTROL_UID" PrimaryGroupID "$SHARED_GID" Password '*' \
    UserShell /usr/bin/false NFSHomeDirectory /var/empty IsHidden 1 RealName 'Hafa TV control'
}

members() {
  local now
  now=$(attribute "/Groups/$GROUP" GroupMembership | tr ' ' '\n' | sort | tr '\n' ' ')
  [ "$now" = "$CONTROL_USER $TV_USER " ] || die "$GROUP should hold exactly $CONTROL_USER and $TV_USER. It holds: $now"
}

id_free() { # Users|Groups ATTRIBUTE ID OUR-NAME
  local other
  other=$(dscl . -list "/$1" "$2" | awk -v id="$3" -v ours="$4" '$NF == id && $1 != ours { print $1 }')
  [ -z "$other" ] || die "$2 $3 already belongs to $other. Choose a free one."
}

step_account() {
  local path
  id_free Users UniqueID "$CONTROL_UID" "$CONTROL_USER"
  id_free Groups PrimaryGroupID "$SHARED_GID" "$GROUP"
  records could
  for path in "/Groups/$GROUP" "/Users/$CONTROL_USER"; do
    dscl . -read "$path" >/dev/null 2>&1 || run dscl . -create "$path"
  done
  records make
  # Always add both. A membership check says yes through the primary group alone.
  run dseditgroup -o edit -a "$TV_USER" -t user "$GROUP"
  run dseditgroup -o edit -a "$CONTROL_USER" -t user "$GROUP"
  run records has
  run members
}

# --- Folders and access -----------------------------------------------------

step_folders() {
  records has
  [ -d "${CODE%/*}" ] || folder "${CODE%/*}" 0 0 755
  each_folder folder
  root_path "${LOG%/*}"
  [ ! -L "$LOG" ] || die "$LOG is a link."
  [ -f "$LOG" ] || run touch "$LOG"
  run chown "$CONTROL_UID:0" "$LOG"
  run chmod 600 "$LOG"
}

ready() { # Everything 'account', 'folders' and 'code' set up is still as it should be.
  local path
  records has
  members
  each_folder expect_folder
  root_tree "$CODE"
  root_path "$TV_PLIST"
  [ "$(stat -f '%u %Lp %HT' "$LOG")" = "$CONTROL_UID 600 Regular File" ] || die "$LOG is wrong. Run 'folders'."
  can "$TV_USER" -r "$PUBLISHED"
  can "$CONTROL_USER" -w "$PUBLISHED"
  cannot "$TV_USER" -w "$PUBLISHED"
  for path in "$SHARED/status" "$SHARED/control-tls"; do
    can "$TV_USER" -w "$path"
    can "$CONTROL_USER" -r "$path"
    cannot "$CONTROL_USER" -w "$path"
  done
  for path in "$TV_LIB" "$TV_STATE" "$TV_STATE/Pairing.json"; do
    cannot "$CONTROL_USER" -r "$path"
    cannot "$CONTROL_USER" -x "$path"
  done
  for path in "$STATE" "$STATE/control.sqlite" "$LOG"; do
    cannot "$TV_USER" -r "$path"
    cannot "$TV_USER" -x "$path"
  done
  [ -z "$HAFA_CONTROL_GAME_PHOTOS" ] || game_photos_ready
}

game_photos_ready() { # The control server writes this folder, the game server reads it, and nobody else opens it.
  local now path wanted="$CONTROL_UID $HAFA_CONTROL_GAME_PHOTOS_GID 750 Directory" fix="Run 'folders' of the games installer."
  now=$(stat -f '%u %g %Lp %HT' "$GAME_PHOTOS") || die "$GAME_PHOTOS is missing. $fix"
  [ "$now" = "$wanted" ] || die "$GAME_PHOTOS is '$now'. It should be '$wanted'. $fix"
  [ -z "$(ls -lde "$GAME_PHOTOS" | sed -n '/^ [0-9]*: /p')" ] || die "$GAME_PHOTOS has access rules. It should have none. $fix"
  now=$(attribute "/Groups/$GAMES_GROUP" PrimaryGroupID)
  [ "$now" = "$HAFA_CONTROL_GAME_PHOTOS_GID" ] || die "HAFA_CONTROL_GAME_PHOTOS_GID isn't the ID of $GAMES_GROUP (${now:-none})."
  [ -z "$(attribute "/Groups/$GAMES_GROUP" NestedGroups)" ] || die "$GAMES_GROUP should hold no other group."
  now=$(attribute "/Groups/$GAMES_GROUP" GroupMembership | tr ' ' '\n' | awk 'NF' | LC_ALL=C sort | tr '\n' ' ')
  [ "$now" = "$CONTROL_USER $GAMES_USER " ] || die "$GAMES_GROUP should hold exactly $CONTROL_USER and $GAMES_USER. It holds: $now"
  can "$CONTROL_USER" -w "$GAME_PHOTOS"
  for path in -r -x; do
    can "$GAMES_USER" "$path" "$GAME_PHOTOS"
    cannot "$GAMES_USER" "$path" "$PUBLISHED" # The rest of the photos stay out of the games' reach.
    cannot "$TV_USER" "$path" "$GAME_PHOTOS"
  done
  cannot "$GAMES_USER" -w "$GAME_PHOTOS"
}

# --- Versions ---------------------------------------------------------------

CODE_SAVED= TV_SAVED=
begin() { # From here until the step ends, FOLDER.previous is the version running now.
  drop root "$PAGE_PREVIOUS" # It belongs to the TV version that's about to go.
  if [ -e "$UNFINISHED" ]; then
    [ ! -d "$CODE.previous" ] || CODE_SAVED=1
    ! tv test -d "$TV_LIB.previous" || TV_SAVED=1
    return
  fi
  drop root "$CODE.previous"
  drop "$TV_USER" "$TV_LIB.previous"
  run touch "$UNFINISHED"
}

drop() { # ACCOUNT FOLDER. Renamed first, so a half-deleted version never keeps its name.
  run as "$1" rm -rf "$2.trash"
  if as "$1" test -e "$2"; then
    run as "$1" mv "$2" "$2.trash"
    run as "$1" rm -rf "$2.trash"
  fi
}

mend() { # ACCOUNT FOLDER. Undoes a swap that stopped between its two renames.
  local from=$2.page-previous # Only there when 'update-page' made the last swap.
  as "$1" test -d "$from" || from=$2.previous
  if as "$1" test -e "$2" || ! as "$1" test -d "$from"; then return; fi
  [ -z "$DRY" ] || die "$2 is half replaced. A real run repairs that first, so a dry run can't show the rest."
  as "$1" mv "$from" "$2"
}

swap_in() { # ACCOUNT FOLDER SAVED. Puts FOLDER.new in place.
  if as "$1" test -e "$2"; then
    if [ -n "$3" ]; then drop "$1" "$2"; else run as "$1" mv "$2" "$2.previous"; fi
  fi
  run as "$1" mv "$2.new" "$2"
}

copy_modules() { # ACCOUNT FROM TO. Every module a service could load, without tests and their fixtures.
  local file files=()
  for file in "$2"/*.mjs "$2"/*.cjs "$2"/*.html; do
    case "$file" in
      *.test.mjs|*.fixture.mjs) ;;
      *) files+=("$file") ;;
    esac
  done
  [ ${#files[@]} -gt 0 ] || die "$2 has no modules."
  run as "$1" cp "${files[@]}" "$3/"
}

check_release() { # Root installs only from a folder that root alone can change.
  local file
  root_tree "$RELEASE"
  for file in bin/hafa-tv-home bin/hafa-photo-convert control/cli.mjs control/public control/deploy/open-door.pl games/look/icons home.cjs; do
    [ -e "$RELEASE/$file" ] || die "$RELEASE/$file is missing. See 'Prepare a release' in the runbook."
  done
}

build_code() {
  run rm -rf "$CODE.new"
  run mkdir "$CODE.new" "$CODE.new/control" "$CODE.new/games" "$CODE.new/games/look"
  copy_modules root "$RELEASE" "$CODE.new"
  copy_modules root "$RELEASE/control" "$CODE.new/control"
  run cp -R "$RELEASE/control/public" "$CODE.new/control/"
  run cp -R "$RELEASE/games/look/icons" "$CODE.new/games/look/"
  local icon game
  for icon in "$RELEASE"/games/modules/*/icon.svg; do # A release from before the games had folders has none.
    [ -f "$icon" ] || continue
    game=${icon%/icon.svg}
    run mkdir -p "$CODE.new/games/modules/${game##*/}"
    run cp "$icon" "$CODE.new/games/modules/${game##*/}/"
  done
  run cp "$RELEASE/bin/hafa-photo-convert" "$RELEASE/control/deploy/$CONTROL_JOB.plist.tmpl" "$RELEASE/control/deploy/open-door.pl" "$CODE.new/"
  run chown -R 0:0 "$CODE.new"
  run chmod -R u=rwX,go=rX "$CODE.new"
  run control "$NODE" --no-warnings -e "require('node:sqlite'); import(process.argv[1])" "$CODE.new/control/server.mjs"
  [ -z "$CONTROL_WITHOUT_PORT" ] || try_door "$CODE.new"
}

step_code() {
  records has
  root_path "${CODE%/*}"
  check_release
  ! switched || die "Both services are in use. 'update' replaces them in the right order."
  build_code
  swap_in root "$CODE" replace
}

build_tv() { # The version in place, with this release's program and pages and the published photos.
  local new=$TV_LIB.new
  run tv rm -rf "$new"
  run tv cp -Rp "$TV_LIB" "$new"
  run tv rm -rf "$new/assets" "$new/hafa-tv-home"
  run tv mkdir "$new/assets"
  copy_modules "$TV_USER" "$RELEASE" "$new/assets"
  run tv cp "$RELEASE/bin/hafa-tv-home" "$new/"
  run publish_settings write "$new"
  run tv chmod -R go= "$new"
  run tv "$new/hafa-tv-home" validate
}

publish_settings() { # write|changes FOLDER. 'changes' only prints the settings that 'write' would change.
  tv "$NODE" -e "$PUBLISH_SETTINGS" "$1" "$2/config.json" "$PUBLISHED" "$CONTROL_USER" "$GROUP" "$SHARED/status"
}
# shellcheck disable=SC2016
PUBLISH_SETTINGS='
  const [what, file, publishedDir, publishedOwner, sharedGroup, statusDir] = process.argv.slice(1)
  const settings = JSON.parse(fs.readFileSync(file, "utf8"))
  const wanted = { publishedDir, publishedOwner, sharedGroup, statusDir }
  if (what === "changes") {
    for (const name in wanted) if (settings[name] !== wanted[name]) console.log(`the ${name} setting in config.json`)
  } else fs.writeFileSync(file, JSON.stringify({ ...settings, ...wanted }, null, 2) + "\n")'

tv_setting() { # NAME [FOLDER]
  # shellcheck disable=SC2016
  tv "$NODE" -p 'JSON.parse(fs.readFileSync(process.argv[1], "utf8"))[process.argv[2]] ?? ""' "${2:-$TV_LIB}/config.json" "$1"
}

switched() { [ -n "$(tv_setting publishedDir)" ]; }

# --- Stopping and starting --------------------------------------------------

loaded() { launchctl print "system/$1" >/dev/null 2>&1; }

stopped() { # LABEL PROCESS LSOF-PORT...
  local label=$1 found=0; shift
  ! loaded "$label" || return 1
  pgrep -f "$1" >/dev/null || found=$?
  [ "$found" = 1 ] || return 1 # 1 means none. Anything else is a match or an error.
  shift
  [ -z "$(lsof -nP -t -sTCP:LISTEN "$@")" ]
}

stop_job() { # LABEL PROCESS LSOF-PORT...
  # bootout can report an error while the job is still shutting down. Only the wait decides.
  ! loaded "$1" || run launchctl bootout "system/$1" || true
  wait_for 45 "$1 is still running after 45 seconds." stopped "$@"
}

stop_tv() {
  local lib=${TV_LIB//./\\.}
  if [ -z "$DRY" ]; then
    warn "Stopping the TV service. Way back if it stops halfway:"
    warn "  sudo $0 $STEP"
    warn "  sudo $0 rollback"
    warn "  sudo launchctl bootstrap system $TV_PLIST"
    TV_STOPPED=1
  fi
  stop_job "$TV_JOB" "^$lib/hafa-tv-home run\$|$lib/assets/favorites-operator\\.mjs" -iTCP:8753 -iTCP:8754
}

tv_status() { tv "$TV_LIB/hafa-tv-home" status 2>/dev/null || true; }

tv_listening() { [[ " $(tv_status) " == *' host=listening '* ]]; }

start_tv() {
  # A service that was killed can leave a status behind that still says it's listening.
  run tv rm -f "$TV_STATE/Status.json"
  run launchctl bootstrap system "$TV_PLIST"
  wait_for 90 "The TV service started but hasn't said it's listening after 90 seconds. Check that the TV has power and network." \
    tv_listening
  TV_STOPPED=
}

tv_free() { # surely|probably. Only 'surely' refuses when the service can't tell.
  local status app
  loaded "$TV_JOB" || return 0
  status=$(tv_status)
  app=$(sed -n 's/.*app=\([A-Za-z]*\).*/\1/p' <<< "$status")
  case "$app" in
    off|launcher) return ;;
    native|jellyfin|web|otherInput)
      die "Someone may be watching (app=$app). Turn the TV off or go to Hafa TV, then run this again." ;;
  esac
  [ "$1" = probably ] || die "The TV service can't say whether the TV is free (app=${app:-none}). Nothing was changed."
}

stop_control() { stop_job "$CONTROL_JOB" "${CODE//./\\.}/control/cli\\.mjs serve" -iTCP:8755; }

control_mode() { root_path "$CONTROL_PLIST"; if grep -q -- --private "$CONTROL_PLIST"; then echo private; else echo network; fi; }

control_answers() { # private|network
  local address
  control env "HAFA_CONTROL_STATE=$STATE" "$NODE" "$CODE/control/cli.mjs" devices >/dev/null 2>&1 || return 1
  [ "$1" = network ] || return 0
  address=$(ipconfig getifaddr "$CONTROL_INTERFACE") || return 1
  curl -fsS -o /dev/null --max-time 5 --resolve "$CONTROL_HOST:8755:$address" "https://$CONTROL_HOST:8755/" 2>/dev/null
}

knows_games() { knows HAFA_CONTROL_GAMES HAFA_CONTROL_GAMES_DIR HAFA_CONTROL_GAMES_UID HAFA_CONTROL_GAMES_GID; }
knows_game_photos() { knows HAFA_CONTROL_GAME_PHOTOS HAFA_CONTROL_GAME_PHOTOS_GID; }
knows_messenger() { knows_games && knows HAFA_CONTROL_MESSENGER; }
knows() { # NAME... The installed server reads all of these settings, and its launchd template has them.
  local name
  for name in "$@"; do
    grep -Eq "^[^/]*env\.$name([^A-Z_]|\$)" "$CODE"/control/*.mjs || return 1
    grep -q "<key>$name</key>" "$CODE/$CONTROL_JOB.plist.tmpl" || return 1
  done
}

# --- The address without a port ----------------------------------------------

# Only root may open port 443. So the job starts open-door.pl as root, and that one opens the port, becomes the control
# account for good and starts the server. Without CONTROL_WITHOUT_PORT the job is what it always was.
has_door() { [ -n "$CONTROL_WITHOUT_PORT" ] && [ "$1" = network ] && knows_door; } # private|network
knows_door() { [ -f "$CODE/open-door.pl" ] && grep -Eq '^[^/]*env\.HAFA_CONTROL_DOOR([^A-Z_]|$)' "$CODE/control/cli.mjs"; }

try_door() { # FOLDER. Before the page that's running is stopped: does giving up root work on this Mac?
  run "$PERL" "$1/open-door.pl" "$CONTROL_USER" ||
    die "open-door.pl can't become $CONTROL_USER on this Mac. Take CONTROL_WITHOUT_PORT out of $CONFIG to go on without it."
}

door_answers() {
  local address
  address=$(ipconfig getifaddr "$CONTROL_INTERFACE") || return 1
  curl -fsS -o /dev/null --max-time 5 --resolve "$CONTROL_HOST:443:$address" "https://$CONTROL_HOST/" 2>/dev/null
}

DOOR_SHUT=
check_door() { # The page answers on its old port already, so this never stops a step that replaces something.
  local left=10
  until door_answers; do
    if [ "$left" = 0 ]; then
      DOOR_SHUT=1
      warn "THE PAGE DOESN'T ANSWER WITHOUT A PORT. It works at https://$CONTROL_HOST:8755. See why: sudo tail -20 $LOG"
      return
    fi
    left=$((left - 1))
    sleep 1
  done
}

same_door() { # The job is the one the settings ask for, and the port is open.
  local now=
  [ -f "$CONTROL_PLIST" ] && [ "$(control_mode)" = network ] || return 0
  ! grep -q 'open-door\.pl' "$CONTROL_PLIST" || now=1
  if has_door network; then
    [ -n "$now" ] || die "The control job doesn't open the address without a port yet. Run 'network'."
    door_answers || die "The page doesn't answer at https://$CONTROL_HOST. See why: sudo tail -20 $LOG"
  else
    [ -z "$now" ] || die "The control job still opens the address without a port. Run 'network'."
  fi
}

write_plist() { # private|network
  local new=$CONTROL_PLIST.new leave_out=() door=()
  [ "$1" = private ] || leave_out+=(-e '/--private/d')
  [ -n "$HAFA_CONTROL_IMMICH" ] || leave_out+=(-e '/HAFA_CONTROL_IMMICH/d')
  if [ -z "$HAFA_CONTROL_GAMES" ]; then
    leave_out+=(-e '/HAFA_CONTROL_GAMES/d')
  elif ! knows_games; then
    leave_out+=(-e '/HAFA_CONTROL_GAMES/d')
    echo "This version of the control server doesn't know the games settings yet, so they're left out of the job."
  fi
  if [ -z "$HAFA_CONTROL_MESSENGER" ]; then
    leave_out+=(-e '/HAFA_CONTROL_MESSENGER/d')
  elif ! knows_messenger; then
    leave_out+=(-e '/HAFA_CONTROL_MESSENGER/d')
    echo "This version of the control server doesn't know the messenger's address yet, so it's left out of the job."
  fi
  if [ -z "$HAFA_CONTROL_GAME_PHOTOS" ]; then
    leave_out+=(-e '/HAFA_CONTROL_GAME_PHOTOS/d')
  elif ! knows_game_photos; then
    leave_out+=(-e '/HAFA_CONTROL_GAME_PHOTOS/d')
    echo "This version of the control server doesn't know the photos for the games yet, so they're left out of the job."
  fi
  [ -n "$CONTROL_AWAY_HOST" ] || leave_out+=(-e '/HAFA_CONTROL_AWAY_NAME/d')
  [ -z "$CONTROL_AWAY_HOST" ] || grep -q '@AWAY_NAME@' "$CODE/$CONTROL_JOB.plist.tmpl" ||
    echo "The installed control page is older than its second address, so CONTROL_AWAY_HOST does nothing yet."
  if has_door "$1"; then
    door=(-e '/<key>UserName</d' -e "s|^\( *\)<string>@NODE@</string>\$|\\1<string>$PERL</string>\\
\\1<string>$CODE/open-door.pl</string>\\
\\1<string>$CONTROL_USER</string>\\
\\1<string>$CONTROL_INTERFACE</string>\\
\\1<string>@NODE@</string>|")
  elif [ -n "$CONTROL_WITHOUT_PORT" ] && [ "$1" = network ]; then
    echo "This version of the control server doesn't know the address without a port yet, so the page keeps its port."
  fi
  sed ${leave_out[@]+"${leave_out[@]}"} ${door[@]+"${door[@]}"} -e "s|@NODE@|$NODE|" -e "s|@CODE@|$CODE|" -e "s|@STATE@|$STATE|" \
    -e "s|@SHARED@|$SHARED|" -e "s|@NAME@|$CONTROL_HOST|" -e "s|@AWAY_NAME@|$CONTROL_AWAY_HOST|" -e "s|@INTERFACE@|$CONTROL_INTERFACE|" \
    -e "s|@TV_UID@|$TV_UID|" -e "s|@SHARED_GID@|$SHARED_GID|" -e "s|@LOG@|$LOG|" \
    -e "s|@IMMICH@|$HAFA_CONTROL_IMMICH|" -e "s|@IMMICH_FROM@|$HAFA_CONTROL_IMMICH_FROM|" \
    -e "s|@GAMES@|$HAFA_CONTROL_GAMES|" -e "s|@GAMES_DIR@|$ROOT$HAFA_CONTROL_GAMES_DIR|" \
    -e "s|@GAMES_UID@|$HAFA_CONTROL_GAMES_UID|" -e "s|@GAMES_GID@|$HAFA_CONTROL_GAMES_GID|" \
    -e "s|@MESSENGER@|$HAFA_CONTROL_MESSENGER|" \
    -e "s|@GAME_PHOTOS@|$ROOT$HAFA_CONTROL_GAME_PHOTOS|" -e "s|@GAME_PHOTOS_GID@|$HAFA_CONTROL_GAME_PHOTOS_GID|" \
    "$CODE/$CONTROL_JOB.plist.tmpl" > "$new"
  ! grep '@[A-Z_]*@' "$new" || die "The launchd template has a name this script doesn't fill in."
  # Without a user name launchd starts the job as root. Only open-door.pl may be started like that.
  grep -q "<key>UserName</key><string>$CONTROL_USER</string>" "$new" || grep -A 2 '<key>ProgramArguments<' "$new" | grep -qF "<string>$PERL</string>" ||
    die "The launchd file would run the control server as root."
  plutil -lint "$new" >/dev/null || die "The launchd file is not valid."
  chown 0:0 "$new"
  chmod 644 "$new"
  mv "$new" "$CONTROL_PLIST"
}

# Links for guests are made with the address in the job. A changed setting counts from the next start.
same_messenger() {
  local now
  [ -f "$CONTROL_PLIST" ] || return 0
  now=$(sed -n 's|.*<key>HAFA_CONTROL_MESSENGER</key><string>\(.*\)</string>.*|\1|p' "$CONTROL_PLIST")
  [ "$now" = "$HAFA_CONTROL_MESSENGER" ] || die "The control job has '$now' as the messenger, and $CONFIG has '$HAFA_CONTROL_MESSENGER'. Run 'network'."
}

# A server that looks after the photos for the games takes a hidden one out within seconds. When the one that's
# about to start doesn't, nothing may stay behind. The family's choices are in the control server's own database,
# and a later version that knows them fills the folder again. The old server has to be stopped, or it would too.
empty_unused_game_photos() {
  if [ -n "$HAFA_CONTROL_GAME_PHOTOS" ] && knows_game_photos; then return; fi
  control find -x "$GAME_PHOTOS" -mindepth 1 -delete || # -x: never into another disk.
    warn "Couldn't empty $GAME_PHOTOS. The games stop using what's in it within 10 minutes. Empty it by hand."
}

start_control() { # private|network. The old one has stopped.
  write_job "$1"
  start_job "$1"
}

write_job() {
  root_path "${CONTROL_PLIST%/*}"
  run control "$NODE" --no-warnings -e "require('node:sqlite'); import(process.argv[1])" "$CODE/control/server.mjs"
  run write_plist "$1"
}

start_job() {
  [ ! -d "$GAME_PHOTOS" ] || run empty_unused_game_photos
  run launchctl bootstrap system "$CONTROL_PLIST"
  # The first start publishes every photo before it answers: about 15 s for 1,000.
  wait_for 180 "The control server doesn't answer. See why: sudo tail -20 $LOG" control_answers "$1"
  ! has_door "$1" || run check_door
}

step_private() {
  ready
  stop_control
  start_control private
}

step_network() {
  ready
  switched || die "The TV service still shows its old photo folder. Run 'switch' first."
  control test -r "$SHARED/control-tls/identity.pem" || die "There's no control certificate yet. See the runbook."
  ! has_door network || try_door "$CODE"
  write_job network # The version stays the same, so a job that can't be written stops nothing.
  stop_control
  start_job network
  [ -z "$DOOR_SHUT" ] || die "The control page runs, but only with its port. Put that right and run 'network' again."
}

# --- Photos -----------------------------------------------------------------

photo_folders() {
  local path
  for path in "${1:-$SHOWN}" "$HIDDEN"; do
    if ! tv test -d "$path" || tv test -L "$path"; then die "$path should be a folder."; fi
  done
}

own_photo_folder() { # [FOLDER] The photo folder we empty has to be the one this version reads.
  [ "$(tv_setting photosDir "${1:-}")" = "$SHOWN" ] || die "SHOWN_DIR isn't the photosDir in the TV service's config.json."
}

archived() { tv test -e "$ARCHIVE"; }
shown_folder() { if archived; then echo "$ARCHIVE"; else echo "$SHOWN"; fi; }

listing() { # ACCOUNT SHOWN HIDDEN. Prints side, SHA-256 and name for each photo.
  # shellcheck disable=SC2016
  as "$1" /bin/bash -c '
    set -euo pipefail
    for side in shown hidden; do
      cd "$1"; shift
      find . -type f ! -name ".*" -exec shasum -a 256 {} + | sed "s/^/$side /"
    done' listing "$2" "$3" | LC_ALL=C sort
}

photos_unchanged() { [ -f "$STAGED" ] && listing "$TV_USER" "${1:-$SHOWN}" "$HIDDEN" | cmp -s - "$STAGED"; }

copy_folder() { # FROM TO. The TV's account reads and the control account writes.
  tv env COPYFILE_DISABLE=1 tar -C "$1" -cf - . | control tar -C "$2" -xf -
}

copy_list() { control tee "$2" < "$1" >/dev/null; } # FROM TO

empty_staging() {
  folder "$STAGING" "$CONTROL_UID" "$SHARED_GID" 700
  run control find "$STAGING" -mindepth 1 -delete
}

clean_staging() {
  [ -e "$STAGING" ] || return 0
  empty_staging
  run rmdir "$STAGING"
}

import_photos() { # Uses PHOTOS
  local report args=(--shown "$STAGING/shown" --hidden "$STAGING/hidden" --expect-hidden "$STAGING/expected")
  [ "$(listing "$CONTROL_USER" "$STAGING/shown" "$STAGING/hidden")" = "$PHOTOS" ] ||
    die "The photos changed while they were being copied. Run 'stage' again."
  [ ! -e "$ACCEPTED" ] || args+=(--accept-missing-hidden "$STAGING/accepted")
  report=$(control env "HAFA_CONTROL_STATE=$STATE" "$NODE" --no-warnings "$CODE/control/cli.mjs" import "${args[@]}") ||
    warn "The import reported a problem."
  control "$NODE" -e "$CHECK_REPORT" "$(count shown)" "$(count hidden)" "$report" ||
    die "The import isn't complete. Nothing changed on the TV."
}
count() { grep -c "^$1 " <<< "$PHOTOS" || true; }
# shellcheck disable=SC2016
CHECK_REPORT='
  const [shown, hidden, text] = process.argv.slice(1)
  if (!text) { console.error("The import gave no report."); process.exit(1) }
  const report = JSON.parse(text)
  let ok = report.shownBlocked === false
  for (const name of report.missingHidden) console.error("Missing from the hidden folder: " + name)
  for (const [side, files] of [["hidden", hidden], ["shown", shown]]) {
    const { added, duplicate, failed } = report[side]
    for (const { name, reason } of failed) console.error(`Failed, ${side}: ${name ?? ""} ${reason}`)
    console.log(`${side}: ${files} in the folder, ${added} added, ${duplicate} already known`)
    if (failed.length || added + duplicate !== Number(files)) ok = false
  }
  if (report.keptHidden.length) console.log(`${report.keptHidden.length} of the shown photos stay hidden`)
  if (!ok) process.exit(1)'

check_published() { # Uses PHOTOS
  local bad want have
  bad=$(control find "$PUBLISHED" -exec stat -f '%u %g %Lp %HT %N' {} + |
    awk -v owner="$CONTROL_UID $SHARED_GID" '
      index($0, owner " 750 Directory ") != 1 && index($0, owner " 640 Regular File ") != 1')
  [ -z "$bad" ] || die "The published set has a wrong owner or mode: $bad"
  want=$(awk '$1 == "hidden" { hidden[$2] } $1 == "shown" { shown[$2] }
    END { for (photo in shown) if (!(photo in hidden)) n++; print (n > 5000 ? 5000 : n + 0) }' <<< "$PHOTOS")
  # shellcheck disable=SC2016
  have=$(control "$NODE" -p '
    const [folder] = process.argv.slice(1)
    const { photos } = JSON.parse(fs.readFileSync(folder + "/manifest.json", "utf8"))
    photos.filter(id => fs.existsSync(`${folder}/photos/${id}.jpg`)).length === photos.length ? photos.length : "incomplete"
  ' "$PUBLISHED")
  [ "$have" = "$want" ] || die "The published set has $have photos. It should have $want. See 'The library no longer matches' in the runbook."
  echo "Published photos: $have"
}

save_staged() { # Uses PHOTOS
  printf '%s\n' "$PHOTOS" > "$STAGED.new"
  mv "$STAGED.new" "$STAGED"
}

step_stage() {
  local source=$SHOWN
  ready
  ! switched || die "The TV service already uses the published photos."
  [ ! -e "$UNFINISHED" ] || die "Run 'rollback' before staging again."
  if archived; then
    tv test -d "$SHOWN" && ! tv test -L "$SHOWN" && [ -z "$(tv ls -A "$SHOWN")" ] || die "$ARCHIVE exists and $SHOWN isn't empty."
    source=$ARCHIVE
  fi
  root_file "$EXPECTED"
  if [ -e "$ACCEPTED" ] || [ -L "$ACCEPTED" ]; then root_file "$ACCEPTED"; fi
  grep -q '[^[:space:]]' "$EXPECTED" || die "$EXPECTED must list the photos that have to stay hidden, one name per line."
  photo_folders "$source"
  own_photo_folder
  control_answers private || die "The control server doesn't answer. Run 'private' first."
  PHOTOS=$(listing "$TV_USER" "$source" "$HIDDEN")
  empty_staging
  run control mkdir "$STAGING/shown" "$STAGING/hidden"
  run copy_folder "$source" "$STAGING/shown"
  run copy_folder "$HIDDEN" "$STAGING/hidden"
  run copy_list "$EXPECTED" "$STAGING/expected"
  [ ! -e "$ACCEPTED" ] || run copy_list "$ACCEPTED" "$STAGING/accepted"
  run import_photos
  run check_published
  run save_staged
  clean_staging
}

empty_photos() { # Leaves an empty photo folder, with whatever it held set aside.
  local aside=$ARCHIVE
  if tv test -d "$SHOWN" && ! tv test -L "$SHOWN" && [ -z "$(tv ls -A "$SHOWN")" ]; then return; fi
  if tv test -e "$SHOWN" || tv test -L "$SHOWN"; then
    ! archived || aside=$ARCHIVE-$(date +%Y%m%d-%H%M%S)
    run tv mv "$SHOWN" "$aside"
  fi
  run tv mkdir -m 700 "$SHOWN"
}

# --- Replacing versions -----------------------------------------------------

step_switch() {
  local mode
  root_path "${CODE%/*}"
  page_finished
  mend root "$CODE"
  mend "$TV_USER" "$TV_LIB"
  ready
  check_release
  mode=$(control_mode)
  if switched && [ ! -e "$UNFINISHED" ]; then
    loaded "$TV_JOB" && tv_listening || die "The TV service was already switched but isn't listening. Run 'rollback'."
    echo "The TV service was already switched. Use 'update' for a new release."
    return
  fi
  [ -f "$STAGED" ] || die "Run 'stage' first. If $ARCHIVE exists, see 'Photos changed after stage' in the runbook."
  own_photo_folder
  photo_folders "$(shown_folder)"
  if archived; then
    photos_unchanged "$ARCHIVE" || die "The archived photos don't match 'stage'. Run 'rollback', then see 'Photos changed after stage' in the runbook."
  else
    photos_unchanged || die "The photos changed since 'stage'. Run 'stage' again."
  fi
  control_answers "$mode" || die "The control server doesn't answer. Run 'private' first."
  tv_free "$(certainty)"
  clean_staging
  build_tv
  begin
  stop_tv
  archived || photos_unchanged || die "The photos changed while the TV service was stopping. Run 'rollback', then see 'Photos changed after stage' in the runbook."
  empty_photos
  [ -n "$DRY" ] || photos_unchanged "$(shown_folder)" || die "The archived photos don't match 'stage'. Run 'rollback', then see 'Photos changed after stage' in the runbook."
  swap_in "$TV_USER" "$TV_LIB" "$TV_SAVED"
  start_tv
  run rm "$UNFINISHED"
  check_tv
}

certainty() { if [ -e "$UNFINISHED" ]; then echo probably; else echo surely; fi; }
check_tv() {
  [ -z "$DRY" ] || return 0
  if switched; then echo "At the TV, press Home on the remote and check that Hafa TV opens with photos."
  else echo "At the TV, press Home on the remote and check that Hafa TV opens with no photos."; fi
}

sig() { # ACCOUNT DIR FIND-ARGS...
  # shellcheck disable=SC2016
  as "$1" /bin/bash -c 'set -euo pipefail; cd "$1"; shift; find . ${1+"$@"} -type f -exec shasum -a 256 {} + | LC_ALL=C sort' sig "${@:2}"
}

MODULES=(-maxdepth 1 \( -name '*.mjs' -o -name '*.cjs' -o -name '*.html' \) ! -name '.*' ! -name '*.test.mjs' ! -name '*.fixture.mjs')

# Names what this release changes for the TV service, one thing per line. Nothing
# printed means nothing changes. It fails when it can't tell. It checks each result
# itself, because a caller's 'if' or '||' switches off 'set -e' in here.
tv_changes() {
  local want have
  { tv cmp -s "$RELEASE/bin/hafa-tv-home" "$TV_LIB/hafa-tv-home" && tv test -x "$TV_LIB/hafa-tv-home"; } ||
    echo "the TV program (hafa-tv-home)"
  want=$(sig root "$RELEASE" "${MODULES[@]}") && have=$(sig "$TV_USER" "$TV_LIB/assets") || return 1
  # Each line is a SHA-256, two spaces and ./NAME. One that isn't on both sides was changed, added or removed.
  { LC_ALL=C comm -3 <(printf '%s\n' "$want") <(printf '%s\n' "$have") | sed -e $'s/^\t//' | cut -c 69- | LC_ALL=C sort -u; } || return 1
  publish_settings changes "$TV_LIB"
}

same_page() { # Each listing is its own assignment, so one that fails counts as different.
  local want have
  cmp -s "$RELEASE/bin/hafa-photo-convert" "$CODE/hafa-photo-convert" && control test -x "$CODE/hafa-photo-convert" &&
    cmp -s "$RELEASE/control/deploy/$CONTROL_JOB.plist.tmpl" "$CODE/$CONTROL_JOB.plist.tmpl" &&
    cmp -s "$RELEASE/control/deploy/open-door.pl" "$CODE/open-door.pl" &&
    want=$(sig root "$RELEASE" "${MODULES[@]}") &&
    have=$(sig root "$CODE" -maxdepth 1 ! -name hafa-photo-convert ! -name open-door.pl ! -name "$CONTROL_JOB.plist.tmpl") && [ "$have" = "$want" ] &&
    want=$(sig root "$RELEASE/control" "${MODULES[@]}") &&
    have=$(sig root "$CODE/control" -maxdepth 1) && [ "$have" = "$want" ] &&
    want=$(sig root "$RELEASE/control/public") &&
    have=$(sig root "$CODE/control/public") && [ "$have" = "$want" ] &&
    want=$(sig root "$RELEASE/games/look/icons") &&
    have=$(sig root "$CODE/games/look/icons") && [ "$have" = "$want" ] &&
    want=$(sig root "$RELEASE/games" -maxdepth 3 -path './modules/*/icon.svg') &&
    have=$(sig root "$CODE/games" -path './modules/*') && [ "$have" = "$want" ]
}

same_release() { local changes; changes=$(tv_changes) && [ -z "$changes" ] && same_page; }

step_update() {
  local mode
  root_path "${CODE%/*}"
  page_finished
  mend root "$CODE"
  mend "$TV_USER" "$TV_LIB"
  ready
  check_release
  mode=$(control_mode)
  switched || die "Run 'switch' before the first update."
  own_photo_folder
  if [ ! -e "$UNFINISHED" ] && same_release; then
    loaded "$TV_JOB" && tv_listening && control_answers "$mode" || die "Both services already have this release, but one isn't answering. Run 'rollback'."
    echo "Both services already run this release. Nothing changed."
    return
  fi
  tv_free "$(certainty)"
  build_tv
  build_code
  begin
  # The TV service goes first. An older one blinks when the server publishes something new to it.
  stop_tv
  empty_photos
  swap_in "$TV_USER" "$TV_LIB" "$TV_SAVED"
  start_tv
  stop_control
  swap_in root "$CODE" "$CODE_SAVED"
  start_control "$mode"
  run rm "$UNFINISHED"
  check_tv
}

step_rollback() {
  local restore_tv= restore_code= interrupted= mode
  root_path "$TV_PLIST"
  root_path "${CODE%/*}"
  mend root "$CODE"
  mend "$TV_USER" "$TV_LIB"
  ! tv test -d "$TV_LIB.previous" || restore_tv=1
  [ ! -d "$CODE.previous" ] || restore_code=1
  [ ! -e "$UNFINISHED" ] || interrupted=1
  if [ -z "$restore_tv$interrupted" ]; then
    echo "No version has been replaced, so there's nothing to go back to. To go back to an earlier page only, use 'rollback-page'."
    return
  fi
  own_photo_folder "$TV_LIB${restore_tv:+.previous}"
  tv_free probably
  run touch "$UNFINISHED"
  if [ -e "$PAGE_UNFINISHED" ]; then
    # An 'update-page' was stopped halfway. Start from the page before it.
    interrupted=1
    put_page_back
    run rm "$PAGE_UNFINISHED"
  fi
  drop root "$PAGE_PREVIOUS"
  if [ -n "$restore_tv" ]; then
    run tv rm -rf "$TV_LIB.new"
    run tv cp -Rp "$TV_LIB.previous" "$TV_LIB.new"
  fi
  # The TV comes back first. Its home screen matters more than a moment of blinking photos.
  stop_tv
  # If these photos aren't the ones 'stage' imported, 'switch' has to ask for a new 'stage'.
  photos_unchanged "$(shown_folder)" || run rm -f "$STAGED"
  empty_photos
  [ -z "$restore_tv" ] || swap_in "$TV_USER" "$TV_LIB" saved
  start_tv
  if [ -n "$restore_code$interrupted" ]; then
    mode=$(control_mode)
    if [ -n "$restore_code" ]; then
      run rm -rf "$CODE.new"
      run cp -Rp "$CODE.previous" "$CODE.new"
    fi
    stop_control
    [ -z "$restore_code" ] || swap_in root "$CODE" saved
    start_control "$mode"
  fi
  run rm "$UNFINISHED"
  check_tv
}

# --- Only the control page --------------------------------------------------

# While "unfinished-page" is there, the page to go back to is FOLDER.page-previous,
# or the one in place when that folder doesn't exist.

page_finished() {
  local step=rollback-page
  [ ! -e "$UNFINISHED" ] || step=rollback
  [ ! -e "$PAGE_UNFINISHED" ] || die "The last 'update-page' or 'rollback-page' didn't finish. Run '$step' first."
}

put_page_back() {
  [ -d "$PAGE_PREVIOUS" ] || return 0
  drop root "$CODE"
  run mv "$PAGE_PREVIOUS" "$CODE"
}

restore_page() {
  stop_control
  put_page_back
  start_control "$(control_mode)"
  run rm -f "$PAGE_UNFINISHED"
}

step_update_page() {
  local mode changes
  root_path "${CODE%/*}"
  [ ! -e "$UNFINISHED" ] || die "The last 'switch', 'update' or 'rollback' didn't finish. Run that again or 'rollback' first."
  mend root "$CODE"
  ready
  check_release
  mode=$(control_mode)
  switched || die "Run 'switch' before the first update."
  changes=$(tv_changes) || die "Can't compare this release with the TV service. Nothing was changed."
  if [ -n "$changes" ]; then
    warn "This release also changes the TV service:"
    warn "$(sed 's/^/  /' <<< "$changes")"
    die "Use 'update' for this release when nobody is watching. Nothing was changed."
  fi
  cmp -s "$RELEASE/MacPairing/deploy/$TV_JOB.plist" "$TV_PLIST" ||
    die "This release has another job file for the TV service ($TV_JOB.plist), and no step installs that. See 'Update only the page' in the runbook. Nothing was changed."
  if [ ! -e "$PAGE_UNFINISHED" ] && same_page; then
    control_answers "$mode" || die "The control page already has this release but isn't answering. Run '$mode', or 'rollback-page' if there was a page before it."
    echo "The control page already has this release. Nothing changed."
    return
  fi
  build_code
  [ -e "$PAGE_UNFINISHED" ] || drop root "$PAGE_PREVIOUS"
  [ -n "$DRY" ] || PAGE_CHANGING=1
  run touch "$PAGE_UNFINISHED"
  stop_control
  # A page that didn't finish the last time isn't one to go back to.
  if [ -d "$PAGE_PREVIOUS" ]; then drop root "$CODE"; else run mv "$CODE" "$PAGE_PREVIOUS"; fi
  run mv "$CODE.new" "$CODE"
  start_control "$mode"
  run rm "$PAGE_UNFINISHED"
  PAGE_CHANGING=
  [ -n "$DRY" ] || echo "The new control page answers. The TV service kept running."
}

step_rollback_page() {
  local have want
  root_path "${CODE%/*}"
  [ ! -e "$UNFINISHED" ] || die "The last 'switch', 'update' or 'rollback' didn't finish. Run 'rollback'."
  if [ ! -d "$PAGE_PREVIOUS" ] && [ ! -e "$PAGE_UNFINISHED" ]; then
    echo "Only the last 'update-page' can be undone, and only once. There's none to undo."
    return
  fi
  if [ ! -e "$PAGE_UNFINISHED" ]; then
    # An older copy of this script can replace the TV service without dropping this page.
    want=$(sig root "$PAGE_PREVIOUS" "${MODULES[@]}")
    have=$(sig "$TV_USER" "$TV_LIB/assets")
    [ "$have" = "$want" ] || die "The page from before belongs to another version of the TV service. Use 'rollback' to go back with both. Nothing was changed."
  fi
  run touch "$PAGE_UNFINISHED"
  restore_page
}

# --- Command line -----------------------------------------------------------

STEP=${1:-}
case "$STEP" in
  account|folders|code|private|verify|stage|switch|network|update|rollback|update-page|rollback-page) ;;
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
for tool in awk cmp comm curl dscl dseditgroup find ipconfig launchctl lsof pgrep plutil shasum stat sudo tar; do
  command -v "$tool" >/dev/null || die "$tool isn't on this Mac."
done
load_config
# Emptying it would do nothing behind a link, so this stops before any service does.
[ ! -L "$GAME_PHOTOS" ] || die "$GAME_PHOTOS is a link, so the photos for the games can't be emptied. Look where it leads, empty that by hand, remove the link, and run this again. Nothing was changed."
if [ "$STEP" = verify ]; then ready; same_messenger; same_door; else "step_${STEP//-/_}"; fi
if [ -n "$DRY" ]; then echo "Dry run of '$STEP'. Nothing was changed."; else echo "OK: $STEP"; fi
