#!/bin/bash
# Step-by-step, idempotent installer, verifier, cutover, rollback and uninstall
# tool for the Hafa TV control service.
#
# Never touches the real system when HAFA_ROOT is set to a temporary test root,
# and refuses to run with real system commands in test mode or without root on
# the live system.
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
PYTHON3="${PYTHON3_BIN:-python3}"

DRY_RUN=0
STEP=""
CONFIG_FILE=""
LAUNCHD_MODE=""
REMOVE_PHOTO_DB=0

usage() {
  cat <<'EOF'
Usage: control/deploy/install-control.sh <step> --config <path> [options]

Steps:
  account        Create or verify hidden control account and shared group
  folders        Create or verify private and shared folders with exact owners/modes
  code           Install root-owned control code, converter binary and plist templates
  launchd        Install and start control LaunchDaemon (--mode private|network)
  verify         Verify accounts, group membership, owners, modes, symlinks and isolation
  stage          Copy shown/hidden photos to staging, run private import, verify counts/hashes
  clean-staging  Remove the cutover staging folder safely
  switch         Cut over TV service to publishedDir (checks TV idle, stops old job,
                 saves rollback bundle, checks photos unchanged, archives old photos,
                 confirms old folder empty, installs new config, starts service)
  rollback       Restore the saved pre-cutover TV service (empty photosDir -> no photos)
  uninstall      Remove only what this installer created (keeps photo DB unless
                 --remove-photo-database is explicitly passed)

Options:
  --config <path>          Required private configuration file (mode 0600, outside repo)
  --dry-run                Print the exact plan and change nothing
  --mode private|network   Mode for the 'launchd' step
  --remove-photo-database  Explicitly remove CONTROL_STATE_DIR during 'uninstall'
EOF
}

say() {
  printf '%s\n' "$*"
}

plan() {
  printf '[dry-run] %s\n' "$*"
}

fail() {
  local msg="$1"
  local recovery="${2:-Fix the reported error and rerun this step safely.}"
  printf 'ERROR: %s\n' "$msg" >&2
  printf 'RECOVERY: %s\n' "$recovery" >&2
  exit 1
}

if [[ $# -lt 1 ]]; then
  usage >&2
  exit 2
fi

case "$1" in
  -h|--help)
    usage
    exit 0
    ;;
  account|folders|code|launchd|verify|stage|clean-staging|switch|rollback|uninstall)
    STEP="$1"
    shift
    ;;
  *)
    fail "Unknown step: $1" "Run with --help to list valid steps."
    ;;
esac

while [[ $# -gt 0 ]]; do
  case "$1" in
    --config)
      [[ $# -ge 2 ]] || fail "Missing path after --config" "Pass --config /path/to/private.env."
      CONFIG_FILE="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --mode)
      [[ $# -ge 2 ]] || fail "Missing value after --mode" "Use --mode private or --mode network."
      LAUNCHD_MODE="$2"
      shift 2
      ;;
    --remove-photo-database)
      REMOVE_PHOTO_DB=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      fail "Unknown option: $1" "Run with --help to check supported options."
      ;;
  esac
done

[[ -n "$CONFIG_FILE" ]] || fail "A private --config file is required." "Copy control/deploy/config.example.env outside the repo, set mode 0600, and pass --config <file>."

if [[ "$STEP" == "launchd" ]]; then
  [[ "$LAUNCHD_MODE" == "private" || "$LAUNCHD_MODE" == "network" ]] || \
    fail "The launchd step requires --mode private or --mode network." "Rerun with --mode private (for cutover import) or --mode network (after switch)."
fi

if [[ "$REMOVE_PHOTO_DB" -eq 1 && "$STEP" != "uninstall" ]]; then
  fail "--remove-photo-database is only valid with the uninstall step." "Remove --remove-photo-database and rerun."
fi

# ---------------------------------------------------------------------------
# Root and test-mode safety guards
# ---------------------------------------------------------------------------
HAFA_ROOT="${HAFA_ROOT:-/}"
TEST_MODE=0

if [[ "${HAFA_TEST_MODE:-0}" == "1" ]]; then
  if [[ -z "$HAFA_ROOT" || "$HAFA_ROOT" == "/" ]]; then
    fail "HAFA_TEST_MODE=1 requires a temporary HAFA_ROOT directory, never /." "Set HAFA_ROOT to a temporary test directory."
  fi
fi

if [[ "$HAFA_ROOT" != "/" ]]; then
  TEST_MODE=1
  [[ "$HAFA_ROOT" == /* ]] || fail "HAFA_ROOT must be an absolute path: $HAFA_ROOT" "Use an absolute temporary directory path."
  [[ -d "$HAFA_ROOT" && ! -L "$HAFA_ROOT" ]] || fail "HAFA_ROOT must be an existing non-symlink directory: $HAFA_ROOT" "Create a real temporary directory for HAFA_ROOT."
  REAL_HAFA_ROOT="$("$PYTHON3" -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$HAFA_ROOT")"
  NORM_HAFA_ROOT="$("$PYTHON3" -c 'import os,sys; print(os.path.normpath(sys.argv[1]))' "$HAFA_ROOT")"
  [[ "$REAL_HAFA_ROOT" == "$NORM_HAFA_ROOT" ]] || fail "HAFA_ROOT contains a symlink: $HAFA_ROOT" "Use a real temporary directory without symlink components."
  HAFA_ROOT="$NORM_HAFA_ROOT"
  case "$HAFA_ROOT" in
    /|/Users|/Users/agent|/Library|/usr|/usr/local|/System|/var|/etc|/bin|/sbin)
      fail "Refusing unsafe HAFA_ROOT: $HAFA_ROOT" "Use an isolated temporary directory for HAFA_ROOT."
      ;;
  esac
  if [[ "$HAFA_ROOT" == "$REPO_DIR" || "$HAFA_ROOT" == "$REPO_DIR/"* ]]; then
    fail "Refusing HAFA_ROOT inside the repository: $HAFA_ROOT" "Use a temporary directory outside the repository."
  fi
else
  # On the real system, refuse non-root execution completely so a misconfigured
  # test or non-root invocation can never touch live launchd, dscl or files.
  if [[ "$(id -u)" -ne 0 ]]; then
    fail "Live system operations require root (or set HAFA_ROOT to a temporary directory with fake commands for testing)." \
      "On the live host, run with sudo. In tests, set HAFA_ROOT and fake system commands."
  fi
fi

# System command resolution and fake-command enforcement in test mode
DSCL_CMD="${HAFA_DSCL_CMD:-dscl}"
DSEDITGROUP_CMD="${HAFA_DSEDITGROUP_CMD:-dseditgroup}"
LAUNCHCTL_CMD="${HAFA_LAUNCHCTL_CMD:-launchctl}"
LSOF_CMD="${HAFA_LSOF_CMD:-lsof}"
CHOWN_CMD="${HAFA_CHOWN_CMD:-chown}"
PGREP_CMD="${HAFA_PGREP_CMD:-pgrep}"
RUN_AS_CMD="${HAFA_RUN_AS_CMD:-}"
STOP_TIMEOUT="${HAFA_STOP_TIMEOUT:-15}"

if [[ "$TEST_MODE" -eq 1 ]]; then
  "$PYTHON3" - \
    "dscl:${DSCL_CMD}" \
    "dseditgroup:${DSEDITGROUP_CMD}" \
    "launchctl:${LAUNCHCTL_CMD}" \
    "lsof:${LSOF_CMD}" \
    "chown:${CHOWN_CMD}" \
    "pgrep:${PGREP_CMD}" \
    "run-as:${RUN_AS_CMD}" <<'PY' || exit 1
import os, shutil, sys
forbidden = ("/bin/", "/sbin/", "/usr/bin/", "/usr/sbin/", "/System/", "/opt/homebrew/")
for item in sys.argv[1:]:
    label, cmd = item.split(":", 1)
    if not cmd:
        print(f"ERROR: Test mode requires a fake {label} command.", file=sys.stderr)
        print(f"RECOVERY: Provide a fake {label} command outside system bin directories.", file=sys.stderr)
        sys.exit(1)
    resolved = cmd if os.path.isabs(cmd) else shutil.which(cmd)
    if not resolved or not os.access(resolved, os.X_OK):
        print(f"ERROR: Fake {label} command not found or not executable: {cmd}", file=sys.stderr)
        print(f"RECOVERY: Install an executable fake {label} stub in the test bin directory.", file=sys.stderr)
        sys.exit(1)
    real = os.path.realpath(resolved)
    if any(real.startswith(p) for p in forbidden):
        print(f"ERROR: Test mode refuses real system binary for {label}: {real}", file=sys.stderr)
        print(f"RECOVERY: Put fake {label} in a temporary directory and point PATH or HAFA_*_CMD to it.", file=sys.stderr)
        sys.exit(1)
PY
  [[ -n "${HAFA_FAKE_OWNERS_FILE:-}" ]] || fail "Test mode requires HAFA_FAKE_OWNERS_FILE." "Point HAFA_FAKE_OWNERS_FILE to a temp metadata file updated by fake chown."
fi

run_as() {
  local target_user="$1"
  shift
  if [[ "$TEST_MODE" -eq 1 ]]; then
    "$RUN_AS_CMD" "$target_user" "$@"
  else
    sudo -n -u "$target_user" -- "$@"
  fi
}

host_path() {
  local p="$1"
  if [[ "$TEST_MODE" -eq 1 ]]; then
    printf '%s%s' "$HAFA_ROOT" "$p"
  else
    printf '%s' "$p"
  fi
}

# ---------------------------------------------------------------------------
# Strict private config parser (no arbitrary shell execution)
# ---------------------------------------------------------------------------
load_config() {
  local file="$1"
  [[ -e "$file" ]] || fail "Config file not found: $file" "Create the private config file outside the repo with mode 0600."
  [[ -f "$file" && ! -L "$file" ]] || fail "Config file must be a regular non-symlink file: $file" "Replace it with a regular 0600 file."

  local cfg_err
  cfg_err="$("$PYTHON3" - "$file" "$REPO_DIR" 2>&1 <<'PY'
import os, sys
cfg, repo = sys.argv[1], sys.argv[2]
real_cfg = os.path.realpath(cfg)
real_repo = os.path.realpath(repo)
if real_cfg == real_repo or real_cfg.startswith(real_repo + "/"):
    print(f"Config file must live outside the repository: {cfg}")
    sys.exit(1)
mode = f"{os.lstat(cfg).st_mode & 0o7777:04o}"
if mode != "0600":
    print(f"Config file must have mode 0600 (found {mode}): {cfg}")
    sys.exit(1)
PY
  )" || fail "$cfg_err" "Place the private config outside the repository with mode 0600."

  local line lineno=0 key val
  while IFS= read -r line || [[ -n "$line" ]]; do
    lineno=$((lineno + 1))
    line="${line%$'\r'}"
    [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
    if [[ ! "$line" =~ ^([A-Z][A-Z0-9_]*)=(.*)$ ]]; then
      fail "Invalid config syntax on line $lineno of $file" "Use KEY=VALUE lines only."
    fi
    key="${BASH_REMATCH[1]}"
    val="${BASH_REMATCH[2]}"
    if [[ "$val" =~ ^\"(.*)\"$ ]]; then
      val="${BASH_REMATCH[1]}"
    elif [[ "$val" =~ ^\'(.*)\'$ ]]; then
      val="${BASH_REMATCH[1]}"
    fi
    case "$key" in
      CONTROL_HOST|CONTROL_PORT|CONTROL_INTERFACE|TV_SERVICE_USER|CONTROL_USER|SHARED_GROUP|\
      CONTROL_UID|SHARED_GID|NODE_BIN|CONTROL_CODE_DIR|CONTROL_STATE_DIR|CONTROL_STAGING_DIR|\
      SHARED_ROOT_DIR|LAUNCH_DAEMONS_DIR|INSTALLER_STATE_DIR|TV_HOME_LIB_DIR|TV_HOME_STATE_DIR|\
      TV_HOME_CONFIG|TV_HOME_PLIST_LABEL|CONTROL_PLIST_LABEL|LEGACY_PHOTOS_DIR|LEGACY_HIDDEN_DIR|\
      LEGACY_EXPECT_HIDDEN_FILE|LEGACY_PHOTOS_ARCHIVE_DIR|ROLLBACK_BUNDLE_DIR|CONVERTER_BIN|\
      NEW_TV_HOME_BIN|NEW_TV_HOME_ASSETS_DIR)
        printf -v "CFG_${key}" '%s' "$val"
        ;;
      *)
        fail "Unknown config key '$key' on line $lineno of $file" "Remove unsupported keys from the config file."
        ;;
    esac
  done < "$file"
}

validate_abs_path() {
  local name="$1" val="$2"
  [[ -n "$val" && "$val" == /* && "$val" != */ && "$val" != *"//"* && "$val" != *"/../"* && "$val" != *"/.." && "$val" != *"/./"* && "$val" != *"/." ]] || \
    fail "Invalid absolute path for $name: $val" "Set $name to a clean absolute path without trailing slash or '..'."
  [[ "$val" != *"<"* && "$val" != *">"* && "$val" != *"&"* && "$val" != *'"'* ]] || \
    fail "Unsafe characters in path $name: $val" "Remove XML/shell metacharacters from $name."
}

validate_account_name() {
  local name="$1" val="$2"
  [[ "$val" =~ ^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$ ]] || \
    fail "Invalid account/group name for $name: $val" "Use a valid POSIX account or group name."
}

validate_id_spec() {
  local name="$1" val="$2"
  if [[ "$val" == "auto" ]]; then
    return 0
  fi
  if [[ ! "$val" =~ ^[0-9]+$ ]] || (( val < 1 || val >= 500 )); then
    fail "Invalid numeric ID for $name: $val (must be 'auto' or 1..499)" "Set $name to 'auto' or a free service ID below 500."
  fi
}

load_config "$CONFIG_FILE"

CONTROL_HOST="${CFG_CONTROL_HOST:-}"
CONTROL_PORT="${CFG_CONTROL_PORT:-8755}"
CONTROL_INTERFACE="${CFG_CONTROL_INTERFACE:-en0}"
TV_SERVICE_USER="${CFG_TV_SERVICE_USER:-agent}"
CONTROL_USER="${CFG_CONTROL_USER:-_hafacontrol}"
SHARED_GROUP="${CFG_SHARED_GROUP:-_hafashare}"
CONTROL_UID_SPEC="${CFG_CONTROL_UID:-auto}"
SHARED_GID_SPEC="${CFG_SHARED_GID:-auto}"
NODE_BIN="${CFG_NODE_BIN:-/opt/homebrew/bin/node}"
CONTROL_CODE_DIR="${CFG_CONTROL_CODE_DIR:-/usr/local/lib/hafa-control}"
CONTROL_STATE_DIR="${CFG_CONTROL_STATE_DIR:-/Library/Application Support/HafaControl}"
CONTROL_STAGING_DIR="${CFG_CONTROL_STAGING_DIR:-/Library/Application Support/HafaControl-staging}"
SHARED_ROOT_DIR="${CFG_SHARED_ROOT_DIR:-/Library/Application Support/HafaTVShared}"
LAUNCH_DAEMONS_DIR="${CFG_LAUNCH_DAEMONS_DIR:-/Library/LaunchDaemons}"
INSTALLER_STATE_DIR="${CFG_INSTALLER_STATE_DIR:-/var/db/hafa-control-install}"
TV_HOME_LIB_DIR="${CFG_TV_HOME_LIB_DIR:-/Users/agent/.local/lib/hafa-tv-home}"
TV_HOME_STATE_DIR="${CFG_TV_HOME_STATE_DIR:-/Users/agent/.local/share/hafa-tv-home}"
TV_HOME_CONFIG="${CFG_TV_HOME_CONFIG:-$TV_HOME_LIB_DIR/config.json}"
TV_HOME_PLIST_LABEL="${CFG_TV_HOME_PLIST_LABEL:-com.shimizu.hafa-tv-home}"
CONTROL_PLIST_LABEL="${CFG_CONTROL_PLIST_LABEL:-com.shimizu.hafa-control}"
LEGACY_PHOTOS_DIR="${CFG_LEGACY_PHOTOS_DIR:-$TV_HOME_STATE_DIR/photos}"
LEGACY_HIDDEN_DIR="${CFG_LEGACY_HIDDEN_DIR:-$TV_HOME_STATE_DIR/removed-photos}"
LEGACY_EXPECT_HIDDEN_FILE="${CFG_LEGACY_EXPECT_HIDDEN_FILE:-}"
LEGACY_PHOTOS_ARCHIVE_DIR="${CFG_LEGACY_PHOTOS_ARCHIVE_DIR:-$TV_HOME_STATE_DIR/cutover-photos-archive}"
ROLLBACK_BUNDLE_DIR="${CFG_ROLLBACK_BUNDLE_DIR:-$TV_HOME_STATE_DIR/cutover-rollback-bundle}"
CONVERTER_BIN="${CFG_CONVERTER_BIN:-}"
NEW_TV_HOME_BIN="${CFG_NEW_TV_HOME_BIN:-}"
NEW_TV_HOME_ASSETS_DIR="${CFG_NEW_TV_HOME_ASSETS_DIR:-}"

[[ "$CONTROL_HOST" =~ ^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$ ]] || \
  fail "Invalid CONTROL_HOST: $CONTROL_HOST" "Set CONTROL_HOST to a valid lowercase DNS hostname."
[[ "$CONTROL_PORT" =~ ^[0-9]+$ ]] && (( CONTROL_PORT >= 1 && CONTROL_PORT <= 65535 )) || \
  fail "Invalid CONTROL_PORT: $CONTROL_PORT" "Set CONTROL_PORT to 1..65535 (typically 8755)."
[[ "$CONTROL_INTERFACE" =~ ^[a-zA-Z0-9._-]+$ ]] || \
  fail "Invalid CONTROL_INTERFACE: $CONTROL_INTERFACE" "Set CONTROL_INTERFACE to the LAN interface name (e.g. en0)."
[[ "$TV_HOME_PLIST_LABEL" =~ ^[a-zA-Z0-9.-]+$ ]] || fail "Invalid TV_HOME_PLIST_LABEL"
[[ "$CONTROL_PLIST_LABEL" =~ ^[a-zA-Z0-9.-]+$ ]] || fail "Invalid CONTROL_PLIST_LABEL"
[[ "$CONTROL_PLIST_LABEL" != "$TV_HOME_PLIST_LABEL" ]] || fail "CONTROL_PLIST_LABEL must differ from TV_HOME_PLIST_LABEL"

validate_account_name "TV_SERVICE_USER" "$TV_SERVICE_USER"
validate_account_name "CONTROL_USER" "$CONTROL_USER"
validate_account_name "SHARED_GROUP" "$SHARED_GROUP"
[[ "$CONTROL_USER" != "$TV_SERVICE_USER" && "$CONTROL_USER" != "root" ]] || \
  fail "CONTROL_USER must be a dedicated service account distinct from $TV_SERVICE_USER and root."
[[ "$SHARED_GROUP" != "wheel" && "$SHARED_GROUP" != "staff" && "$SHARED_GROUP" != "admin" ]] || \
  fail "SHARED_GROUP must be a dedicated group (e.g. _hafashare)."
validate_id_spec "CONTROL_UID" "$CONTROL_UID_SPEC"
validate_id_spec "SHARED_GID" "$SHARED_GID_SPEC"

for kv in \
  "NODE_BIN:$NODE_BIN" \
  "CONTROL_CODE_DIR:$CONTROL_CODE_DIR" \
  "CONTROL_STATE_DIR:$CONTROL_STATE_DIR" \
  "CONTROL_STAGING_DIR:$CONTROL_STAGING_DIR" \
  "SHARED_ROOT_DIR:$SHARED_ROOT_DIR" \
  "LAUNCH_DAEMONS_DIR:$LAUNCH_DAEMONS_DIR" \
  "INSTALLER_STATE_DIR:$INSTALLER_STATE_DIR" \
  "TV_HOME_LIB_DIR:$TV_HOME_LIB_DIR" \
  "TV_HOME_STATE_DIR:$TV_HOME_STATE_DIR" \
  "TV_HOME_CONFIG:$TV_HOME_CONFIG" \
  "LEGACY_PHOTOS_DIR:$LEGACY_PHOTOS_DIR" \
  "LEGACY_HIDDEN_DIR:$LEGACY_HIDDEN_DIR" \
  "LEGACY_PHOTOS_ARCHIVE_DIR:$LEGACY_PHOTOS_ARCHIVE_DIR" \
  "ROLLBACK_BUNDLE_DIR:$ROLLBACK_BUNDLE_DIR"; do
  validate_abs_path "${kv%%:*}" "${kv#*:}"
done

if [[ -n "$LEGACY_EXPECT_HIDDEN_FILE" ]]; then
  validate_abs_path "LEGACY_EXPECT_HIDDEN_FILE" "$LEGACY_EXPECT_HIDDEN_FILE"
fi
if [[ -n "$CONVERTER_BIN" ]]; then
  validate_abs_path "CONVERTER_BIN" "$CONVERTER_BIN"
fi
if [[ -n "$NEW_TV_HOME_BIN" ]]; then
  validate_abs_path "NEW_TV_HOME_BIN" "$NEW_TV_HOME_BIN"
fi
if [[ -n "$NEW_TV_HOME_ASSETS_DIR" ]]; then
  validate_abs_path "NEW_TV_HOME_ASSETS_DIR" "$NEW_TV_HOME_ASSETS_DIR"
fi

if [[ "$LEGACY_PHOTOS_ARCHIVE_DIR" == "$LEGACY_PHOTOS_DIR" || "$LEGACY_PHOTOS_ARCHIVE_DIR" == "$LEGACY_PHOTOS_DIR/"* ]]; then
  fail "LEGACY_PHOTOS_ARCHIVE_DIR must be outside LEGACY_PHOTOS_DIR." "Move LEGACY_PHOTOS_ARCHIVE_DIR outside photosDir."
fi
if [[ "$ROLLBACK_BUNDLE_DIR" == "$LEGACY_PHOTOS_DIR" || "$ROLLBACK_BUNDLE_DIR" == "$LEGACY_PHOTOS_DIR/"* ]]; then
  fail "ROLLBACK_BUNDLE_DIR must be outside LEGACY_PHOTOS_DIR." "Move ROLLBACK_BUNDLE_DIR outside photosDir."
fi

PUBLISHED_DIR="$SHARED_ROOT_DIR/published"
PUBLISHED_PHOTOS_DIR="$PUBLISHED_DIR/photos"
STATUS_DIR="$SHARED_ROOT_DIR/status"
CONTROL_TLS_DIR="$SHARED_ROOT_DIR/control-tls"

# ---------------------------------------------------------------------------
# Symlink, ownership, mode, and directory helpers
# ---------------------------------------------------------------------------
assert_no_symlinks() {
  local logical="$1"
  local expect_type="${2:-any}" # any|dir|file
  local IFS='/'
  local -a parts
  read -r -a parts <<< "${logical#/}"
  local cur=""
  [[ "$TEST_MODE" -eq 1 ]] && cur="$HAFA_ROOT"
  local last=$(( ${#parts[@]} - 1 )) i part
  for (( i = 0; i <= last; i++ )); do
    part="${parts[i]}"
    [[ -z "$part" ]] && continue
    cur="${cur}/${part}"
    if [[ -L "$cur" ]]; then
      fail "Unsafe path or symlink detected at $logical (symlink at $cur)" "Remove any symlink along $logical and verify every parent directory."
    fi
    if [[ ! -e "$cur" ]]; then
      return 0
    fi
    if (( i < last )); then
      [[ -d "$cur" ]] || fail "Unsafe path or symlink detected at $logical (non-directory parent $cur)" "Verify every parent directory along $logical."
    else
      if [[ "$expect_type" == "dir" && ! -d "$cur" ]]; then
        fail "Unsafe path or symlink detected at $logical (expected directory at $cur)" "Replace $cur with a directory."
      elif [[ "$expect_type" == "file" && ! -f "$cur" ]]; then
        fail "Unsafe path or symlink detected at $logical (expected regular file at $cur)" "Replace $cur with a regular file."
      fi
    fi
  done
}

get_owner_group_mode() {
  local target="$1"
  "$PYTHON3" - "$target" "$TEST_MODE" "${HAFA_FAKE_OWNERS_FILE:-}" <<'PY'
import grp, json, os, pwd, stat, sys

path, test_mode, owners_file = sys.argv[1:4]
st = os.lstat(path)
ftype = "link" if stat.S_ISLNK(st.st_mode) else ("dir" if stat.S_ISDIR(st.st_mode) else ("file" if stat.S_ISREG(st.st_mode) else "other"))
mode = f"{st.st_mode & 0o7777:04o}"
if test_mode == "1":
    owners = {}
    if owners_file and os.path.exists(owners_file):
        with open(owners_file, "r", encoding="utf-8") as fh:
            owners = json.load(fh)
    entry = owners.get(os.path.normpath(path))
    if entry:
        owner, group = entry["owner"], entry["group"]
    else:
        owner = pwd.getpwuid(st.st_uid).pw_name
        group = grp.getgrgid(st.st_gid).gr_name
else:
    owner = pwd.getpwuid(st.st_uid).pw_name
    group = grp.getgrgid(st.st_gid).gr_name
print(f"{ftype} {owner} {group} {mode} {st.st_nlink} {st.st_size}")
PY
}

ensure_dir() {
  local logical="$1" owner="$2" group="$3" mode="$4"
  assert_no_symlinks "$logical" "dir"
  local full
  full="$(host_path "$logical")"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    plan "Ensure directory $full owner=$owner:$group mode=$mode"
    return 0
  fi
  # Walk and create missing components safely without following symlinks.
  local IFS='/'
  local -a parts
  read -r -a parts <<< "${logical#/}"
  local cur="" part
  [[ "$TEST_MODE" -eq 1 ]] && cur="$HAFA_ROOT"
  for part in "${parts[@]}"; do
    [[ -z "$part" ]] && continue
    cur="${cur}/${part}"
    if [[ -L "$cur" ]]; then
      fail "Refusing symlink while creating directory $logical: $cur" "Remove symlink and rerun."
    fi
    if [[ ! -e "$cur" ]]; then
      mkdir -m 0755 "$cur" || fail "Failed creating directory $cur" "Check parent permissions and rerun."
    elif [[ ! -d "$cur" ]]; then
      fail "Expected directory at $cur while creating $logical" "Remove non-directory entry and rerun."
    fi
  done
  "$CHOWN_CMD" "${owner}:${group}" "$full"
  chmod "$mode" "$full"
}

run_check_entries_py() {
  "$PYTHON3" - "$HAFA_ROOT" "$TEST_MODE" "${HAFA_FAKE_OWNERS_FILE:-}" "$@" <<'PY'
import grp, json, os, pwd, stat, sys

root, test_mode, owners_file = sys.argv[1:4]
specs = sys.argv[4:]
owners = {}
if test_mode == "1" and owners_file and os.path.exists(owners_file):
    owners = json.load(open(owners_file, "r", encoding="utf-8"))

for spec in specs:
    logical, expect_type, expect_owner, expect_group, expect_mode = spec.split("|", 4)
    parts = [p for p in logical.split("/") if p]
    cur = "" if root == "/" else root
    for i, part in enumerate(parts):
        cur = (cur + "/" + part) if cur else ("/" + part)
        try:
            st = os.lstat(cur)
        except FileNotFoundError:
            print(f"Missing expected {expect_type}: {cur}", file=sys.stderr)
            sys.exit(1)
        if stat.S_ISLNK(st.st_mode):
            print(f"Unsafe path or symlink detected at {logical} (symlink at {cur})", file=sys.stderr)
            sys.exit(1)
        if i < len(parts) - 1 and not stat.S_ISDIR(st.st_mode):
            print(f"Non-directory parent at {cur}", file=sys.stderr)
            sys.exit(1)
    full = cur
    st = os.lstat(full)
    ftype = "dir" if stat.S_ISDIR(st.st_mode) else ("file" if stat.S_ISREG(st.st_mode) else "other")
    if ftype != expect_type:
        print(f"Expected {expect_type} at {full} (found {ftype})", file=sys.stderr)
        sys.exit(1)
    mode = f"{st.st_mode & 0o7777:04o}"
    if mode != expect_mode:
        print(f"Wrong mode on {full}: expected {expect_mode}, found {mode}", file=sys.stderr)
        sys.exit(1)
    if test_mode == "1":
        entry = owners.get(os.path.normpath(full))
        if entry:
            owner, group = entry["owner"], entry["group"]
        else:
            owner = pwd.getpwuid(st.st_uid).pw_name
            group = grp.getgrgid(st.st_gid).gr_name
    else:
        owner = pwd.getpwuid(st.st_uid).pw_name
        group = grp.getgrgid(st.st_gid).gr_name
    if owner != expect_owner:
        print(f"Wrong owner on {full}: expected {expect_owner}, found {owner}", file=sys.stderr)
        sys.exit(1)
    if expect_group and group != expect_group:
        print(f"Wrong group on {full}: expected {expect_group}, found {group}", file=sys.stderr)
        sys.exit(1)
    if expect_type == "file" and st.st_nlink != 1:
        print(f"Unexpected hard link count ({st.st_nlink}) on {full}", file=sys.stderr)
        sys.exit(1)
PY
}

check_entry() {
  local logical="$1" expect_type="$2" expect_owner="$3" expect_group="$4" expect_mode="$5"
  assert_no_symlinks "$logical" "$expect_type"
  local full
  full="$(host_path "$logical")"
  [[ -e "$full" ]] || fail "Missing expected $expect_type: $full" "Run the earlier setup step (folders/code) before verify."
  local ftype owner group mode nlink size
  read -r ftype owner group mode nlink size < <(get_owner_group_mode "$full")
  [[ "$ftype" == "$expect_type" ]] || fail "Expected $expect_type at $full (found $ftype)" "Remove the unexpected entry and rerun folders/code."
  [[ "$owner" == "$expect_owner" ]] || fail "Wrong owner on $full: expected $expect_owner, found $owner" "Rerun folders/code to restore ownership."
  if [[ -n "$expect_group" ]]; then
    [[ "$group" == "$expect_group" ]] || fail "Wrong group on $full: expected $expect_group, found $group" "Rerun folders/code to restore group."
  fi
  [[ "$mode" == "$expect_mode" ]] || fail "Wrong mode on $full: expected $expect_mode, found $mode" "Rerun folders/code to restore mode."
  if [[ "$expect_type" == "file" ]]; then
    [[ "$nlink" == "1" ]] || fail "Unexpected hard link count ($nlink) on $full" "Replace with a single-link regular file."
  fi
}

# ---------------------------------------------------------------------------
# dscl / dseditgroup helpers
# ---------------------------------------------------------------------------
dscl_read_attr() {
  local path="$1" key="$2" out first rest prefix
  out="$("$DSCL_CMD" . -read "$path" "$key" 2>/dev/null)" || return 1
  prefix="${key}:"
  first="${out%%$'\n'*}"
  first="${first%$'\r'}"
  [[ "$first" == "$prefix"* ]] || return 1
  rest="${first#"$prefix"}"
  rest="${rest#"${rest%%[![:space:]]*}"}"
  rest="${rest%"${rest##*[![:space:]]}"}"
  if [[ -n "$rest" ]]; then
    printf '%s\n' "$rest"
  elif [[ "$out" == *$'\n'* ]]; then
    rest="${out#*$'\n'}"
    rest="${rest//$'\r'/}"
    rest="${rest//$'\n'/ }"
    rest="${rest#"${rest%%[![:space:]]*}"}"
    rest="${rest%"${rest##*[![:space:]]}"}"
    printf '%s\n' "$rest"
  else
    printf '\n'
  fi
}

dscl_exists() {
  "$DSCL_CMD" . -read "$1" >/dev/null 2>&1
}

find_free_id() {
  local kind="$1" # Users|Groups
  local attr="$2" # UniqueID|PrimaryGroupID
  local list
  list="$("$DSCL_CMD" . -list "/$kind" "$attr" 2>/dev/null || true)"
  "$PYTHON3" - "$list" <<'PY'
import sys
used = set()
for line in sys.argv[1].splitlines():
    parts = line.split()
    if len(parts) >= 2:
        try:
            used.add(int(parts[-1]))
        except ValueError:
            pass
for candidate in range(350, 500):
    if candidate not in used:
        print(candidate)
        sys.exit(0)
sys.exit(1)
PY
}

id_owner_in_dscl() {
  local kind="$1" attr="$2" wanted="$3"
  local list
  list="$("$DSCL_CMD" . -list "/$kind" "$attr" 2>/dev/null || true)"
  "$PYTHON3" - "$list" "$wanted" <<'PY'
import sys
wanted = sys.argv[2]
for line in sys.argv[1].splitlines():
    parts = line.split()
    if len(parts) >= 2 and parts[-1] == wanted:
        print(parts[0])
        sys.exit(0)
PY
}

get_tv_user_uid() {
  local uid
  uid="$(dscl_read_attr "/Users/$TV_SERVICE_USER" UniqueID 2>/dev/null || true)"
  [[ "$uid" =~ ^[0-9]+$ ]] || fail "TV service user '$TV_SERVICE_USER' not found in directory service." "Verify TV_SERVICE_USER in config."
  printf '%s' "$uid"
}

get_shared_gid() {
  local gid
  gid="$(dscl_read_attr "/Groups/$SHARED_GROUP" PrimaryGroupID 2>/dev/null || true)"
  [[ "$gid" =~ ^[0-9]+$ ]] || fail "Shared group '$SHARED_GROUP' does not exist." "Run the 'account' step first."
  printf '%s' "$gid"
}

get_control_uid() {
  local uid
  uid="$(dscl_read_attr "/Users/$CONTROL_USER" UniqueID 2>/dev/null || true)"
  [[ "$uid" =~ ^[0-9]+$ ]] || fail "Control user '$CONTROL_USER' does not exist." "Run the 'account' step first."
  printf '%s' "$uid"
}

verify_group_membership_exact() {
  local raw members
  raw="$(dscl_read_attr "/Groups/$SHARED_GROUP" GroupMembership 2>/dev/null || true)"
  members="$("$PYTHON3" - "$raw" "$TV_SERVICE_USER" "$CONTROL_USER" <<'PY'
import sys
actual = sorted(set(sys.argv[1].split()))
expected = sorted([sys.argv[2], sys.argv[3]])
if actual != expected:
    print(f"expected={','.join(expected)} actual={','.join(actual)}")
    sys.exit(1)
print("ok")
PY
  )" || fail "Group '$SHARED_GROUP' membership mismatch ($members)." "Ensure '$SHARED_GROUP' contains exactly '$TV_SERVICE_USER' and '$CONTROL_USER', then rerun."

  "$DSEDITGROUP_CMD" -o checkmember -m "$TV_SERVICE_USER" "$SHARED_GROUP" >/dev/null 2>&1 || \
    fail "dseditgroup reports '$TV_SERVICE_USER' is not a member of '$SHARED_GROUP'." "Rerun the 'account' step."
  "$DSEDITGROUP_CMD" -o checkmember -m "$CONTROL_USER" "$SHARED_GROUP" >/dev/null 2>&1 || \
    fail "dseditgroup reports '$CONTROL_USER' is not a member of '$SHARED_GROUP'." "Rerun the 'account' step."
}

dscl_extract_attr() {
  local blob="$1" key="$2" line found=0 val=""
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    if [[ "$found" -eq 1 ]]; then
      if [[ "$line" =~ ^[[:space:]]+(.+)$ ]]; then
        local part="${BASH_REMATCH[1]}"
        part="${part%"${part##*[![:space:]]}"}"
        val="${val:+$val }$part"
      else
        break
      fi
    elif [[ "$line" == "${key}:"* ]]; then
      found=1
      val="${line#"${key}:"}"
      val="${val#"${val%%[![:space:]]*}"}"
      val="${val%"${val##*[![:space:]]}"}"
    fi
  done <<< "$blob"
  [[ "$found" -eq 1 ]] || return 1
  printf '%s\n' "$val"
}

verify_account_and_group() {
  get_tv_user_uid >/dev/null
  local group_blob user_blob gid uid shell home pass hidden pgid
  group_blob="$("$DSCL_CMD" . -read "/Groups/$SHARED_GROUP" 2>/dev/null)" || \
    fail "Shared group '$SHARED_GROUP' does not exist." "Run the 'account' step first."
  gid="$(dscl_extract_attr "$group_blob" PrimaryGroupID 2>/dev/null || true)"
  [[ "$gid" =~ ^[0-9]+$ ]] || fail "Shared group '$SHARED_GROUP' has invalid PrimaryGroupID." "Run the 'account' step first."
  if [[ "$SHARED_GID_SPEC" != "auto" && "$gid" != "$SHARED_GID_SPEC" ]]; then
    fail "Shared group '$SHARED_GROUP' has GID $gid, expected $SHARED_GID_SPEC." "Fix SHARED_GID in config or inspect directory service."
  fi
  (( gid >= 1 && gid < 500 )) || fail "Shared group '$SHARED_GROUP' GID $gid is not a system ID (< 500)."

  user_blob="$("$DSCL_CMD" . -read "/Users/$CONTROL_USER" 2>/dev/null)" || \
    fail "Control user '$CONTROL_USER' does not exist." "Run the 'account' step first."
  uid="$(dscl_extract_attr "$user_blob" UniqueID 2>/dev/null || true)"
  [[ "$uid" =~ ^[0-9]+$ ]] || fail "Control user '$CONTROL_USER' has invalid UniqueID." "Run the 'account' step first."
  if [[ "$CONTROL_UID_SPEC" != "auto" && "$uid" != "$CONTROL_UID_SPEC" ]]; then
    fail "Control user '$CONTROL_USER' has UID $uid, expected $CONTROL_UID_SPEC." "Fix CONTROL_UID in config or inspect directory service."
  fi
  (( uid >= 1 && uid < 500 )) || fail "Control user '$CONTROL_USER' UID $uid is not a hidden service ID (< 500)."

  shell="$(dscl_extract_attr "$user_blob" UserShell 2>/dev/null || true)"
  home="$(dscl_extract_attr "$user_blob" NFSHomeDirectory 2>/dev/null || true)"
  pass="$(dscl_extract_attr "$user_blob" Password 2>/dev/null || true)"
  hidden="$(dscl_extract_attr "$user_blob" IsHidden 2>/dev/null || true)"
  pgid="$(dscl_extract_attr "$user_blob" PrimaryGroupID 2>/dev/null || true)"

  [[ "$shell" == "/usr/bin/false" ]] || fail "Control user '$CONTROL_USER' has unexpected UserShell: '${shell:-<unset>}' (expected /usr/bin/false)." "Inspect existing account before retrying."
  [[ "$home" == "/var/empty" ]] || fail "Control user '$CONTROL_USER' has unexpected NFSHomeDirectory: '${home:-<unset>}' (expected /var/empty)." "Inspect existing account before retrying."
  [[ "$pass" == "*" ]] || fail "Control user '$CONTROL_USER' has unexpected Password attribute (expected '*')." "Inspect existing account before retrying."
  [[ "$hidden" == "1" ]] || fail "Control user '$CONTROL_USER' IsHidden is '${hidden:-<unset>}' (expected 1)." "Inspect existing account before retrying."
  [[ "$pgid" == "$gid" ]] || fail "Control user '$CONTROL_USER' PrimaryGroupID is '${pgid:-<unset>}' (expected $gid)." "Inspect existing account before retrying."

  verify_group_membership_exact
}

# ---------------------------------------------------------------------------
# Installer state receipt helpers
# ---------------------------------------------------------------------------
state_file() {
  printf '%s/%s' "$(host_path "$INSTALLER_STATE_DIR")" "$1"
}

ensure_installer_state_dir() {
  ensure_dir "$INSTALLER_STATE_DIR" "root" "wheel" "0700"
}

write_atomic_file() {
  local dest="$1" owner="$2" group="$3" mode="$4" content="$5"
  local dir
  dir="$(dirname "$dest")"
  "$PYTHON3" - "$dest" "$content" <<'PY'
import os, secrets, sys
dest, content = sys.argv[1], sys.argv[2]
d = os.path.dirname(dest)
tmp = os.path.join(d, "." + os.path.basename(dest) + "." + secrets.token_hex(6) + ".tmp")
fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
try:
    os.write(fd, content.encode("utf-8"))
    os.fsync(fd)
finally:
    os.close(fd)
os.replace(tmp, dest)
PY
  "$CHOWN_CMD" "${owner}:${group}" "$dest"
  chmod "$mode" "$dest"
}

# ---------------------------------------------------------------------------
# Step: account
# ---------------------------------------------------------------------------
step_account() {
  say "== Step: account =="
  get_tv_user_uid >/dev/null

  local in_progress_marker
  in_progress_marker="$(state_file "account.in-progress")"
  local resuming=0
  if [[ -f "$in_progress_marker" ]]; then
    resuming=1
  fi

  # 1. Shared group
  local gid=""
  local group_exists=0
  if dscl_exists "/Groups/$SHARED_GROUP"; then
    group_exists=1
    gid="$(dscl_read_attr "/Groups/$SHARED_GROUP" PrimaryGroupID 2>/dev/null || true)"
    if [[ -z "$gid" ]]; then
      if [[ "$resuming" -eq 0 ]]; then
        fail "Group '$SHARED_GROUP' already exists with missing PrimaryGroupID." "Inspect /Groups/$SHARED_GROUP before continuing."
      fi
    else
      if [[ "$SHARED_GID_SPEC" != "auto" && "$gid" != "$SHARED_GID_SPEC" ]]; then
        fail "Group '$SHARED_GROUP' already exists with PrimaryGroupID $gid (config asks for $SHARED_GID_SPEC)." "Update SHARED_GID or inspect existing group."
      fi
      if [[ ! "$gid" =~ ^[0-9]+$ ]] || (( gid < 1 || gid >= 500 )); then
        fail "Group '$SHARED_GROUP' already exists with non-service PrimaryGroupID '$gid'." "Use a dedicated group with GID < 500."
      fi
    fi
    # Check for unexpected members in existing group
    local cur_members unexpected
    cur_members="$(dscl_read_attr "/Groups/$SHARED_GROUP" GroupMembership 2>/dev/null || true)"
    unexpected="$("$PYTHON3" - "$cur_members" "$TV_SERVICE_USER" "$CONTROL_USER" <<'PY'
import sys
allowed = {sys.argv[2], sys.argv[3]}
bad = [m for m in sys.argv[1].split() if m not in allowed]
print(" ".join(bad))
PY
    )"
    if [[ -n "$unexpected" ]]; then
      fail "Group '$SHARED_GROUP' already exists with unexpected member(s): $unexpected" "Remove unexpected members or choose a different SHARED_GROUP."
    fi
  fi

  if [[ -z "$gid" ]]; then
    if [[ "$SHARED_GID_SPEC" == "auto" ]]; then
      gid="$(find_free_id Groups PrimaryGroupID)" || fail "No free group ID available in 350..499." "Specify an explicit free SHARED_GID < 500."
    else
      local holder
      holder="$(id_owner_in_dscl Groups PrimaryGroupID "$SHARED_GID_SPEC")"
      if [[ -n "$holder" && "$holder" != "$SHARED_GROUP" ]]; then
        fail "Requested SHARED_GID $SHARED_GID_SPEC is already taken by group '$holder'." "Set SHARED_GID=auto or choose an unused GID < 500."
      fi
      gid="$SHARED_GID_SPEC"
    fi
  fi

  # 2. Control user
  local uid=""
  local user_exists=0
  if dscl_exists "/Users/$CONTROL_USER"; then
    user_exists=1
    local ex_uid ex_shell ex_home ex_pass ex_hidden ex_pgid
    ex_uid="$(dscl_read_attr "/Users/$CONTROL_USER" UniqueID 2>/dev/null || true)"
    ex_shell="$(dscl_read_attr "/Users/$CONTROL_USER" UserShell 2>/dev/null || true)"
    ex_home="$(dscl_read_attr "/Users/$CONTROL_USER" NFSHomeDirectory 2>/dev/null || true)"
    ex_pass="$(dscl_read_attr "/Users/$CONTROL_USER" Password 2>/dev/null || true)"
    ex_hidden="$(dscl_read_attr "/Users/$CONTROL_USER" IsHidden 2>/dev/null || true)"
    ex_pgid="$(dscl_read_attr "/Users/$CONTROL_USER" PrimaryGroupID 2>/dev/null || true)"

    check_user_attr() {
      local attr_name="$1" cur="$2" want="$3"
      if [[ -n "$cur" && "$cur" != "$want" ]]; then
        fail "Account '$CONTROL_USER' already exists with different $attr_name: '$cur' (expected '$want')." "Refusing to overwrite an existing account with different settings."
      fi
      if [[ -z "$cur" && "$resuming" -eq 0 ]]; then
        fail "Account '$CONTROL_USER' already exists with unset $attr_name (expected '$want')." "Inspect the existing account before continuing."
      fi
    }

    if [[ -n "$ex_uid" ]]; then
      if [[ "$CONTROL_UID_SPEC" != "auto" && "$ex_uid" != "$CONTROL_UID_SPEC" ]]; then
        fail "Account '$CONTROL_USER' already exists with UniqueID $ex_uid (config asks for $CONTROL_UID_SPEC)." "Update CONTROL_UID or inspect existing account."
      fi
      if [[ ! "$ex_uid" =~ ^[0-9]+$ ]] || (( ex_uid < 1 || ex_uid >= 500 )); then
        fail "Account '$CONTROL_USER' already exists with non-service UniqueID '$ex_uid'." "Use a dedicated hidden service account with UID < 500."
      fi
      uid="$ex_uid"
    elif [[ "$resuming" -eq 0 ]]; then
      fail "Account '$CONTROL_USER' already exists with unset UniqueID." "Inspect the existing account before continuing."
    fi

    check_user_attr "UserShell" "$ex_shell" "/usr/bin/false"
    check_user_attr "NFSHomeDirectory" "$ex_home" "/var/empty"
    check_user_attr "Password" "$ex_pass" "*"
    check_user_attr "IsHidden" "$ex_hidden" "1"
    check_user_attr "PrimaryGroupID" "$ex_pgid" "$gid"
  fi

  if [[ -z "$uid" ]]; then
    if [[ "$CONTROL_UID_SPEC" == "auto" ]]; then
      uid="$(find_free_id Users UniqueID)" || fail "No free user ID available in 350..499." "Specify an explicit free CONTROL_UID < 500."
    else
      local holder
      holder="$(id_owner_in_dscl Users UniqueID "$CONTROL_UID_SPEC")"
      if [[ -n "$holder" && "$holder" != "$CONTROL_USER" ]]; then
        fail "Requested CONTROL_UID $CONTROL_UID_SPEC is already taken by user '$holder'." "Set CONTROL_UID=auto or choose an unused UID < 500."
      fi
      uid="$CONTROL_UID_SPEC"
    fi
  fi

  if [[ "$DRY_RUN" -eq 1 ]]; then
    if [[ "$group_exists" -eq 0 ]]; then
      plan "Create group $SHARED_GROUP (PrimaryGroupID=$gid)"
    else
      plan "Keep existing group $SHARED_GROUP (PrimaryGroupID=$gid)"
    fi
    if [[ "$user_exists" -eq 0 ]]; then
      plan "Create hidden user $CONTROL_USER (UniqueID=$uid, PrimaryGroupID=$gid, UserShell=/usr/bin/false, NFSHomeDirectory=/var/empty, Password=*, IsHidden=1)"
    else
      plan "Verify/complete existing hidden user $CONTROL_USER (UniqueID=$uid, PrimaryGroupID=$gid)"
    fi
    plan "Ensure exact group membership of $SHARED_GROUP: $TV_SERVICE_USER, $CONTROL_USER"
    return 0
  fi

  ensure_installer_state_dir
  write_atomic_file "$in_progress_marker" "root" "wheel" "0600" "account-in-progress"

  # Create/complete shared group
  if [[ "$group_exists" -eq 0 ]]; then
    "$DSCL_CMD" . -create "/Groups/$SHARED_GROUP" || fail "Failed to create group $SHARED_GROUP" "Rerun 'account' after checking directory service."
  fi
  "$DSCL_CMD" . -create "/Groups/$SHARED_GROUP" PrimaryGroupID "$gid" || fail "Failed to set PrimaryGroupID on $SHARED_GROUP" "Rerun 'account' to complete group setup."
  "$DSCL_CMD" . -create "/Groups/$SHARED_GROUP" RealName "Hafa TV Shared Group" || fail "Failed to set RealName on $SHARED_GROUP" "Rerun 'account' to complete group setup."

  # Create/complete hidden control user
  if [[ "$user_exists" -eq 0 ]]; then
    "$DSCL_CMD" . -create "/Users/$CONTROL_USER" || fail "Failed to create user $CONTROL_USER" "Rerun 'account' to complete account setup."
  fi
  "$DSCL_CMD" . -create "/Users/$CONTROL_USER" UniqueID "$uid" || fail "Failed to set UniqueID on $CONTROL_USER" "Rerun 'account' to complete account setup."
  "$DSCL_CMD" . -create "/Users/$CONTROL_USER" PrimaryGroupID "$gid" || fail "Failed to set PrimaryGroupID on $CONTROL_USER" "Rerun 'account' to complete account setup."
  "$DSCL_CMD" . -create "/Users/$CONTROL_USER" UserShell "/usr/bin/false" || fail "Failed to set UserShell on $CONTROL_USER" "Rerun 'account' to complete account setup."
  "$DSCL_CMD" . -create "/Users/$CONTROL_USER" NFSHomeDirectory "/var/empty" || fail "Failed to set NFSHomeDirectory on $CONTROL_USER" "Rerun 'account' to complete account setup."
  "$DSCL_CMD" . -create "/Users/$CONTROL_USER" Password "*" || fail "Failed to lock Password on $CONTROL_USER" "Rerun 'account' to complete account setup."
  "$DSCL_CMD" . -create "/Users/$CONTROL_USER" IsHidden 1 || fail "Failed to set IsHidden on $CONTROL_USER" "Rerun 'account' to complete account setup."
  "$DSCL_CMD" . -create "/Users/$CONTROL_USER" RealName "Hafa TV Control Service" || fail "Failed to set RealName on $CONTROL_USER" "Rerun 'account' to complete account setup."

  # Exact membership: TV_SERVICE_USER and CONTROL_USER
  if ! "$DSEDITGROUP_CMD" -o checkmember -m "$TV_SERVICE_USER" "$SHARED_GROUP" >/dev/null 2>&1; then
    "$DSEDITGROUP_CMD" -o edit -a "$TV_SERVICE_USER" -t user "$SHARED_GROUP" || fail "Failed adding $TV_SERVICE_USER to $SHARED_GROUP" "Rerun 'account'."
  fi
  if ! "$DSEDITGROUP_CMD" -o checkmember -m "$CONTROL_USER" "$SHARED_GROUP" >/dev/null 2>&1; then
    "$DSEDITGROUP_CMD" -o edit -a "$CONTROL_USER" -t user "$SHARED_GROUP" || fail "Failed adding $CONTROL_USER to $SHARED_GROUP" "Rerun 'account'."
  fi

  verify_account_and_group
  rm -f "$in_progress_marker"
  say "OK: account $CONTROL_USER (uid=$uid) and group $SHARED_GROUP (gid=$gid) verified with exact membership [$TV_SERVICE_USER, $CONTROL_USER]."
}

# ---------------------------------------------------------------------------
# Step: folders
# ---------------------------------------------------------------------------
step_folders() {
  say "== Step: folders =="
  verify_account_and_group

  # Refuse symlinks on every target and ancestor before making any change.
  for d in \
    "$CONTROL_STATE_DIR" \
    "$CONTROL_STATE_DIR/photos" \
    "$CONTROL_STATE_DIR/work" \
    "$SHARED_ROOT_DIR" \
    "$PUBLISHED_DIR" \
    "$PUBLISHED_PHOTOS_DIR" \
    "$STATUS_DIR" \
    "$CONTROL_TLS_DIR" \
    "$CONTROL_CODE_DIR" \
    "$CONTROL_CODE_DIR/control" \
    "$CONTROL_CODE_DIR/control/public" \
    "$INSTALLER_STATE_DIR"; do
    assert_no_symlinks "$d" "dir"
  done

  ensure_dir "$INSTALLER_STATE_DIR" "root" "wheel" "0700"
  ensure_dir "$CONTROL_STATE_DIR" "$CONTROL_USER" "$SHARED_GROUP" "0700"
  ensure_dir "$CONTROL_STATE_DIR/photos" "$CONTROL_USER" "$SHARED_GROUP" "0700"
  ensure_dir "$CONTROL_STATE_DIR/work" "$CONTROL_USER" "$SHARED_GROUP" "0700"
  ensure_dir "$SHARED_ROOT_DIR" "root" "wheel" "0755"
  ensure_dir "$PUBLISHED_DIR" "$CONTROL_USER" "$SHARED_GROUP" "0750"
  ensure_dir "$PUBLISHED_PHOTOS_DIR" "$CONTROL_USER" "$SHARED_GROUP" "0750"
  ensure_dir "$STATUS_DIR" "$TV_SERVICE_USER" "$SHARED_GROUP" "0750"
  ensure_dir "$CONTROL_TLS_DIR" "$TV_SERVICE_USER" "$SHARED_GROUP" "0750"
  ensure_dir "$CONTROL_CODE_DIR" "root" "wheel" "0755"
  ensure_dir "$CONTROL_CODE_DIR/control" "root" "wheel" "0755"
  ensure_dir "$CONTROL_CODE_DIR/control/public" "root" "wheel" "0755"

  if [[ "$DRY_RUN" -eq 0 ]]; then
    say "OK: all private and shared folders created with exact owners and modes."
  fi
}

# ---------------------------------------------------------------------------
# Step: code
# ---------------------------------------------------------------------------
render_plist() {
  local tmpl="$1" dest="$2" tv_uid="$3" shared_gid="$4"
  local p_code p_state p_shared
  p_code="$(host_path "$CONTROL_CODE_DIR")"
  p_state="$(host_path "$CONTROL_STATE_DIR")"
  p_shared="$(host_path "$SHARED_ROOT_DIR")"

  local rendered
  rendered="$("$PYTHON3" - "$tmpl" \
    "$CONTROL_PLIST_LABEL" "$CONTROL_USER" "$NODE_BIN" "$p_code" "$p_state" \
    "$CONTROL_HOST" "$CONTROL_PORT" "$CONTROL_INTERFACE" "$p_shared" \
    "$tv_uid" "$shared_gid" <<'PY'
import plistlib, sys
(tmpl, label, user, node_bin, code_dir, state_dir, host, port, iface, shared_dir, tv_uid, shared_gid) = sys.argv[1:13]
with open(tmpl, "r", encoding="utf-8") as fh:
    text = fh.read()
replacements = {
    "__CONTROL_PLIST_LABEL__": label,
    "__CONTROL_USER__": user,
    "__NODE_BIN__": node_bin,
    "__CONTROL_CODE_DIR__": code_dir,
    "__CONTROL_STATE_DIR__": state_dir,
    "__CONTROL_HOST__": host,
    "__CONTROL_PORT__": port,
    "__CONTROL_INTERFACE__": iface,
    "__SHARED_ROOT_DIR__": shared_dir,
    "__TV_SERVICE_UID__": tv_uid,
    "__SHARED_GID__": shared_gid,
}
for k, v in replacements.items():
    if any(c in v for c in ("<", ">", "&", '"', "'")):
        raise SystemExit(f"unsafe xml char in {k}")
    text = text.replace(k, v)
if "__" in text:
    raise SystemExit("unresolved placeholder in plist template")
plistlib.loads(text.encode("utf-8"))
sys.stdout.write(text)
PY
  )" || fail "Failed rendering plist from $tmpl" "Check configuration values for unsafe characters."

  write_atomic_file "$dest" "root" "wheel" "0644" "$rendered"
  if command -v plutil >/dev/null 2>&1; then
    plutil -lint "$dest" >/dev/null || fail "plutil rejected rendered plist: $dest" "Inspect plist template and config."
  fi
}

install_root_file() {
  local src="$1" logical_dest="$2" mode="$3"
  [[ -f "$src" && ! -L "$src" ]] || fail "Source file missing or symlink: $src" "Ensure the repository checkout is complete."
  assert_no_symlinks "$logical_dest" "file"
  local full_dest
  full_dest="$(host_path "$logical_dest")"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    plan "Install $src -> $full_dest owner=root:wheel mode=$mode"
    return 0
  fi
  local dir tmp
  dir="$(dirname "$full_dest")"
  tmp="$dir/.$(basename "$full_dest").tmp.$$"
  rm -f "$tmp"
  cp "$src" "$tmp"
  "$CHOWN_CMD" "root:wheel" "$tmp"
  chmod "$mode" "$tmp"
  mv "$tmp" "$full_dest"
  if [[ "$TEST_MODE" -eq 1 ]]; then
    "$CHOWN_CMD" "root:wheel" "$full_dest"
  fi
}

step_code() {
  say "== Step: code =="
  verify_account_and_group
  check_entry "$CONTROL_CODE_DIR" "dir" "root" "wheel" "0755"
  check_entry "$CONTROL_CODE_DIR/control" "dir" "root" "wheel" "0755"
  check_entry "$CONTROL_CODE_DIR/control/public" "dir" "root" "wheel" "0755"

  local tv_uid shared_gid
  tv_uid="$(get_tv_user_uid)"
  shared_gid="$(get_shared_gid)"

  local converter_src="$CONVERTER_BIN"
  if [[ -z "$converter_src" ]]; then
    converter_src="$REPO_DIR/MacPairing/.build/release/hafa-photo-convert"
  fi
  [[ -f "$converter_src" && ! -L "$converter_src" && -x "$converter_src" ]] || \
    fail "Converter binary missing or not executable: $converter_src" \
      "Build it as $TV_SERVICE_USER with: swift build --package-path MacPairing -c release --product hafa-photo-convert (or set CONVERTER_BIN in config)."

  # Required root shared modules imported by control/
  for f in home.cjs photos.mjs published-manifest.mjs; do
    install_root_file "$REPO_DIR/$f" "$CONTROL_CODE_DIR/$f" "0644"
  done

  # Required control server modules
  for f in cli.mjs devices.mjs http.mjs server.mjs socket.mjs convert.mjs; do
    install_root_file "$REPO_DIR/control/$f" "$CONTROL_CODE_DIR/control/$f" "0644"
  done

  # Optional p4.03 modules installed if present in the repo
  for f in photos.mjs photo-files.mjs; do
    if [[ -e "$REPO_DIR/control/$f" ]]; then
      install_root_file "$REPO_DIR/control/$f" "$CONTROL_CODE_DIR/control/$f" "0644"
    fi
  done

  # Static public assets (regular files only)
  local pub_found=0
  for src in "$REPO_DIR/control/public/"*; do
    [[ -e "$src" ]] || continue
    [[ -f "$src" && ! -L "$src" ]] || fail "Unexpected non-file or symlink in control/public: $src" "Clean control/public and rerun."
    install_root_file "$src" "$CONTROL_CODE_DIR/control/public/$(basename "$src")" "0644"
    pub_found=1
  done
  [[ "$pub_found" -eq 1 ]] || fail "No static files found in $REPO_DIR/control/public" "Check repository checkout."

  # Root-owned photo converter binary
  install_root_file "$converter_src" "$CONTROL_CODE_DIR/hafa-photo-convert" "0755"

  # Render both private-mode and network-mode plists under CONTROL_CODE_DIR
  if [[ "$DRY_RUN" -eq 1 ]]; then
    plan "Render private plist -> $(host_path "$CONTROL_CODE_DIR/$CONTROL_PLIST_LABEL.private.plist") (root:wheel 0644)"
    plan "Render network plist -> $(host_path "$CONTROL_CODE_DIR/$CONTROL_PLIST_LABEL.network.plist") (root:wheel 0644)"
    return 0
  fi

  render_plist "$SCRIPT_DIR/com.shimizu.hafa-control.private.plist.tmpl" \
    "$(host_path "$CONTROL_CODE_DIR/$CONTROL_PLIST_LABEL.private.plist")" "$tv_uid" "$shared_gid"
  render_plist "$SCRIPT_DIR/com.shimizu.hafa-control.network.plist.tmpl" \
    "$(host_path "$CONTROL_CODE_DIR/$CONTROL_PLIST_LABEL.network.plist")" "$tv_uid" "$shared_gid"

  say "OK: root-owned control code, converter binary, and private/network plists installed in $(host_path "$CONTROL_CODE_DIR")."
}

# ---------------------------------------------------------------------------
# Step: launchd (--mode private | network)
# ---------------------------------------------------------------------------
check_shared_pem_file() {
  local logical="$CONTROL_TLS_DIR/identity.pem"
  assert_no_symlinks "$logical" "file"
  local full
  full="$(host_path "$logical")"
  [[ -f "$full" ]] || fail "Missing control TLS certificate: $full" "Run the certificate keeper with HAFA_CONTROL_HOST configured before starting network mode."
  check_entry "$logical" "file" "$TV_SERVICE_USER" "$SHARED_GROUP" "0640"
  local size
  size="$("$PYTHON3" -c 'import os,sys; print(os.lstat(sys.argv[1]).st_size)' "$full")"
  (( size > 0 && size <= 65536 )) || fail "Invalid size ($size bytes) on $full" "Re-run the certificate keeper to install a valid combined PEM."
}

step_launchd() {
  say "== Step: launchd (mode=$LAUNCHD_MODE) =="
  # Group membership MUST be in place before the job starts.
  verify_account_and_group
  check_entry "$CONTROL_STATE_DIR" "dir" "$CONTROL_USER" "$SHARED_GROUP" "0700"
  check_entry "$CONTROL_CODE_DIR" "dir" "root" "wheel" "0755"
  check_entry "$CONTROL_CODE_DIR/control/cli.mjs" "file" "root" "wheel" "0644"
  check_entry "$CONTROL_CODE_DIR/hafa-photo-convert" "file" "root" "wheel" "0755"

  local src_plist
  src_plist="$(host_path "$CONTROL_CODE_DIR/$CONTROL_PLIST_LABEL.$LAUNCHD_MODE.plist")"
  [[ -f "$src_plist" && ! -L "$src_plist" ]] || fail "Rendered $LAUNCHD_MODE plist not found: $src_plist" "Run the 'code' step first."

  if [[ "$LAUNCHD_MODE" == "network" ]]; then
    # Refuse to open the network listener before cutover switch and TLS certificate are ready.
    local switch_receipt
    switch_receipt="$(state_file "switch-receipt.json")"
    if [[ ! -f "$switch_receipt" ]]; then
      fail "Refusing to start network mode before 'switch' has completed." "Complete stage, clean-staging and switch first, then rerun launchd --mode network."
    fi
    local switched
    switched="$("$PYTHON3" -c 'import json,sys; print("yes" if json.load(open(sys.argv[1])).get("switched") is True else "no")' "$switch_receipt" 2>/dev/null || echo no)"
    [[ "$switched" == "yes" ]] || fail "TV service is not currently switched to publishedDir (rolled back or incomplete)." "Complete 'switch' before enabling network mode."
    check_shared_pem_file
  fi

  assert_no_symlinks "$LAUNCH_DAEMONS_DIR" "dir"
  local dest_logical="$LAUNCH_DAEMONS_DIR/$CONTROL_PLIST_LABEL.plist"
  assert_no_symlinks "$dest_logical" "file"
  local dest_full
  dest_full="$(host_path "$dest_logical")"

  if [[ "$DRY_RUN" -eq 1 ]]; then
    plan "Ensure directory $(host_path "$LAUNCH_DAEMONS_DIR") exists"
    plan "If system/$CONTROL_PLIST_LABEL is loaded, run: launchctl bootout system/$CONTROL_PLIST_LABEL"
    plan "Install $src_plist -> $dest_full (root:wheel 0644)"
    plan "Run: launchctl bootstrap system $dest_full"
    plan "Verify: launchctl print system/$CONTROL_PLIST_LABEL"
    return 0
  fi

  ensure_dir "$LAUNCH_DAEMONS_DIR" "root" "wheel" "0755"

  if "$LAUNCHCTL_CMD" print "system/$CONTROL_PLIST_LABEL" >/dev/null 2>&1; then
    "$LAUNCHCTL_CMD" bootout "system/$CONTROL_PLIST_LABEL" || \
      fail "Failed unloading existing $CONTROL_PLIST_LABEL job." "Check launchctl print system/$CONTROL_PLIST_LABEL and rerun."
  fi

  install_root_file "$src_plist" "$dest_logical" "0644"

  "$LAUNCHCTL_CMD" bootstrap system "$dest_full" || \
    fail "Failed bootstrapping $dest_full" "Inspect $dest_full and launchd logs; rerun launchd --mode $LAUNCHD_MODE."
  "$LAUNCHCTL_CMD" print "system/$CONTROL_PLIST_LABEL" >/dev/null 2>&1 || \
    fail "Job system/$CONTROL_PLIST_LABEL did not appear loaded after bootstrap." "Inspect launchd state and rerun."

  say "OK: $CONTROL_PLIST_LABEL loaded in $LAUNCHD_MODE mode."
}

# ---------------------------------------------------------------------------
# Step: verify
# ---------------------------------------------------------------------------
probe_cannot_read() {
  local user="$1" target="$2" label="$3"
  if run_as "$user" "$PYTHON3" - "$target" <<'PY' >/dev/null 2>&1
import os, sys
p = sys.argv[1]
if os.path.isdir(p):
    os.listdir(p)
else:
    with open(p, "rb") as fh:
        fh.read(1)
PY
  then
    fail "Isolation breach: '$user' was able to read $label ($target)!" \
      "Fix directory/file permissions to 0700/0600 owned by the proper account and rerun verify."
  fi
}

probe_can_access() {
  local user="$1" target="$2" label="$3"
  if ! run_as "$user" "$PYTHON3" - "$target" <<'PY' >/dev/null 2>&1
import os, sys
p = sys.argv[1]
if os.path.isdir(p):
    os.listdir(p)
else:
    with open(p, "rb") as fh:
        fh.read(1)
PY
  then
    fail "Shared access check failed: '$user' cannot read $label ($target)." \
      "Verify $SHARED_GROUP membership and 0750/0640 permissions, then rerun verify."
  fi
}

run_verify_checks() {
  verify_account_and_group

  local -a specs=(
    "$CONTROL_STATE_DIR|dir|$CONTROL_USER|$SHARED_GROUP|0700"
    "$CONTROL_STATE_DIR/photos|dir|$CONTROL_USER|$SHARED_GROUP|0700"
    "$CONTROL_STATE_DIR/work|dir|$CONTROL_USER|$SHARED_GROUP|0700"
    "$SHARED_ROOT_DIR|dir|root|wheel|0755"
    "$PUBLISHED_DIR|dir|$CONTROL_USER|$SHARED_GROUP|0750"
    "$PUBLISHED_PHOTOS_DIR|dir|$CONTROL_USER|$SHARED_GROUP|0750"
    "$STATUS_DIR|dir|$TV_SERVICE_USER|$SHARED_GROUP|0750"
    "$CONTROL_TLS_DIR|dir|$TV_SERVICE_USER|$SHARED_GROUP|0750"
    "$CONTROL_CODE_DIR|dir|root|wheel|0755"
    "$CONTROL_CODE_DIR/control|dir|root|wheel|0755"
    "$CONTROL_CODE_DIR/control/public|dir|root|wheel|0755"
    "$CONTROL_CODE_DIR/home.cjs|file|root|wheel|0644"
    "$CONTROL_CODE_DIR/photos.mjs|file|root|wheel|0644"
    "$CONTROL_CODE_DIR/published-manifest.mjs|file|root|wheel|0644"
    "$CONTROL_CODE_DIR/control/cli.mjs|file|root|wheel|0644"
    "$CONTROL_CODE_DIR/control/devices.mjs|file|root|wheel|0644"
    "$CONTROL_CODE_DIR/control/http.mjs|file|root|wheel|0644"
    "$CONTROL_CODE_DIR/control/server.mjs|file|root|wheel|0644"
    "$CONTROL_CODE_DIR/control/socket.mjs|file|root|wheel|0644"
    "$CONTROL_CODE_DIR/control/convert.mjs|file|root|wheel|0644"
    "$CONTROL_CODE_DIR/hafa-photo-convert|file|root|wheel|0755"
    "$TV_HOME_STATE_DIR|dir|$TV_SERVICE_USER||0700"
    "$TV_HOME_LIB_DIR|dir|$TV_SERVICE_USER||0700"
  )
  if [[ -e "$(host_path "$TV_HOME_CONFIG")" ]]; then
    specs+=("$TV_HOME_CONFIG|file|$TV_SERVICE_USER||0600")
  fi
  if [[ -e "$(host_path "$TV_HOME_STATE_DIR/Pairing.json")" ]]; then
    specs+=("$TV_HOME_STATE_DIR/Pairing.json|file|$TV_SERVICE_USER||0600")
  fi
  if [[ -e "$(host_path "$PUBLISHED_DIR/manifest.json")" ]]; then
    specs+=("$PUBLISHED_DIR/manifest.json|file|$CONTROL_USER|$SHARED_GROUP|0640")
  fi

  local batch_err
  if ! batch_err="$(run_check_entries_py "${specs[@]}" 2>&1)"; then
    fail "$batch_err" "Rerun folders/code to restore exact owners, modes and non-symlink paths."
  fi

  # Optional shared TLS PEM if present
  if [[ -e "$(host_path "$CONTROL_TLS_DIR/identity.pem")" ]]; then
    check_shared_pem_file
  fi

  # Bidirectional isolation probes
  probe_cannot_read "$CONTROL_USER" "$(host_path "$TV_HOME_STATE_DIR")" "TV service private state directory"
  if [[ -e "$(host_path "$TV_HOME_STATE_DIR/Pairing.json")" ]]; then
    probe_cannot_read "$CONTROL_USER" "$(host_path "$TV_HOME_STATE_DIR/Pairing.json")" "TV pairing credential"
  fi
  if [[ -e "$(host_path "$TV_HOME_CONFIG")" ]]; then
    probe_cannot_read "$CONTROL_USER" "$(host_path "$TV_HOME_CONFIG")" "TV service config.json"
  fi

  probe_cannot_read "$TV_SERVICE_USER" "$(host_path "$CONTROL_STATE_DIR")" "control private state directory"
  probe_cannot_read "$TV_SERVICE_USER" "$(host_path "$CONTROL_STATE_DIR/photos")" "control private photos directory"
  if [[ -e "$(host_path "$CONTROL_STATE_DIR/control.sqlite")" ]]; then
    probe_cannot_read "$TV_SERVICE_USER" "$(host_path "$CONTROL_STATE_DIR/control.sqlite")" "control database"
  fi

  # Shared folder bidirectional access probes
  probe_can_access "$TV_SERVICE_USER" "$(host_path "$PUBLISHED_DIR")" "published directory"
  probe_can_access "$TV_SERVICE_USER" "$(host_path "$PUBLISHED_PHOTOS_DIR")" "published/photos directory"
  probe_can_access "$CONTROL_USER" "$(host_path "$STATUS_DIR")" "status directory"
  probe_can_access "$CONTROL_USER" "$(host_path "$CONTROL_TLS_DIR")" "control-tls directory"
  if [[ -e "$(host_path "$CONTROL_TLS_DIR/identity.pem")" ]]; then
    probe_can_access "$CONTROL_USER" "$(host_path "$CONTROL_TLS_DIR/identity.pem")" "control TLS identity.pem"
  fi
}

step_verify() {
  say "== Step: verify =="
  if [[ "$DRY_RUN" -eq 1 ]]; then
    plan "Verify accounts, group $SHARED_GROUP membership, owners, modes, symlinks and bidirectional isolation"
    run_verify_checks
    say "OK (dry-run): all verification checks passed."
    return 0
  fi
  run_verify_checks
  say "OK: accounts, group membership, owners, modes, symlinks and bidirectional isolation verified."
}

# ---------------------------------------------------------------------------
# Helpers for photo directory snapshots and published verification
# ---------------------------------------------------------------------------
snapshot_dir_json() {
  local logical="$1"
  assert_no_symlinks "$logical" "dir"
  local full
  full="$(host_path "$logical")"
  [[ -d "$full" ]] || fail "Photo directory does not exist: $full" "Verify the configured photo folder path."
  "$PYTHON3" - "$full" <<'PY' || fail "Unsafe entry (symlink or non-regular file) inside $full" "Remove symlinks or non-regular files from $full and rerun."
import hashlib, json, os, stat, sys
d = sys.argv[1]
entries = {}
for name in sorted(os.listdir(d)):
    p = os.path.join(d, name)
    st = os.lstat(p)
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        sys.exit(1)
    h = hashlib.sha256()
    with open(p, "rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    entries[name] = {"sha256": h.hexdigest(), "size": st.st_size}
print(json.dumps(entries, sort_keys=True))
PY
}

verify_published_set() {
  local shown_json="$1" hidden_json="$2" import_output="$3"
  local pub_dir pub_photos manifest_path
  pub_dir="$(host_path "$PUBLISHED_DIR")"
  pub_photos="$(host_path "$PUBLISHED_PHOTOS_DIR")"
  manifest_path="$pub_dir/manifest.json"

  check_entry "$PUBLISHED_DIR/manifest.json" "file" "$CONTROL_USER" "$SHARED_GROUP" "0640"

  "$PYTHON3" - "$manifest_path" "$pub_photos" "$shown_json" "$hidden_json" "$import_output" \
    "$TEST_MODE" "${HAFA_FAKE_OWNERS_FILE:-}" "$CONTROL_USER" "$SHARED_GROUP" <<'PY'
import grp, hashlib, json, os, pwd, re, stat, sys

(manifest_path, pub_photos, shown_json, hidden_json, import_out,
 test_mode, owners_file, expect_owner, expect_group) = sys.argv[1:10]

raw = open(manifest_path, "rb").read()
if not (0 < len(raw) <= 65536):
    raise SystemExit("manifest size out of bounds")
manifest = json.loads(raw.decode("utf-8"))
if manifest.get("v") != 1 or not isinstance(manifest.get("revision"), int) or not isinstance(manifest.get("photos"), list):
    raise SystemExit("invalid manifest schema")
photos = manifest["photos"]
if len(photos) > 150 or len(set(photos)) != len(photos):
    raise SystemExit("invalid photo list in manifest")
for pid in photos:
    if not isinstance(pid, str) or not re.fullmatch(r"[0-9a-f]{32}", pid):
        raise SystemExit(f"invalid photo id in manifest: {pid}")

owners = {}
if test_mode == "1" and owners_file and os.path.exists(owners_file):
    owners = json.load(open(owners_file, "r", encoding="utf-8"))

def check_shared_file(path):
    st = os.lstat(path)
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        raise SystemExit(f"not a regular file: {path}")
    if (st.st_mode & 0o7777) != 0o640 or st.st_nlink != 1 or not (2 <= st.st_size <= 4 * 1024 * 1024):
        raise SystemExit(f"bad mode/nlink/size on {path}")
    if test_mode == "1":
        entry = owners.get(os.path.normpath(path))
        if not entry or entry["owner"] != expect_owner or entry["group"] != expect_group:
            raise SystemExit(f"bad owner/group on {path}")
    else:
        if pwd.getpwuid(st.st_uid).pw_name != expect_owner or grp.getgrgid(st.st_gid).gr_name != expect_group:
            raise SystemExit(f"bad owner/group on {path}")

actual_files = sorted(os.listdir(pub_photos))
expected_files = sorted(f"{pid}.jpg" for pid in photos)
if actual_files != expected_files:
    raise SystemExit(f"published/photos mismatch: expected {len(expected_files)} files, found {len(actual_files)}")

shown = json.loads(shown_json)
hidden = json.loads(hidden_json)
hidden_hashes = {v["sha256"] for v in hidden.values()}
shown_only_hashes = {v["sha256"] for v in shown.values()} - hidden_hashes

published_hashes = {}
for pid in photos:
    fp = os.path.join(pub_photos, f"{pid}.jpg")
    check_shared_file(fp)
    data = open(fp, "rb").read()
    if len(data) < 2 or data[0] != 0xFF or data[1] != 0xD8:
        raise SystemExit(f"published file is not a JPEG: {fp}")
    digest = hashlib.sha256(data).hexdigest()
    if digest in hidden_hashes:
        raise SystemExit(f"hidden photo hash found in published set: {pid}")
    published_hashes[pid] = digest

# Cross-check against import JSON report when provided by control CLI
if import_out.strip():
    try:
        report = json.loads(import_out)
    except Exception:
        report = None
    if isinstance(report, dict):
        if "publishedCount" in report and report["publishedCount"] != len(photos):
            raise SystemExit(f"import reported publishedCount={report['publishedCount']}, manifest has {len(photos)}")
        if "publishedHashes" in report and isinstance(report["publishedHashes"], dict):
            if report["publishedHashes"] != published_hashes:
                raise SystemExit("published file hashes on disk do not match import report")

if len(shown_only_hashes) > 0 and len(photos) == 0:
    raise SystemExit("expected published photos from non-empty shown folder, found 0")
if len(photos) > min(150, len(shown_only_hashes)) and len(shown) > 0:
    raise SystemExit(f"manifest has more photos ({len(photos)}) than unique shown photos ({len(shown_only_hashes)})")

set_id = hashlib.sha256(raw).hexdigest()
print(json.dumps({
    "setId": set_id,
    "revision": manifest["revision"],
    "publishedCount": len(photos),
    "publishedHashes": published_hashes
}, sort_keys=True))
PY
}

# ---------------------------------------------------------------------------
# Step: stage
# ---------------------------------------------------------------------------
step_stage() {
  say "== Step: stage =="
  run_verify_checks

  # Confirm control service is loaded in private mode (never network mode during staging)
  local active_plist
  active_plist="$(host_path "$LAUNCH_DAEMONS_DIR/$CONTROL_PLIST_LABEL.plist")"
  [[ -f "$active_plist" && ! -L "$active_plist" ]] || \
    fail "Control LaunchDaemon plist not installed: $active_plist" "Run 'launchd --mode private' before 'stage'."
  "$PYTHON3" - "$active_plist" <<'PY' || fail "Control LaunchDaemon is not configured in --private mode." "Run 'launchd --mode private' before staging."
import plistlib, sys
p = plistlib.load(open(sys.argv[1], "rb"))
args = p.get("ProgramArguments") or []
if "--private" not in args:
    sys.exit(1)
PY
  "$LAUNCHCTL_CMD" print "system/$CONTROL_PLIST_LABEL" >/dev/null 2>&1 || \
    fail "Control LaunchDaemon system/$CONTROL_PLIST_LABEL is not running." "Run 'launchd --mode private' first."

  assert_no_symlinks "$CONTROL_STAGING_DIR" "dir"
  assert_no_symlinks "$CONTROL_STAGING_DIR/shown" "dir"
  assert_no_symlinks "$CONTROL_STAGING_DIR/hidden" "dir"
  assert_no_symlinks "$LEGACY_PHOTOS_DIR" "dir"
  assert_no_symlinks "$LEGACY_HIDDEN_DIR" "dir"

  local shown_json hidden_json
  shown_json="$(snapshot_dir_json "$LEGACY_PHOTOS_DIR")"
  hidden_json="$(snapshot_dir_json "$LEGACY_HIDDEN_DIR")"

  local expect_src=""
  if [[ -n "$LEGACY_EXPECT_HIDDEN_FILE" && -e "$(host_path "$LEGACY_EXPECT_HIDDEN_FILE")" ]]; then
    assert_no_symlinks "$LEGACY_EXPECT_HIDDEN_FILE" "file"
    expect_src="$(host_path "$LEGACY_EXPECT_HIDDEN_FILE")"
  fi

  local shown_count hidden_count
  shown_count="$("$PYTHON3" -c 'import json,sys; print(len(json.loads(sys.argv[1])))' "$shown_json")"
  hidden_count="$("$PYTHON3" -c 'import json,sys; print(len(json.loads(sys.argv[1])))' "$hidden_json")"

  if [[ "$DRY_RUN" -eq 1 ]]; then
    plan "Create staging directories under $(host_path "$CONTROL_STAGING_DIR") ($CONTROL_USER:$SHARED_GROUP 0700)"
    plan "Copy $shown_count shown photo(s) from $(host_path "$LEGACY_PHOTOS_DIR") -> $(host_path "$CONTROL_STAGING_DIR/shown")"
    plan "Copy $hidden_count hidden photo(s) from $(host_path "$LEGACY_HIDDEN_DIR") -> $(host_path "$CONTROL_STAGING_DIR/hidden")"
    plan "Write expected-hidden list -> $(host_path "$CONTROL_STAGING_DIR/expect-hidden.txt")"
    plan "Run private-mode import as $CONTROL_USER: $NODE_BIN $(host_path "$CONTROL_CODE_DIR/control/cli.mjs") import --shown ... --hidden ... --expect-hidden ..."
    plan "Verify published manifest, photo counts, and published JPEG SHA-256 hashes"
    plan "Record staging receipt -> $(state_file "stage-receipt.json")"
    return 0
  fi

  ensure_installer_state_dir
  # Refresh staging folder safely without following symlinks.
  local staging_full
  staging_full="$(host_path "$CONTROL_STAGING_DIR")"
  if [[ -d "$staging_full" ]]; then
    rm -rf "$staging_full"
  fi
  ensure_dir "$CONTROL_STAGING_DIR" "$CONTROL_USER" "$SHARED_GROUP" "0700"
  ensure_dir "$CONTROL_STAGING_DIR/shown" "$CONTROL_USER" "$SHARED_GROUP" "0700"
  ensure_dir "$CONTROL_STAGING_DIR/hidden" "$CONTROL_USER" "$SHARED_GROUP" "0700"

  copy_photo_dir() {
    local src_dir="$1" dst_dir="$2" f base
    for f in "$src_dir"/*; do
      [[ -e "$f" ]] || continue
      [[ -f "$f" && ! -L "$f" ]] || fail "Refusing non-regular file or symlink in $src_dir: $f" "Clean source photo folder and rerun stage."
      base="$(basename "$f")"
      cp "$f" "$dst_dir/$base"
      "$CHOWN_CMD" "${CONTROL_USER}:${SHARED_GROUP}" "$dst_dir/$base"
      chmod 0600 "$dst_dir/$base"
    done
  }

  copy_photo_dir "$(host_path "$LEGACY_PHOTOS_DIR")" "$staging_full/shown"
  copy_photo_dir "$(host_path "$LEGACY_HIDDEN_DIR")" "$staging_full/hidden"

  local expect_staged="$staging_full/expect-hidden.txt"
  if [[ -n "$expect_src" ]]; then
    cp "$expect_src" "$expect_staged"
    "$CHOWN_CMD" "${CONTROL_USER}:${SHARED_GROUP}" "$expect_staged"
    chmod 0600 "$expect_staged"
  else
    local hidden_list
    hidden_list="$("$PYTHON3" -c 'import json,sys; print("\n".join(sorted(json.loads(sys.argv[1]).keys())))' "$hidden_json")"
    write_atomic_file "$expect_staged" "$CONTROL_USER" "$SHARED_GROUP" "0600" "${hidden_list:+$hidden_list$'\n'}"
  fi

  local shared_gid tv_uid import_out
  shared_gid="$(get_shared_gid)"
  tv_uid="$(get_tv_user_uid)"

  import_out="$(run_as "$CONTROL_USER" env \
    "HAFA_CONTROL_STATE=$(host_path "$CONTROL_STATE_DIR")" \
    "HAFA_CONTROL_PUBLISHED=$(host_path "$PUBLISHED_DIR")" \
    "HAFA_CONTROL_STATUS=$(host_path "$STATUS_DIR")" \
    "HAFA_CONTROL_CONVERTER=$(host_path "$CONTROL_CODE_DIR/hafa-photo-convert")" \
    "HAFA_CONTROL_SHARED_GID=$shared_gid" \
    "HAFA_CONTROL_TV_UID=$tv_uid" \
    "$NODE_BIN" "$(host_path "$CONTROL_CODE_DIR/control/cli.mjs")" import \
      --shown "$staging_full/shown" \
      --hidden "$staging_full/hidden" \
      --expect-hidden "$expect_staged")" || \
    fail "Private-mode import failed." \
      "TV service is untouched. Inspect import error, resolve missing or bad source files, and rerun 'stage' (or 'clean-staging' to abort)."

  local pub_verified
  pub_verified="$(verify_published_set "$shown_json" "$hidden_json" "$import_out")" || \
    fail "Published set verification failed after import." \
      "TV service is untouched. Inspect published/manifest.json and rerun 'stage'."

  local receipt
  receipt="$("$PYTHON3" - "$shown_json" "$hidden_json" "$pub_verified" <<'PY'
import json, sys, time
print(json.dumps({
    "verified": True,
    "stagingCleaned": False,
    "stagedAt": int(time.time()),
    "shown": json.loads(sys.argv[1]),
    "hidden": json.loads(sys.argv[2]),
    "published": json.loads(sys.argv[3])
}, sort_keys=True, indent=2))
PY
  )"
  write_atomic_file "$(state_file "stage-receipt.json")" "root" "wheel" "0600" "$receipt"

  local pub_count set_id
  pub_count="$("$PYTHON3" -c 'import json,sys; print(json.loads(sys.argv[1])["publishedCount"])' "$pub_verified")"
  set_id="$("$PYTHON3" -c 'import json,sys; print(json.loads(sys.argv[1])["setId"])' "$pub_verified")"
  say "OK: staged $shown_count shown and $hidden_count hidden photo(s); verified $pub_count published photo(s) (setId=$set_id). Next: run 'clean-staging'."
}

# ---------------------------------------------------------------------------
# Step: clean-staging
# ---------------------------------------------------------------------------
step_clean_staging() {
  say "== Step: clean-staging =="
  assert_no_symlinks "$CONTROL_STAGING_DIR" "dir"
  local staging_full
  staging_full="$(host_path "$CONTROL_STAGING_DIR")"

  if [[ "$DRY_RUN" -eq 1 ]]; then
    if [[ -d "$staging_full" ]]; then
      plan "Remove staging directory $staging_full"
    else
      plan "Staging directory $staging_full is already absent"
    fi
    return 0
  fi

  if [[ -d "$staging_full" ]]; then
    rm -rf "$staging_full"
  fi
  [[ ! -e "$staging_full" ]] || fail "Failed removing staging directory $staging_full" "Check permissions on $staging_full and rerun clean-staging."

  local receipt_path
  receipt_path="$(state_file "stage-receipt.json")"
  if [[ -f "$receipt_path" ]]; then
    local updated
    updated="$("$PYTHON3" - "$receipt_path" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], "r", encoding="utf-8"))
data["stagingCleaned"] = True
print(json.dumps(data, sort_keys=True, indent=2))
PY
    )"
    write_atomic_file "$receipt_path" "root" "wheel" "0600" "$updated"
  fi
  say "OK: staging directory removed ($staging_full)."
}

# ---------------------------------------------------------------------------
# TV status, stop verification, and rollback bundle helpers
# ---------------------------------------------------------------------------
check_tv_safe_for_cutover() {
  local allow_stopped="${1:-0}"
  local tv_bin
  tv_bin="$(host_path "$TV_HOME_LIB_DIR/hafa-tv-home")"
  [[ -x "$tv_bin" && ! -L "$tv_bin" ]] || fail "TV service binary not found or not executable: $tv_bin" "Verify TV_HOME_LIB_DIR in config."

  local loaded=0
  if "$LAUNCHCTL_CMD" print "system/$TV_HOME_PLIST_LABEL" >/dev/null 2>&1; then
    loaded=1
  fi

  if [[ "$loaded" -eq 0 && "$allow_stopped" -eq 1 ]]; then
    say "Note: $TV_HOME_PLIST_LABEL is already unloaded; skipping live TV status check."
    return 0
  fi

  local status_line
  status_line="$(run_as "$TV_SERVICE_USER" "$tv_bin" status 2>/dev/null || true)"
  [[ -n "$status_line" ]] || fail "Could not read TV status from $tv_bin status." \
    "Confirm the TV service is healthy and the TV is off or on the Hafa TV launcher, then rerun."

  local app="" host_state=""
  if [[ "$status_line" =~ (^|[[:space:]])app=([^[:space:]]+) ]]; then
    app="${BASH_REMATCH[2]}"
  fi
  if [[ "$status_line" =~ (^|[[:space:]])host=([^[:space:]]+) ]]; then
    host_state="${BASH_REMATCH[2]}"
  fi

  case "$app" in
    off|launcher)
      say "TV status safe for transition (app=$app, host=${host_state:-unknown})."
      return 0
      ;;
    *)
      if [[ "$allow_stopped" -eq 1 && "$loaded" -eq 0 && "$host_state" == "down" ]]; then
        return 0
      fi
      fail "Refusing to interrupt TV: current TV state is app='${app:-unknown}' (must be 'off' or 'launcher')." \
        "Wait until nobody is watching (TV off or on the Hafa TV launcher) and rerun."
      ;;
  esac
}

tv_processes_gone() {
  if "$LAUNCHCTL_CMD" print "system/$TV_HOME_PLIST_LABEL" >/dev/null 2>&1; then
    return 1
  fi
  if "$PGREP_CMD" -f "hafa-tv-home|favorites-operator\.mjs" >/dev/null 2>&1; then
    return 1
  fi
  if "$LSOF_CMD" -nP -iTCP:8753 -sTCP:LISTEN >/dev/null 2>&1; then
    return 1
  fi
  if "$LSOF_CMD" -nP -iTCP:8754 -sTCP:LISTEN >/dev/null 2>&1; then
    return 1
  fi
  return 0
}

unload_and_prove_tv_stopped() {
  local recovery="$1"
  if "$LAUNCHCTL_CMD" print "system/$TV_HOME_PLIST_LABEL" >/dev/null 2>&1; then
    "$LAUNCHCTL_CMD" bootout "system/$TV_HOME_PLIST_LABEL" || \
      fail "Failed to bootout system/$TV_HOME_PLIST_LABEL." "$recovery"
  fi

  local deadline=$(( $(date +%s) + STOP_TIMEOUT ))
  while ! tv_processes_gone; do
    if (( $(date +%s) >= deadline )); then
      local why=""
      "$LAUNCHCTL_CMD" print "system/$TV_HOME_PLIST_LABEL" >/dev/null 2>&1 && why="${why} launchd-job-still-loaded"
      "$PGREP_CMD" -f "hafa-tv-home|favorites-operator\.mjs" >/dev/null 2>&1 && why="${why} daemon-or-child-still-running"
      "$LSOF_CMD" -nP -iTCP:8753 -sTCP:LISTEN >/dev/null 2>&1 && why="${why} port-8753-still-listening"
      "$LSOF_CMD" -nP -iTCP:8754 -sTCP:LISTEN >/dev/null 2>&1 && why="${why} port-8754-still-listening"
      fail "Old TV service refused to stop cleanly:${why}." "$recovery"
    fi
    sleep 1
  done
  say "Confirmed: $TV_HOME_PLIST_LABEL unloaded; daemon, Node child, and ports 8753/8754 are all gone."
}

verify_rollback_bundle() {
  local bundle_full
  bundle_full="$(host_path "$ROLLBACK_BUNDLE_DIR")"
  [[ -d "$bundle_full" && ! -L "$bundle_full" && -f "$bundle_full/bundle.json" ]] || return 1
  "$PYTHON3" - "$bundle_full" <<'PY' >/dev/null 2>&1
import hashlib, json, os, stat, sys
bdir = sys.argv[1]
meta = json.load(open(os.path.join(bdir, "bundle.json"), "r", encoding="utf-8"))
files = meta.get("files")
if not isinstance(files, dict) or "hafa-tv-home" not in files or "config.json" not in files:
    sys.exit(1)
for rel, expect in files.items():
    p = os.path.join(bdir, rel)
    st = os.lstat(p)
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        sys.exit(1)
    h = hashlib.sha256(open(p, "rb").read()).hexdigest()
    if h != expect:
        sys.exit(1)
PY
}

save_rollback_bundle() {
  assert_no_symlinks "$ROLLBACK_BUNDLE_DIR" "dir"
  local bundle_full lib_full plist_full
  bundle_full="$(host_path "$ROLLBACK_BUNDLE_DIR")"
  lib_full="$(host_path "$TV_HOME_LIB_DIR")"
  plist_full="$(host_path "$LAUNCH_DAEMONS_DIR/$TV_HOME_PLIST_LABEL.plist")"

  if verify_rollback_bundle; then
    say "Preserving existing verified pre-cutover rollback bundle at $bundle_full."
    return 0
  fi

  local tmp_bundle="${bundle_full}.tmp.$$"
  rm -rf "$tmp_bundle"
  mkdir -p "$tmp_bundle/assets"
  chmod 0700 "$tmp_bundle" "$tmp_bundle/assets"

  [[ -f "$lib_full/hafa-tv-home" && ! -L "$lib_full/hafa-tv-home" ]] || \
    fail "Cannot save rollback bundle: missing $lib_full/hafa-tv-home" "Reload the old job and verify $lib_full."
  [[ -f "$(host_path "$TV_HOME_CONFIG")" && ! -L "$(host_path "$TV_HOME_CONFIG")" ]] || \
    fail "Cannot save rollback bundle: missing $(host_path "$TV_HOME_CONFIG")" "Reload the old job and verify config.json."
  [[ -d "$lib_full/assets" && ! -L "$lib_full/assets" ]] || \
    fail "Cannot save rollback bundle: missing $lib_full/assets" "Reload the old job and verify assets."

  cp "$lib_full/hafa-tv-home" "$tmp_bundle/hafa-tv-home"
  chmod 0700 "$tmp_bundle/hafa-tv-home"
  cp "$(host_path "$TV_HOME_CONFIG")" "$tmp_bundle/config.json"
  chmod 0600 "$tmp_bundle/config.json"

  local f base
  for f in "$lib_full/assets/"*; do
    [[ -e "$f" ]] || continue
    [[ -f "$f" && ! -L "$f" ]] || fail "Unexpected non-file or symlink in $lib_full/assets: $f" "Clean assets directory and retry."
    base="$(basename "$f")"
    cp "$f" "$tmp_bundle/assets/$base"
    chmod 0600 "$tmp_bundle/assets/$base"
  done

  if [[ -f "$plist_full" && ! -L "$plist_full" ]]; then
    cp "$plist_full" "$tmp_bundle/$TV_HOME_PLIST_LABEL.plist"
    chmod 0600 "$tmp_bundle/$TV_HOME_PLIST_LABEL.plist"
  fi

  "$PYTHON3" - "$tmp_bundle" <<'PY'
import hashlib, json, os, sys, time
bdir = sys.argv[1]
files = {}
for root, _, names in os.walk(bdir):
    for name in sorted(names):
        if root == bdir and name == "bundle.json":
            continue
        p = os.path.join(root, name)
        rel = os.path.relpath(p, bdir)
        files[rel] = hashlib.sha256(open(p, "rb").read()).hexdigest()
with open(os.path.join(bdir, "bundle.json"), "w", encoding="utf-8") as fh:
    json.dump({"savedAt": int(time.time()), "files": files}, fh, sort_keys=True, indent=2)
    fh.flush()
    os.fsync(fh.fileno())
PY
  chmod 0600 "$tmp_bundle/bundle.json"

  # Set TV service user ownership on the entire bundle (private 0700/0600)
  "$CHOWN_CMD" -R "${TV_SERVICE_USER}:staff" "$tmp_bundle"
  rm -rf "$bundle_full"
  mv "$tmp_bundle" "$bundle_full"
  if [[ "$TEST_MODE" -eq 1 ]]; then
    "$CHOWN_CMD" -R "${TV_SERVICE_USER}:staff" "$bundle_full"
  fi
  verify_rollback_bundle || fail "Rollback bundle checksum verification failed." "Check disk space and permissions, then rerun switch."
  say "Saved pre-cutover TV binary, assets, config and plist to $bundle_full."
}

photos_match_stage_receipt() {
  local receipt_path="$1"
  local cur_shown cur_hidden
  cur_shown="$(snapshot_dir_json "$LEGACY_PHOTOS_DIR")"
  cur_hidden="$(snapshot_dir_json "$LEGACY_HIDDEN_DIR")"
  "$PYTHON3" - "$receipt_path" "$cur_shown" "$cur_hidden" <<'PY'
import json, sys
receipt = json.load(open(sys.argv[1], "r", encoding="utf-8"))
cur_shown = json.loads(sys.argv[2])
cur_hidden = json.loads(sys.argv[3])
if receipt.get("shown") != cur_shown:
    print("shown photos changed since staging", file=sys.stderr)
    sys.exit(1)
if receipt.get("hidden") != cur_hidden:
    print("hidden photos changed since staging", file=sys.stderr)
    sys.exit(1)
PY
}

dir_is_empty() {
  local d="$1" first
  [[ -d "$d" && ! -L "$d" ]] || return 1
  first="$(ls -A "$d" 2>/dev/null | head -n 1 || true)"
  [[ -z "$first" ]]
}

archive_already_matches_stage() {
  local receipt_path="$1" archive_receipt="$2"
  [[ -f "$archive_receipt" ]] || return 1
  "$PYTHON3" - "$receipt_path" "$archive_receipt" "$(host_path "$LEGACY_PHOTOS_DIR")" <<'PY'
import json, os, sys
stage = json.load(open(sys.argv[1], "r", encoding="utf-8"))
arch = json.load(open(sys.argv[2], "r", encoding="utf-8"))
if arch.get("stageSetId") != stage.get("published", {}).get("setId"):
    sys.exit(1)
if arch.get("shown") != stage.get("shown"):
    sys.exit(1)
if len(os.listdir(sys.argv[3])) != 0:
    sys.exit(1)
PY
}

# ---------------------------------------------------------------------------
# Step: switch
# ---------------------------------------------------------------------------
step_switch() {
  say "== Step: switch =="
  run_verify_checks

  assert_no_symlinks "$TV_HOME_LIB_DIR" "dir"
  assert_no_symlinks "$TV_HOME_STATE_DIR" "dir"
  assert_no_symlinks "$TV_HOME_CONFIG" "file"
  assert_no_symlinks "$LEGACY_PHOTOS_DIR" "dir"
  assert_no_symlinks "$LEGACY_HIDDEN_DIR" "dir"
  assert_no_symlinks "$LEGACY_PHOTOS_ARCHIVE_DIR" "dir"
  assert_no_symlinks "$ROLLBACK_BUNDLE_DIR" "dir"
  assert_no_symlinks "$CONTROL_STAGING_DIR" "dir"

  # Step-order enforcement: stage must have succeeded and clean-staging must have removed staging.
  local receipt_path archive_receipt
  receipt_path="$(state_file "stage-receipt.json")"
  archive_receipt="$(state_file "archive-receipt.json")"
  [[ -f "$receipt_path" ]] || fail "No staging receipt found." "Run 'stage' and 'clean-staging' before 'switch'."
  if [[ -e "$(host_path "$CONTROL_STAGING_DIR")" ]]; then
    fail "Staging folder still exists: $(host_path "$CONTROL_STAGING_DIR")" "Run 'clean-staging' before 'switch'."
  fi

  # Verify published set still matches what was verified during staging.
  local expected_set_id
  expected_set_id="$("$PYTHON3" -c 'import json,sys; r=json.load(open(sys.argv[1])); print(r["published"]["setId"] if r.get("verified") else "")' "$receipt_path" 2>/dev/null || true)"
  [[ -n "$expected_set_id" ]] || fail "Staging receipt is incomplete or unverified." "Rerun 'stage' and 'clean-staging'."
  local cur_pub_set
  cur_pub_set="$("$PYTHON3" - "$(host_path "$PUBLISHED_DIR/manifest.json")" <<'PY' 2>/dev/null || true
import hashlib, sys
print(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest())
PY
  )"
  [[ "$cur_pub_set" == "$expected_set_id" ]] || \
    fail "Published manifest changed since staging (expected $expected_set_id, found ${cur_pub_set:-missing})." \
      "Rerun 'stage' and 'clean-staging' before 'switch'."

  # Check whether we are resuming after a prior partial switch or rollback rehearsal.
  local already_archived=0
  if archive_already_matches_stage "$receipt_path" "$archive_receipt"; then
    already_archived=1
  fi

  # Pre-unload photo change check (avoids stopping TV unnecessarily if photos drifted).
  if [[ "$already_archived" -eq 0 ]]; then
    photos_match_stage_receipt "$receipt_path" || \
      fail "Photos changed between staging and switch." \
        "TV service was NOT stopped. Rerun 'stage' and 'clean-staging', then retry 'switch'."
  fi

  # Check optional new TV binary/assets exist before stopping old daemon.
  if [[ -n "$NEW_TV_HOME_BIN" ]]; then
    [[ -f "$NEW_TV_HOME_BIN" && ! -L "$NEW_TV_HOME_BIN" && -x "$NEW_TV_HOME_BIN" ]] || \
      fail "NEW_TV_HOME_BIN missing or not executable: $NEW_TV_HOME_BIN" "Build hafa-tv-home first or fix NEW_TV_HOME_BIN."
  fi
  if [[ -n "$NEW_TV_HOME_ASSETS_DIR" ]]; then
    [[ -d "$NEW_TV_HOME_ASSETS_DIR" && ! -L "$NEW_TV_HOME_ASSETS_DIR" ]] || \
      fail "NEW_TV_HOME_ASSETS_DIR missing: $NEW_TV_HOME_ASSETS_DIR" "Fix NEW_TV_HOME_ASSETS_DIR in config."
  fi

  # Refuse to cut over if TV is showing an app!
  check_tv_safe_for_cutover 1

  if [[ "$DRY_RUN" -eq 1 ]]; then
    plan "Unload system/$TV_HOME_PLIST_LABEL and prove daemon, child and ports 8753/8754 are gone"
    plan "Save old binary, assets, config and plist -> $(host_path "$ROLLBACK_BUNDLE_DIR")"
    if [[ "$already_archived" -eq 0 ]]; then
      plan "Re-confirm photos match staging receipt and move old photos -> $(host_path "$LEGACY_PHOTOS_ARCHIVE_DIR")"
    else
      plan "Photos already archived; verify $(host_path "$LEGACY_PHOTOS_DIR") is empty"
    fi
    plan "Confirm $(host_path "$LEGACY_PHOTOS_DIR") is completely empty"
    if [[ -n "$NEW_TV_HOME_BIN" ]]; then
      plan "Install new TV binary $NEW_TV_HOME_BIN -> $(host_path "$TV_HOME_LIB_DIR/hafa-tv-home")"
    fi
    plan "Install new $(host_path "$TV_HOME_CONFIG") with publishedDir=$(host_path "$PUBLISHED_DIR"), publishedOwner=$CONTROL_USER, sharedGroup=$SHARED_GROUP, statusDir=$(host_path "$STATUS_DIR")"
    plan "Run: $TV_SERVICE_USER $(host_path "$TV_HOME_LIB_DIR/hafa-tv-home") validate"
    plan "Bootstrap system/$(host_path "$LAUNCH_DAEMONS_DIR/$TV_HOME_PLIST_LABEL.plist") and confirm running"
    return 0
  fi

  # 1. Unload old job and prove daemon, Node child, and ports 8753/8754 are completely gone.
  unload_and_prove_tv_stopped \
    "Inspect remaining processes/listeners, stop them, or reload the old job with: launchctl bootstrap system $(host_path "$LAUNCH_DAEMONS_DIR/$TV_HOME_PLIST_LABEL.plist")."

  # 2. Save old binary, assets, config and plist together into private rollback bundle.
  save_rollback_bundle

  # 3. Re-confirm nothing changed since staging, move old photos to archive, confirm old folder is empty.
  if [[ "$already_archived" -eq 0 ]]; then
    photos_match_stage_receipt "$receipt_path" || \
      fail "Photos changed during unload before archiving." \
        "Run 'rollback' (or bootstrap $(host_path "$LAUNCH_DAEMONS_DIR/$TV_HOME_PLIST_LABEL.plist")) to restore the previous TV service, then rerun 'stage', 'clean-staging' and 'switch'."

    ensure_dir "$LEGACY_PHOTOS_ARCHIVE_DIR" "$TV_SERVICE_USER" "staff" "0700"
    local src_photos archive_full f base
    src_photos="$(host_path "$LEGACY_PHOTOS_DIR")"
    archive_full="$(host_path "$LEGACY_PHOTOS_ARCHIVE_DIR")"
    for f in "$src_photos"/* "$src_photos"/.*; do
      base="$(basename "$f")"
      [[ "$base" == "." || "$base" == ".." ]] && continue
      [[ -e "$f" || -L "$f" ]] || continue
      [[ -f "$f" && ! -L "$f" ]] || \
        fail "Unexpected non-file or symlink in $src_photos: $f" "Inspect $src_photos and rerun switch."
      mv "$f" "$archive_full/$base" || \
        fail "Failed moving $f to $archive_full" "Check disk space and permissions, then rerun switch (or run rollback)."
      "$CHOWN_CMD" "${TV_SERVICE_USER}:staff" "$archive_full/$base"
      chmod 0600 "$archive_full/$base"
    done

    local arch_json
    arch_json="$("$PYTHON3" - "$receipt_path" <<'PY'
import json, sys, time
stage = json.load(open(sys.argv[1], "r", encoding="utf-8"))
print(json.dumps({
    "archivedAt": int(time.time()),
    "stageSetId": stage["published"]["setId"],
    "shown": stage["shown"]
}, sort_keys=True, indent=2))
PY
    )"
    write_atomic_file "$archive_receipt" "root" "wheel" "0600" "$arch_json"
  fi

  # Confirm old photosDir is strictly empty (invariant: rollback never shows old/hidden photos).
  dir_is_empty "$(host_path "$LEGACY_PHOTOS_DIR")" || \
    fail "Legacy photosDir is not empty after archiving: $(host_path "$LEGACY_PHOTOS_DIR")" \
      "Remove remaining files safely to $(host_path "$LEGACY_PHOTOS_ARCHIVE_DIR") and rerun switch."

  # 4. Install new TV binary & assets (if configured) and new config.json with publishedDir.
  if [[ -n "$NEW_TV_HOME_BIN" ]]; then
    local tv_bin_dest
    tv_bin_dest="$(host_path "$TV_HOME_LIB_DIR/hafa-tv-home")"
    cp "$NEW_TV_HOME_BIN" "${tv_bin_dest}.tmp.$$"
    "$CHOWN_CMD" "${TV_SERVICE_USER}:staff" "${tv_bin_dest}.tmp.$$"
    chmod 0700 "${tv_bin_dest}.tmp.$$"
    mv "${tv_bin_dest}.tmp.$$" "$tv_bin_dest"
    if [[ "$TEST_MODE" -eq 1 ]]; then
      "$CHOWN_CMD" "${TV_SERVICE_USER}:staff" "$tv_bin_dest"
    fi
  fi
  if [[ -n "$NEW_TV_HOME_ASSETS_DIR" ]]; then
    local asset_dest f
    asset_dest="$(host_path "$TV_HOME_LIB_DIR/assets")"
    for f in favorites-operator.mjs home-tls.mjs duplex-pipe.mjs jellyfin-operator.mjs \
      jellyfin-session.mjs jellyfin.mjs trial-ui.mjs journal.mjs native-bridge.mjs \
      operator.mjs photos.mjs published.mjs published-manifest.mjs proof.mjs \
      supervised-favorites.mjs native-trial.mjs integrated-trial.mjs integrated-host.mjs \
      rehearsal.mjs supervisor.mjs recovery.mjs destination.mjs choice.mjs home.html \
      home.cjs proof.cjs grid.cjs; do
      if [[ -f "$NEW_TV_HOME_ASSETS_DIR/$f" && ! -L "$NEW_TV_HOME_ASSETS_DIR/$f" ]]; then
        cp "$NEW_TV_HOME_ASSETS_DIR/$f" "$asset_dest/$f.tmp.$$"
        "$CHOWN_CMD" "${TV_SERVICE_USER}:staff" "$asset_dest/$f.tmp.$$"
        chmod 0600 "$asset_dest/$f.tmp.$$"
        mv "$asset_dest/$f.tmp.$$" "$asset_dest/$f"
        if [[ "$TEST_MODE" -eq 1 ]]; then
          "$CHOWN_CMD" "${TV_SERVICE_USER}:staff" "$asset_dest/$f"
        fi
      fi
    done
  fi

  # Build new config.json from saved pre-cutover config.json so reruns are deterministic.
  local saved_cfg new_cfg_content
  saved_cfg="$(host_path "$ROLLBACK_BUNDLE_DIR/config.json")"
  new_cfg_content="$("$PYTHON3" - "$saved_cfg" "$(host_path "$PUBLISHED_DIR")" "$CONTROL_USER" "$SHARED_GROUP" "$(host_path "$STATUS_DIR")" <<'PY'
import json, sys
cfg = json.load(open(sys.argv[1], "r", encoding="utf-8"))
cfg["publishedDir"] = sys.argv[2]
cfg["publishedOwner"] = sys.argv[3]
cfg["sharedGroup"] = sys.argv[4]
cfg["statusDir"] = sys.argv[5]
print(json.dumps(cfg, indent=2, sort_keys=True))
PY
  )"
  write_atomic_file "$(host_path "$TV_HOME_CONFIG")" "$TV_SERVICE_USER" "staff" "0600" "$new_cfg_content"

  # Validate new configuration as TV service user before bootstrapping launchd.
  run_as "$TV_SERVICE_USER" "$(host_path "$TV_HOME_LIB_DIR/hafa-tv-home")" validate || \
    fail "New TV service configuration failed validation." \
      "Run 'rollback --config $CONFIG_FILE' to restore the previous TV service (with no photos shown)."

  # 5. Re-check group membership and start new TV LaunchDaemon.
  verify_group_membership_exact
  local tv_plist
  tv_plist="$(host_path "$LAUNCH_DAEMONS_DIR/$TV_HOME_PLIST_LABEL.plist")"
  [[ -f "$tv_plist" && ! -L "$tv_plist" ]] || \
    fail "TV service LaunchDaemon plist missing: $tv_plist" \
      "Run 'rollback --config $CONFIG_FILE' to restore the saved plist and service."

  "$LAUNCHCTL_CMD" bootstrap system "$tv_plist" || \
    fail "Failed bootstrapping $tv_plist." \
      "Run 'rollback --config $CONFIG_FILE' to restore the saved TV service."
  "$LAUNCHCTL_CMD" print "system/$TV_HOME_PLIST_LABEL" >/dev/null 2>&1 || \
    fail "TV service $TV_HOME_PLIST_LABEL did not appear loaded after bootstrap." \
      "Run 'rollback --config $CONFIG_FILE' to restore the saved TV service."

  write_atomic_file "$(state_file "switch-receipt.json")" "root" "wheel" "0600" \
    "$("$PYTHON3" -c 'import json,sys,time; print(json.dumps({"switched":True,"setId":sys.argv[1],"switchedAt":int(time.time())}, sort_keys=True, indent=2))' "$expected_set_id")"

  say "OK: switched $TV_HOME_PLIST_LABEL to publishedDir; old photos archived to $(host_path "$LEGACY_PHOTOS_ARCHIVE_DIR") and legacy photosDir is empty."
}

# ---------------------------------------------------------------------------
# Step: rollback
# ---------------------------------------------------------------------------
step_rollback() {
  say "== Step: rollback =="
  assert_no_symlinks "$ROLLBACK_BUNDLE_DIR" "dir"
  assert_no_symlinks "$TV_HOME_LIB_DIR" "dir"
  assert_no_symlinks "$TV_HOME_CONFIG" "file"
  assert_no_symlinks "$LEGACY_PHOTOS_DIR" "dir"
  assert_no_symlinks "$LAUNCH_DAEMONS_DIR" "dir"

  verify_rollback_bundle || \
    fail "No valid rollback bundle found at $(host_path "$ROLLBACK_BUNDLE_DIR")." \
      "Rollback requires the bundle saved during 'switch'."

  # Allow rollback if daemon is already stopped, or TV is off/on launcher. Refuse if watching an app.
  check_tv_safe_for_cutover 1

  # Invariant: rollback MUST NEVER restore old photos into photosDir; photosDir must be empty.
  if ! dir_is_empty "$(host_path "$LEGACY_PHOTOS_DIR")"; then
    fail "Refusing rollback while legacy photosDir is non-empty: $(host_path "$LEGACY_PHOTOS_DIR")" \
      "Move files out of photosDir to the archive first so rollback never exposes hidden photos."
  fi

  local bundle_full lib_full tv_plist
  bundle_full="$(host_path "$ROLLBACK_BUNDLE_DIR")"
  lib_full="$(host_path "$TV_HOME_LIB_DIR")"
  tv_plist="$(host_path "$LAUNCH_DAEMONS_DIR/$TV_HOME_PLIST_LABEL.plist")"

  if [[ "$DRY_RUN" -eq 1 ]]; then
    plan "Unload system/$TV_HOME_PLIST_LABEL and prove daemon, child and ports 8753/8754 are gone"
    plan "Confirm $(host_path "$LEGACY_PHOTOS_DIR") is empty (rolled-back TV shows no photos)"
    plan "Restore binary, assets, config.json and plist from $bundle_full -> $lib_full"
    plan "Validate restored config with $TV_SERVICE_USER $lib_full/hafa-tv-home validate"
    plan "Bootstrap system/$tv_plist and confirm running"
    return 0
  fi

  unload_and_prove_tv_stopped \
    "Stop remaining TV daemon/child/listeners (8753/8754), then rerun 'rollback --config $CONFIG_FILE'."

  # Restore binary atomically
  cp "$bundle_full/hafa-tv-home" "$lib_full/hafa-tv-home.tmp.$$"
  "$CHOWN_CMD" "${TV_SERVICE_USER}:staff" "$lib_full/hafa-tv-home.tmp.$$"
  chmod 0700 "$lib_full/hafa-tv-home.tmp.$$"
  mv "$lib_full/hafa-tv-home.tmp.$$" "$lib_full/hafa-tv-home"
  if [[ "$TEST_MODE" -eq 1 ]]; then
    "$CHOWN_CMD" "${TV_SERVICE_USER}:staff" "$lib_full/hafa-tv-home"
  fi

  # Restore assets atomically
  local tmp_assets="$lib_full/assets.rollback.$$"
  rm -rf "$tmp_assets"
  mkdir -p "$tmp_assets"
  chmod 0700 "$tmp_assets"
  local f base
  for f in "$bundle_full/assets/"*; do
    [[ -e "$f" ]] || continue
    base="$(basename "$f")"
    cp "$f" "$tmp_assets/$base"
    chmod 0600 "$tmp_assets/$base"
  done
  "$CHOWN_CMD" -R "${TV_SERVICE_USER}:staff" "$tmp_assets"
  rm -rf "$lib_full/assets"
  mv "$tmp_assets" "$lib_full/assets"
  if [[ "$TEST_MODE" -eq 1 ]]; then
    "$CHOWN_CMD" -R "${TV_SERVICE_USER}:staff" "$lib_full/assets"
  fi

  # Restore config.json (without publishedDir)
  cp "$bundle_full/config.json" "$(host_path "$TV_HOME_CONFIG").tmp.$$"
  "$CHOWN_CMD" "${TV_SERVICE_USER}:staff" "$(host_path "$TV_HOME_CONFIG").tmp.$$"
  chmod 0600 "$(host_path "$TV_HOME_CONFIG").tmp.$$"
  mv "$(host_path "$TV_HOME_CONFIG").tmp.$$" "$(host_path "$TV_HOME_CONFIG")"
  if [[ "$TEST_MODE" -eq 1 ]]; then
    "$CHOWN_CMD" "${TV_SERVICE_USER}:staff" "$(host_path "$TV_HOME_CONFIG")"
  fi

  # Restore LaunchDaemon plist if saved
  if [[ -f "$bundle_full/$TV_HOME_PLIST_LABEL.plist" ]]; then
    install_root_file "$bundle_full/$TV_HOME_PLIST_LABEL.plist" "$LAUNCH_DAEMONS_DIR/$TV_HOME_PLIST_LABEL.plist" "0644"
  fi

  # Re-confirm legacy photosDir is empty before starting the old host
  dir_is_empty "$(host_path "$LEGACY_PHOTOS_DIR")" || \
    fail "Legacy photosDir became non-empty during rollback." "Empty photosDir and rerun rollback."

  run_as "$TV_SERVICE_USER" "$lib_full/hafa-tv-home" validate || \
    fail "Restored TV service configuration failed validation." "Inspect $bundle_full and $(host_path "$TV_HOME_CONFIG")."

  "$LAUNCHCTL_CMD" bootstrap system "$tv_plist" || \
    fail "Failed bootstrapping restored TV service plist: $tv_plist" "Inspect launchd state and retry."
  "$LAUNCHCTL_CMD" print "system/$TV_HOME_PLIST_LABEL" >/dev/null 2>&1 || \
    fail "Restored TV service did not appear loaded after bootstrap." "Inspect launchd state."

  ensure_installer_state_dir
  write_atomic_file "$(state_file "switch-receipt.json")" "root" "wheel" "0600" \
    "$("$PYTHON3" -c 'import json,time; print(json.dumps({"switched":False,"rolledBackAt":int(time.time())}, sort_keys=True, indent=2))')"

  say "OK: rolled back $TV_HOME_PLIST_LABEL to the saved version with empty photosDir (shows no photos)."
}

# ---------------------------------------------------------------------------
# Step: uninstall
# ---------------------------------------------------------------------------
step_uninstall() {
  say "== Step: uninstall =="
  # Refuse to remove shared folders/group if TV service config still references publishedDir.
  local tv_cfg_full
  tv_cfg_full="$(host_path "$TV_HOME_CONFIG")"
  if [[ -f "$tv_cfg_full" && ! -L "$tv_cfg_full" ]]; then
    local uses_pub
    uses_pub="$("$PYTHON3" - "$tv_cfg_full" <<'PY' 2>/dev/null || echo no
import json, sys
cfg = json.load(open(sys.argv[1], "r", encoding="utf-8"))
print("yes" if cfg.get("publishedDir") else "no")
PY
    )"
    if [[ "$uses_pub" == "yes" ]]; then
      fail "TV service config still points to publishedDir ($tv_cfg_full)." \
        "Run 'rollback --config $CONFIG_FILE' first so the TV service stops depending on shared folders and $SHARED_GROUP."
    fi
  fi

  assert_no_symlinks "$CONTROL_CODE_DIR" "dir"
  assert_no_symlinks "$CONTROL_STAGING_DIR" "dir"
  assert_no_symlinks "$SHARED_ROOT_DIR" "dir"
  assert_no_symlinks "$CONTROL_STATE_DIR" "dir"
  assert_no_symlinks "$INSTALLER_STATE_DIR" "dir"
  assert_no_symlinks "$LAUNCH_DAEMONS_DIR/$CONTROL_PLIST_LABEL.plist" "file"

  if [[ "$DRY_RUN" -eq 1 ]]; then
    plan "Unload and remove $(host_path "$LAUNCH_DAEMONS_DIR/$CONTROL_PLIST_LABEL.plist")"
    plan "Remove control code $(host_path "$CONTROL_CODE_DIR")"
    plan "Remove staging folder $(host_path "$CONTROL_STAGING_DIR") if present"
    plan "Remove shared folders $(host_path "$SHARED_ROOT_DIR")"
    plan "Remove installer state $(host_path "$INSTALLER_STATE_DIR")"
    plan "Remove service user $CONTROL_USER and shared group $SHARED_GROUP (never $TV_SERVICE_USER)"
    if [[ "$REMOVE_PHOTO_DB" -eq 1 ]]; then
      plan "Remove photo database and control state $(host_path "$CONTROL_STATE_DIR") (--remove-photo-database requested)"
    else
      plan "Preserve photo database and control state $(host_path "$CONTROL_STATE_DIR")"
    fi
    plan "Preserve TV service files, archive and rollback bundle untouched"
    return 0
  fi

  if "$LAUNCHCTL_CMD" print "system/$CONTROL_PLIST_LABEL" >/dev/null 2>&1; then
    "$LAUNCHCTL_CMD" bootout "system/$CONTROL_PLIST_LABEL" || \
      fail "Failed unloading $CONTROL_PLIST_LABEL." "Unload manually and rerun uninstall."
  fi
  rm -f "$(host_path "$LAUNCH_DAEMONS_DIR/$CONTROL_PLIST_LABEL.plist")"
  rm -rf "$(host_path "$CONTROL_CODE_DIR")"
  rm -rf "$(host_path "$CONTROL_STAGING_DIR")"
  rm -rf "$(host_path "$SHARED_ROOT_DIR")"
  rm -rf "$(host_path "$INSTALLER_STATE_DIR")"

  if [[ "$REMOVE_PHOTO_DB" -eq 1 ]]; then
    rm -rf "$(host_path "$CONTROL_STATE_DIR")"
    say "Removed photo database and control state ($(host_path "$CONTROL_STATE_DIR")) as requested."
  else
    say "Preserved photo database and control state ($(host_path "$CONTROL_STATE_DIR")). Pass --remove-photo-database to remove it."
  fi

  if dscl_exists "/Users/$CONTROL_USER"; then
    "$DSCL_CMD" . -delete "/Users/$CONTROL_USER" || fail "Failed deleting user $CONTROL_USER." "Remove /Users/$CONTROL_USER and rerun uninstall."
  fi
  if dscl_exists "/Groups/$SHARED_GROUP"; then
    "$DSCL_CMD" . -delete "/Groups/$SHARED_GROUP" || fail "Failed deleting group $SHARED_GROUP." "Remove /Groups/$SHARED_GROUP and rerun uninstall."
  fi

  say "OK: uninstalled control service artifacts. TV service files and photo archive were not touched."
}

case "$STEP" in
  account) step_account ;;
  folders) step_folders ;;
  code) step_code ;;
  launchd) step_launchd ;;
  verify) step_verify ;;
  stage) step_stage ;;
  clean-staging) step_clean_staging ;;
  switch) step_switch ;;
  rollback) step_rollback ;;
  uninstall) step_uninstall ;;
esac
