import test, { describe } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const execFileAsync = promisify(execFile)
const REPO_DIR = resolve(new URL('../..', import.meta.url).pathname)
const INSTALLER = join(REPO_DIR, 'control/deploy/install-control.sh')
const PYTHON3_BIN = existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3'

// Minimal valid JPEG payloads (SOI + marker + EOI) for synthetic fixtures only.
function syntheticJpeg(tag) {
  const payload = Buffer.from(tag, 'utf8')
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xfe, 0x00, payload.length + 2]), payload, Buffer.from([0xff, 0xd9])])
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function snapshotTree(dir) {
  const out = {}
  function walk(cur, rel) {
    for (const name of readdirSync(cur).sort()) {
      const full = join(cur, name)
      const key = rel ? `${rel}/${name}` : name
      const st = lstatSync(full)
      if (st.isSymbolicLink()) {
        out[key] = { type: 'link' }
      } else if (st.isDirectory()) {
        out[key] = { type: 'dir', mode: st.mode & 0o7777 }
        walk(full, key)
      } else if (st.isFile()) {
        out[key] = { type: 'file', mode: st.mode & 0o7777, sha: sha256(readFileSync(full)) }
      }
    }
  }
  walk(dir, '')
  return out
}

function createHarness(t, opts = {}) {
  const base = mkdtempSync(join(tmpdir(), 'hafa-ctrl-install-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))

  const root = join(base, 'root')
  const binDir = join(base, 'fake-bin')
  const stateDir = join(base, 'fake-state')
  const buildDir = join(base, 'build')
  mkdirSync(root, { mode: 0o755 })
  mkdirSync(binDir, { mode: 0o755 })
  mkdirSync(stateDir, { mode: 0o700 })
  mkdirSync(buildDir, { mode: 0o755 })

  const ownersFile = join(stateDir, 'owners.json')
  const dsclFile = join(stateDir, 'dscl.json')
  const launchdFile = join(stateDir, 'launchd.json')
  const callsFile = join(stateDir, 'calls.log')
  const faultsFile = join(stateDir, 'faults.json')
  const runtimeFile = join(stateDir, 'runtime.json')

  const owners = {}
  const recordOwner = (absPath, owner, group) => {
    owners[resolve(absPath)] = { owner, group }
  }

  // Initial fake directory service with pre-existing TV service user `agent`.
  const dsclInit = {
    Users: {
      root: { UniqueID: '0', PrimaryGroupID: '0', UserShell: '/bin/sh', NFSHomeDirectory: '/var/root', Password: '*' },
      agent: { UniqueID: '501', PrimaryGroupID: '20', UserShell: '/bin/zsh', NFSHomeDirectory: '/Users/agent', Password: '*' },
      ...(opts.extraUsers || {})
    },
    Groups: {
      wheel: { PrimaryGroupID: '0', GroupMembership: ['root'] },
      staff: { PrimaryGroupID: '20', GroupMembership: ['agent'] },
      ...(opts.extraGroups || {})
    }
  }
  writeFileSync(dsclFile, JSON.stringify(dsclInit, null, 2))
  writeFileSync(launchdFile, JSON.stringify({
    loaded: { 'com.shimizu.hafa-tv-home': true }
  }, null, 2))
  writeFileSync(callsFile, '')
  writeFileSync(faultsFile, JSON.stringify({}, null, 2))
  writeFileSync(runtimeFile, JSON.stringify({
    tvStatus: 'paired=yes reachable=yes power=off app=off takeover=watching host=listening',
    tvValidateOk: true,
    pgrepRunning: false,
    lsofPorts: []
  }, null, 2))

  // Build synthetic TV service layout inside temporary root.
  const tvLib = join(root, 'Users/agent/.local/lib/hafa-tv-home')
  const tvAssets = join(tvLib, 'assets')
  const tvState = join(root, 'Users/agent/.local/share/hafa-tv-home')
  const tvPhotos = join(tvState, 'photos')
  const tvHidden = join(tvState, 'removed-photos')
  const launchDaemons = join(root, 'Library/LaunchDaemons')
  for (const d of [
    join(root, 'Users'), join(root, 'Users/agent'), join(root, 'Users/agent/.local'),
    join(root, 'Users/agent/.local/lib'), join(root, 'Users/agent/.local/share'),
    join(root, 'Library'), join(root, 'Library/Application Support'),
    launchDaemons, join(root, 'usr'), join(root, 'usr/local'), join(root, 'usr/local/lib'),
    join(root, 'var'), join(root, 'var/db')
  ]) {
    mkdirSync(d, { recursive: true, mode: 0o755 })
    recordOwner(d, 'root', 'wheel')
  }
  recordOwner(join(root, 'Users/agent'), 'agent', 'staff')
  recordOwner(join(root, 'Users/agent/.local'), 'agent', 'staff')
  recordOwner(join(root, 'Users/agent/.local/lib'), 'agent', 'staff')
  recordOwner(join(root, 'Users/agent/.local/share'), 'agent', 'staff')

  for (const d of [tvLib, tvAssets, tvState, tvPhotos, tvHidden]) {
    mkdirSync(d, { recursive: true, mode: 0o700 })
    chmodSync(d, 0o700)
    recordOwner(d, 'agent', 'staff')
  }

  // Synthetic TV binary (version 1) that reads runtimeFile for status/validate.
  const tvBinScript = (version) => `#!/usr/bin/env python3
import json, os, sys
calls = os.environ["FAKE_CALLS_FILE"]
rt_path = os.environ["FAKE_RUNTIME_FILE"]
with open(calls, "a", encoding="utf-8") as fh:
    fh.write("hafa-tv-home(${version}) " + " ".join(sys.argv[1:]) + "\\n")
rt = json.load(open(rt_path, "r", encoding="utf-8"))
cmd = sys.argv[1] if len(sys.argv) > 1 else ""
if cmd == "status":
    print(rt["tvStatus"])
    sys.exit(0)
if cmd == "validate":
    cfg_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.json")
    cfg = json.load(open(cfg_path, "r", encoding="utf-8"))
    if not rt.get("tvValidateOk", True):
        print("validate failed", file=sys.stderr)
        sys.exit(1)
    print("Configuration valid.")
    sys.exit(0)
sys.exit(1)
`
  const tvBinPath = join(tvLib, 'hafa-tv-home')
  writeFileSync(tvBinPath, tvBinScript('v1'))
  chmodSync(tvBinPath, 0o700)
  recordOwner(tvBinPath, 'agent', 'staff')

  const tvAssetPath = join(tvAssets, 'favorites-operator.mjs')
  writeFileSync(tvAssetPath, '// synthetic v1 asset\n')
  chmodSync(tvAssetPath, 0o600)
  recordOwner(tvAssetPath, 'agent', 'staff')

  const tvConfigPath = join(tvLib, 'config.json')
  writeFileSync(tvConfigPath, JSON.stringify({
    hostname: 'launcher.example.test',
    localAddress: '192.0.2.10',
    certificate: join(tvState, 'acme/launcher.crt'),
    key: join(tvState, 'acme/launcher.key'),
    jellyfinServer: '192.0.2.10',
    reviewFile: join(tvState, 'review.txt'),
    stateDir: tvState,
    photosDir: tvPhotos
  }, null, 2))
  chmodSync(tvConfigPath, 0o600)
  recordOwner(tvConfigPath, 'agent', 'staff')

  const pairingPath = join(tvState, 'Pairing.json')
  writeFileSync(pairingPath, '{"token":"synthetic-secret"}\n')
  chmodSync(pairingPath, 0o600)
  recordOwner(pairingPath, 'agent', 'staff')

  const tvPlistPath = join(launchDaemons, 'com.shimizu.hafa-tv-home.plist')
  writeFileSync(tvPlistPath, '<?xml version="1.0"?><plist version="1.0"><dict><key>Label</key><string>com.shimizu.hafa-tv-home</string></dict></plist>\n')
  chmodSync(tvPlistPath, 0o644)
  recordOwner(tvPlistPath, 'root', 'wheel')

  // Synthetic shown & hidden photos
  const shownPhotos = {
    '0000000000000001.jpg': syntheticJpeg('shown-one'),
    '0000000000000002.jpg': syntheticJpeg('shown-two'),
    '0000000000000003.jpg': syntheticJpeg('shown-three')
  }
  const hiddenPhotos = {
    '000000000000000a.jpg': syntheticJpeg('hidden-one'),
    '000000000000000b.jpg': syntheticJpeg('hidden-two')
  }
  for (const [name, buf] of Object.entries(shownPhotos)) {
    const p = join(tvPhotos, name)
    writeFileSync(p, buf)
    chmodSync(p, 0o600)
    recordOwner(p, 'agent', 'staff')
  }
  for (const [name, buf] of Object.entries(hiddenPhotos)) {
    const p = join(tvHidden, name)
    writeFileSync(p, buf)
    chmodSync(p, 0o600)
    recordOwner(p, 'agent', 'staff')
  }

  // Synthetic pre-built binaries outside HAFA_ROOT
  const converterBin = join(buildDir, 'hafa-photo-convert')
  writeFileSync(converterBin, '#!/bin/sh\nexit 0\n')
  chmodSync(converterBin, 0o755)
  const newTvBin = join(buildDir, 'hafa-tv-home')
  writeFileSync(newTvBin, tvBinScript('v2'))
  chmodSync(newTvBin, 0o755)

  writeFileSync(ownersFile, JSON.stringify(owners, null, 2))

  // Helper to create executable fake commands in binDir
  const makeFake = (name, body) => {
    const p = join(binDir, name)
    writeFileSync(p, body)
    chmodSync(p, 0o755)
    return p
  }

  // Fake chown: records logical owner:group in ownersFile and logs call.
  const fakeChown = makeFake('chown', `#!/usr/bin/env python3
import json, os, sys
calls = os.environ["FAKE_CALLS_FILE"]
owners_file = os.environ["FAKE_OWNERS_FILE"]
faults = json.load(open(os.environ["FAKE_FAULTS_FILE"], "r", encoding="utf-8"))
with open(calls, "a", encoding="utf-8") as fh:
    fh.write("chown " + " ".join(sys.argv[1:]) + "\\n")

args = sys.argv[1:]
recursive = False
if args and args[0] == "-R":
    recursive = True
    args = args[1:]
spec = args[0]
paths = args[1:]
if ":" in spec:
    owner, group = spec.split(":", 1)
else:
    owner, group = spec, ""

fail_match = faults.get("chown_fail_substr")
if fail_match and any(fail_match in p for p in paths):
    sys.exit(1)

owners = json.load(open(owners_file, "r", encoding="utf-8")) if os.path.exists(owners_file) else {}
def set_one(p):
    norm = os.path.normpath(p)
    prev = owners.get(norm, {"owner": "root", "group": "wheel"})
    owners[norm] = {"owner": owner or prev["owner"], "group": group or prev["group"]}

for p in paths:
    set_one(p)
    if recursive and os.path.isdir(p) and not os.path.islink(p):
        for r, dirs, files in os.walk(p):
            for name in dirs + files:
                set_one(os.path.join(r, name))

with open(owners_file, "w", encoding="utf-8") as fh:
    json.dump(owners, fh, indent=2, sort_keys=True)
`)

  // Fake dscl: manages Users and Groups JSON DB and logs calls.
  const fakeDscl = makeFake('dscl', `#!/usr/bin/env python3
import json, os, sys
calls = os.environ["FAKE_CALLS_FILE"]
db_file = os.environ["FAKE_DSCL_FILE"]
faults = json.load(open(os.environ["FAKE_FAULTS_FILE"], "r", encoding="utf-8"))
with open(calls, "a", encoding="utf-8") as fh:
    fh.write("dscl " + " ".join(sys.argv[1:]) + "\\n")

args = sys.argv[1:]
if len(args) < 2 or args[0] != ".":
    sys.exit(2)
op = args[1]
db = json.load(open(db_file, "r", encoding="utf-8"))

if op == "-create":
    path = args[2]
    _, kind, name = path.split("/", 2)
    key = args[3] if len(args) >= 4 else None
    val = args[4] if len(args) >= 5 else None
    if key is not None and faults.get("dscl_fail_on") == key:
        sys.exit(1)
    db.setdefault(kind, {}).setdefault(name, {})
    if key is not None:
        db[kind][name][key] = val
    json.dump(db, open(db_file, "w", encoding="utf-8"), indent=2, sort_keys=True)
    sys.exit(0)

if op == "-delete":
    path = args[2]
    _, kind, name = path.split("/", 2)
    db.get(kind, {}).pop(name, None)
    json.dump(db, open(db_file, "w", encoding="utf-8"), indent=2, sort_keys=True)
    sys.exit(0)

if op == "-list":
    path = args[2]
    attr = args[3]
    kind = path.lstrip("/")
    for name, rec in sorted(db.get(kind, {}).items()):
        if attr in rec and rec[attr] is not None:
            print(f"{name} {rec[attr]}")
    sys.exit(0)

if op == "-read":
    path = args[2]
    parts = [p for p in path.split("/") if p]
    if len(parts) != 2:
        sys.exit(1)
    kind, name = parts
    rec = db.get(kind, {}).get(name)
    if rec is None:
        sys.exit(1)
    if len(args) == 3:
        for k, v in sorted(rec.items()):
            if isinstance(v, list):
                print(f"{k}: " + " ".join(v))
            else:
                print(f"{k}: {v}")
        sys.exit(0)
    key = args[3]
    if key not in rec:
        sys.exit(1)
    v = rec[key]
    if isinstance(v, list):
        print(f"{key}: " + " ".join(v))
    else:
        print(f"{key}: {v}")
    sys.exit(0)

sys.exit(2)
`)

  // Fake dseditgroup: edits and checks GroupMembership in dscl DB.
  const fakeDseditgroup = makeFake('dseditgroup', `#!/usr/bin/env python3
import json, os, sys
calls = os.environ["FAKE_CALLS_FILE"]
db_file = os.environ["FAKE_DSCL_FILE"]
faults = json.load(open(os.environ["FAKE_FAULTS_FILE"], "r", encoding="utf-8"))
with open(calls, "a", encoding="utf-8") as fh:
    fh.write("dseditgroup " + " ".join(sys.argv[1:]) + "\\n")

args = sys.argv[1:]
db = json.load(open(db_file, "r", encoding="utf-8"))

if args[:2] == ["-o", "checkmember"] and args[2] == "-m":
    member, group = args[3], args[4]
    rec = db.get("Groups", {}).get(group)
    if not rec:
        sys.exit(64)
    members = rec.get("GroupMembership", [])
    if member in members:
        print(f"yes {member} is a member of {group}")
        sys.exit(0)
    print(f"no {member} is NOT a member of {group}")
    sys.exit(1)

if args[:2] == ["-o", "edit"] and args[2] == "-a" and args[4] == "-t" and args[5] == "user":
    member, group = args[3], args[6]
    if faults.get("dseditgroup_fail"):
        sys.exit(1)
    rec = db.get("Groups", {}).get(group)
    if not rec:
        sys.exit(64)
    members = rec.setdefault("GroupMembership", [])
    if member not in members:
        members.append(member)
    json.dump(db, open(db_file, "w", encoding="utf-8"), indent=2, sort_keys=True)
    sys.exit(0)

sys.exit(2)
`)

  // Fake launchctl: tracks loaded jobs in launchdFile and logs calls.
  const fakeLaunchctl = makeFake('launchctl', `#!/usr/bin/env python3
import json, os, plistlib, sys
calls = os.environ["FAKE_CALLS_FILE"]
ld_file = os.environ["FAKE_LAUNCHD_FILE"]
faults = json.load(open(os.environ["FAKE_FAULTS_FILE"], "r", encoding="utf-8"))
with open(calls, "a", encoding="utf-8") as fh:
    fh.write("launchctl " + " ".join(sys.argv[1:]) + "\\n")

args = sys.argv[1:]
state = json.load(open(ld_file, "r", encoding="utf-8"))
loaded = state.setdefault("loaded", {})

if args[0] == "print":
    label = args[1].split("/", 1)[1]
    sys.exit(0 if loaded.get(label) else 113)

if args[0] == "bootout":
    label = args[1].split("/", 1)[1]
    if faults.get("launchctl_bootout_fail") == label:
        sys.exit(1)
    if not faults.get("launchctl_refuse_unload") == label:
        loaded.pop(label, None)
    json.dump(state, open(ld_file, "w", encoding="utf-8"), indent=2, sort_keys=True)
    sys.exit(0)

if args[0] == "bootstrap":
    plist_path = args[2]
    data = plistlib.load(open(plist_path, "rb"))
    label = data["Label"]
    if faults.get("launchctl_bootstrap_fail") == label:
        sys.exit(1)
    loaded[label] = True
    json.dump(state, open(ld_file, "w", encoding="utf-8"), indent=2, sort_keys=True)
    sys.exit(0)

sys.exit(2)
`)

  // Fake lsof & pgrep: read runtimeFile and log calls.
  const fakeLsof = makeFake('lsof', `#!/usr/bin/env python3
import json, os, sys
with open(os.environ["FAKE_CALLS_FILE"], "a", encoding="utf-8") as fh:
    fh.write("lsof " + " ".join(sys.argv[1:]) + "\\n")
rt = json.load(open(os.environ["FAKE_RUNTIME_FILE"], "r", encoding="utf-8"))
ports = [str(p) for p in rt.get("lsofPorts", [])]
joined = " ".join(sys.argv[1:])
for p in ports:
    if f"iTCP:{p}" in joined:
        print(f"node 99999 agent 10u IPv4 TCP *:{p} (LISTEN)")
        sys.exit(0)
sys.exit(1)
`)

  const fakePgrep = makeFake('pgrep', `#!/usr/bin/env python3
import json, os, sys
with open(os.environ["FAKE_CALLS_FILE"], "a", encoding="utf-8") as fh:
    fh.write("pgrep " + " ".join(sys.argv[1:]) + "\\n")
rt = json.load(open(os.environ["FAKE_RUNTIME_FILE"], "r", encoding="utf-8"))
if rt.get("pgrepRunning"):
    print("99998")
    sys.exit(0)
sys.exit(1)
`)

  // Fake node wrapper: intercepts `cli.mjs import ...` to perform a realistic synthetic
  // hidden-first import and shared-contract publish so staging/hash verification is end-to-end.
  const fakeNode = makeFake('fake-node', `#!/usr/bin/env python3
import hashlib, json, os, subprocess, sys
with open(os.environ["FAKE_CALLS_FILE"], "a", encoding="utf-8") as fh:
    fh.write("node " + " ".join(sys.argv[1:]) + "\\n")
faults = json.load(open(os.environ["FAKE_FAULTS_FILE"], "r", encoding="utf-8"))

if len(sys.argv) >= 3 and sys.argv[2] == "import":
    if faults.get("import_fail"):
        print("synthetic import failure", file=sys.stderr)
        sys.exit(1)
    args = sys.argv[3:]
    opts = {}
    i = 0
    while i < len(args):
        opts[args[i]] = args[i + 1]
        i += 2
    shown_dir = opts["--shown"]
    hidden_dir = opts["--hidden"]
    expect_file = opts["--expect-hidden"]
    pub_dir = os.environ["HAFA_CONTROL_PUBLISHED"]
    pub_photos = os.path.join(pub_dir, "photos")
    state_dir = os.environ["HAFA_CONTROL_STATE"]

    # Touch control.sqlite with 0600 owned by _hafacontrol
    db_path = os.path.join(state_dir, "control.sqlite")
    open(db_path, "wb").write(b"synthetic-sqlite")
    os.chmod(db_path, 0o600)
    subprocess.check_call([os.environ["HAFA_CHOWN_CMD"], "_hafacontrol:_hafashare", db_path])

    expected_hidden = [l.strip() for l in open(expect_file, "r", encoding="utf-8").read().splitlines() if l.strip()]
    actual_hidden = sorted(os.listdir(hidden_dir))
    for name in expected_hidden:
        if name not in actual_hidden:
            print(f"missing expected hidden file: {name}", file=sys.stderr)
            sys.exit(1)

    hidden_hashes = set()
    for name in actual_hidden:
        data = open(os.path.join(hidden_dir, name), "rb").read()
        hidden_hashes.add(hashlib.sha256(data).hexdigest())

    # Clear old published JPEGs and publish shown photos not in hidden
    for name in os.listdir(pub_photos):
        os.unlink(os.path.join(pub_photos, name))

    ids = []
    pub_hashes = {}
    seen = set()
    for idx, name in enumerate(sorted(os.listdir(shown_dir)), start=1):
        data = open(os.path.join(shown_dir, name), "rb").read()
        digest = hashlib.sha256(data).hexdigest()
        if digest in hidden_hashes or digest in seen:
            continue
        seen.add(digest)
        pid = hashlib.sha256(("id:" + name + ":" + digest).encode("utf-8")).hexdigest()[:32]
        dst = os.path.join(pub_photos, pid + ".jpg")
        open(dst, "wb").write(data)
        os.chmod(dst, 0o640)
        subprocess.check_call([os.environ["HAFA_CHOWN_CMD"], "_hafacontrol:_hafashare", dst])
        ids.append(pid)
        pub_hashes[pid] = digest

    manifest = json.dumps({"v": 1, "revision": 1, "photos": ids}).encode("utf-8")
    mpath = os.path.join(pub_dir, "manifest.json")
    open(mpath, "wb").write(manifest)
    os.chmod(mpath, 0o640)
    subprocess.check_call([os.environ["HAFA_CHOWN_CMD"], "_hafacontrol:_hafashare", mpath])
    print(json.dumps({
        "shownCount": len(ids),
        "hiddenCount": len(actual_hidden),
        "publishedCount": len(ids),
        "publishedHashes": pub_hashes
    }))
    sys.exit(0)

os.execv(sys.argv[0], sys.argv)
`)

  // Fake run-as: enforces genuine POSIX owner/group/other permission checks against
  // real chmod modes + fake chown ledger + fake dscl group memberships for isolation probes,
  // and executes commands while recording every call.
  const fakeRunAs = makeFake('run-as', `#!/usr/bin/env python3
import json, os, stat, subprocess, sys

calls = os.environ["FAKE_CALLS_FILE"]
owners_file = os.environ["FAKE_OWNERS_FILE"]
dscl_file = os.environ["FAKE_DSCL_FILE"]
hafa_root = os.environ["HAFA_ROOT"]

user = sys.argv[1]
cmd = sys.argv[2:]
with open(calls, "a", encoding="utf-8") as fh:
    fh.write(f"run-as {user} " + " ".join(cmd) + "\\n")

# Permission probe invoked by verify: run_as <user> python3 - <target>
if len(cmd) == 3 and cmd[1] == "-" and cmd[2].startswith(hafa_root):
    target = os.path.normpath(cmd[2])
    owners = json.load(open(owners_file, "r", encoding="utf-8"))
    db = json.load(open(dscl_file, "r", encoding="utf-8"))

    # Determine all groups this user belongs to (primary + GroupMembership).
    user_rec = db.get("Users", {}).get(user, {})
    user_pgid = user_rec.get("PrimaryGroupID")
    user_groups = set()
    for gname, grec in db.get("Groups", {}).items():
        if grec.get("PrimaryGroupID") == user_pgid or user in grec.get("GroupMembership", []):
            user_groups.add(gname)

    def can_access(path, need_read, need_exec):
        st = os.lstat(path)
        mode = st.st_mode & 0o7777
        entry = owners.get(os.path.normpath(path), {"owner": "root", "group": "wheel"})
        if user == "root":
            return True
        if user == entry["owner"]:
            bits = (mode >> 6) & 7
        elif entry["group"] in user_groups:
            bits = (mode >> 3) & 7
        else:
            bits = mode & 7
        if need_read and not (bits & 4):
            return False
        if need_exec and not (bits & 1):
            return False
        return True

    # Walk every directory component from HAFA_ROOT to target.
    rel = os.path.relpath(target, hafa_root)
    parts = [] if rel == "." else rel.split(os.sep)
    cur = hafa_root
    for i, part in enumerate(parts):
        cur = os.path.join(cur, part)
        if not os.path.exists(cur):
            sys.exit(2)
        is_last = (i == len(parts) - 1)
        if not is_last:
            if not can_access(cur, False, True):
                sys.exit(13)
        else:
            is_dir = os.path.isdir(cur)
            if not can_access(cur, True, is_dir):
                sys.exit(13)
    sys.exit(0)

env = os.environ.copy()
env["FAKE_RUN_AS_USER"] = user
res = subprocess.run(cmd, env=env)
sys.exit(res.returncode)
`)

  // Private config file outside the repository (mode 0600).
  const configPath = join(base, 'private-control.env')
  const writeConfig = (overrides = {}) => {
    const cfg = {
      CONTROL_HOST: 'control.example.test',
      CONTROL_PORT: '8755',
      CONTROL_INTERFACE: 'en0',
      TV_SERVICE_USER: 'agent',
      CONTROL_USER: '_hafacontrol',
      SHARED_GROUP: '_hafashare',
      CONTROL_UID: 'auto',
      SHARED_GID: 'auto',
      NODE_BIN: fakeNode,
      CONTROL_CODE_DIR: '/usr/local/lib/hafa-control',
      CONTROL_STATE_DIR: '/Library/Application Support/HafaControl',
      CONTROL_STAGING_DIR: '/Library/Application Support/HafaControl-staging',
      SHARED_ROOT_DIR: '/Library/Application Support/HafaTVShared',
      LAUNCH_DAEMONS_DIR: '/Library/LaunchDaemons',
      INSTALLER_STATE_DIR: '/var/db/hafa-control-install',
      TV_HOME_LIB_DIR: '/Users/agent/.local/lib/hafa-tv-home',
      TV_HOME_STATE_DIR: '/Users/agent/.local/share/hafa-tv-home',
      TV_HOME_CONFIG: '/Users/agent/.local/lib/hafa-tv-home/config.json',
      TV_HOME_PLIST_LABEL: 'com.shimizu.hafa-tv-home',
      CONTROL_PLIST_LABEL: 'com.shimizu.hafa-control',
      LEGACY_PHOTOS_DIR: '/Users/agent/.local/share/hafa-tv-home/photos',
      LEGACY_HIDDEN_DIR: '/Users/agent/.local/share/hafa-tv-home/removed-photos',
      LEGACY_PHOTOS_ARCHIVE_DIR: '/Users/agent/.local/share/hafa-tv-home/cutover-photos-archive',
      ROLLBACK_BUNDLE_DIR: '/Users/agent/.local/share/hafa-tv-home/cutover-rollback-bundle',
      CONVERTER_BIN: converterBin,
      NEW_TV_HOME_BIN: newTvBin,
      ...overrides
    }
    const text = Object.entries(cfg).map(([k, v]) => `${k}=${v}`).join('\n') + '\n'
    writeFileSync(configPath, text)
    chmodSync(configPath, 0o600)
  }
  writeConfig(opts.configOverrides)

  const baseEnv = () => ({
    PATH: `${binDir}:/usr/bin:/bin`,
    HOME: base,
    PYTHON3_BIN,
    HAFA_TEST_MODE: '1',
    HAFA_ROOT: root,
    HAFA_DSCL_CMD: fakeDscl,
    HAFA_DSEDITGROUP_CMD: fakeDseditgroup,
    HAFA_LAUNCHCTL_CMD: fakeLaunchctl,
    HAFA_LSOF_CMD: fakeLsof,
    HAFA_CHOWN_CMD: fakeChown,
    HAFA_PGREP_CMD: fakePgrep,
    HAFA_RUN_AS_CMD: fakeRunAs,
    HAFA_FAKE_OWNERS_FILE: ownersFile,
    HAFA_STOP_TIMEOUT: '0',
    FAKE_CALLS_FILE: callsFile,
    FAKE_OWNERS_FILE: ownersFile,
    FAKE_DSCL_FILE: dsclFile,
    FAKE_LAUNCHD_FILE: launchdFile,
    FAKE_FAULTS_FILE: faultsFile,
    FAKE_RUNTIME_FILE: runtimeFile
  })

  async function run(step, extraArgs = [], { expectFail = false, env = {} } = {}) {
    try {
      const { stdout, stderr } = await execFileAsync('/bin/bash', [INSTALLER, step, '--config', configPath, ...extraArgs], {
        env: { ...baseEnv(), ...env },
        encoding: 'utf8'
      })
      if (expectFail) assert.fail(`Expected step '${step}' to fail, but it succeeded:\n${stdout}`)
      return { status: 0, stdout, stderr }
    } catch (error) {
      if (!expectFail) {
        assert.fail(`Step '${step}' failed unexpectedly (exit ${error.code}):\nSTDOUT:\n${error.stdout}\nSTDERR:\n${error.stderr}`)
      }
      return {
        status: error.code ?? 1,
        stdout: String(error.stdout || ''),
        stderr: String(error.stderr || '')
      }
    }
  }

  function setRuntime(patch) {
    const cur = JSON.parse(readFileSync(runtimeFile, 'utf8'))
    writeFileSync(runtimeFile, JSON.stringify({ ...cur, ...patch }, null, 2))
  }

  function setFaults(patch) {
    writeFileSync(faultsFile, JSON.stringify(patch, null, 2))
  }

  function installSyntheticPem() {
    const pemPath = join(root, 'Library/Application Support/HafaTVShared/control-tls/identity.pem')
    writeFileSync(pemPath, '-----BEGIN CERTIFICATE-----\nsynthetic\n-----END CERTIFICATE-----\n-----BEGIN PRIVATE KEY-----\nsynthetic\n-----END PRIVATE KEY-----\n')
    chmodSync(pemPath, 0o640)
    const cur = JSON.parse(readFileSync(ownersFile, 'utf8'))
    cur[resolve(pemPath)] = { owner: 'agent', group: '_hafashare' }
    writeFileSync(ownersFile, JSON.stringify(cur, null, 2))
    return pemPath
  }

  const readJson = p => JSON.parse(readFileSync(p, 'utf8'))
  const readCalls = () => readFileSync(callsFile, 'utf8')
  const clearCalls = () => writeFileSync(callsFile, '')

  return {
    base, root, binDir, configPath, writeConfig, run, baseEnv,
    setRuntime, setFaults, installSyntheticPem,
    ownersFile, dsclFile, launchdFile, callsFile,
    tvLib, tvAssets, tvState, tvPhotos, tvHidden, tvConfigPath, pairingPath, tvPlistPath,
    readJson, readCalls, clearCalls, shownPhotos, hiddenPhotos
  }
}

describe('control installer', { concurrency: 6 }, () => {
test('safety guards refuse live root without root, HAFA_TEST_MODE on /, real system binaries, and unsafe configs', async t => {
  const h = createHarness(t)

  // 1. Live root (HAFA_ROOT unset) refuses non-root execution (only when running non-root).
  if (process.getuid && process.getuid() !== 0) {
    const r = await h.run('account', ['--dry-run'], {
      expectFail: true,
      env: { HAFA_ROOT: '/', HAFA_TEST_MODE: '0' }
    })
    assert.match(r.stderr, /require root/i)
  }

  // 2. HAFA_TEST_MODE=1 with HAFA_ROOT=/ refuses immediately.
  const r2 = await h.run('account', ['--dry-run'], {
    expectFail: true,
    env: { HAFA_ROOT: '/', HAFA_TEST_MODE: '1' }
  })
  assert.match(r2.stderr, /HAFA_TEST_MODE=1 requires a temporary HAFA_ROOT/)

  // 3. Real system binary (e.g. /usr/bin/chown or /bin/ls) in test mode is refused.
  const realBin = existsSync('/usr/sbin/chown') ? '/usr/sbin/chown' : '/bin/chown'
  const r3 = await h.run('account', ['--dry-run'], {
    expectFail: true,
    env: { HAFA_CHOWN_CMD: realBin }
  })
  assert.match(r3.stderr, /refuses real system binary/i)

  // 4. Config file inside repo is refused.
  const inRepoCfg = join(REPO_DIR, 'control/deploy/config.example.env')
  let inRepoErr = ''
  try {
    await execFileAsync('/bin/bash', [INSTALLER, 'account', '--config', inRepoCfg, '--dry-run'], {
      env: h.baseEnv(),
      encoding: 'utf8'
    })
    assert.fail('expected in-repo config to be refused')
  } catch (error) {
    inRepoErr = String(error.stderr || '')
  }
  assert.match(inRepoErr, /outside the repository/i)

  // 5. Config file with loose permissions (0644) is refused.
  chmodSync(h.configPath, 0o644)
  const r5 = await h.run('account', ['--dry-run'], { expectFail: true })
  assert.match(r5.stderr, /mode 0600/)
  chmodSync(h.configPath, 0o600)
})

test('dry-run prints exact plan and changes nothing at every step', async t => {
  const h = createHarness(t)

  const checkDryRunNoMutation = async (step, extraArgs = []) => {
    const beforeTree = snapshotTree(h.root)
    const beforeDscl = readFileSync(h.dsclFile, 'utf8')
    const beforeLaunchd = readFileSync(h.launchdFile, 'utf8')
    const beforeOwners = readFileSync(h.ownersFile, 'utf8')

    const res = await h.run(step, [...extraArgs, '--dry-run'])
    assert.match(res.stdout, /\[dry-run\]/, `${step} --dry-run must print plan`)

    assert.deepEqual(snapshotTree(h.root), beforeTree, `${step} --dry-run must not mutate filesystem`)
    assert.equal(readFileSync(h.dsclFile, 'utf8'), beforeDscl, `${step} --dry-run must not mutate dscl`)
    assert.equal(readFileSync(h.launchdFile, 'utf8'), beforeLaunchd, `${step} --dry-run must not mutate launchd`)
    assert.equal(readFileSync(h.ownersFile, 'utf8'), beforeOwners, `${step} --dry-run must not mutate ownership`)
  }

  await checkDryRunNoMutation('account')
  await h.run('account')

  await checkDryRunNoMutation('folders')
  await h.run('folders')

  await checkDryRunNoMutation('code')
  await h.run('code')

  h.installSyntheticPem()
  await checkDryRunNoMutation('verify')

  await checkDryRunNoMutation('launchd', ['--mode', 'private'])
  await h.run('launchd', ['--mode', 'private'])

  await checkDryRunNoMutation('stage')
  await h.run('stage')

  await checkDryRunNoMutation('clean-staging')
  await h.run('clean-staging')

  await checkDryRunNoMutation('switch')
  await h.run('switch')

  await checkDryRunNoMutation('launchd', ['--mode', 'network'])
  await checkDryRunNoMutation('rollback')
  await h.run('rollback')

  await checkDryRunNoMutation('uninstall')
  await checkDryRunNoMutation('uninstall', ['--remove-photo-database'])
})

test('full cutover flow: every step runs twice idempotently, rollback shows no photos, re-switch and network mode succeed', async t => {
  const h = createHarness(t)

  // Every step run twice
  await h.run('account')
  await h.run('account')
  const dscl = h.readJson(h.dsclFile)
  assert.equal(dscl.Users._hafacontrol.UserShell, '/usr/bin/false')
  assert.equal(dscl.Users._hafacontrol.NFSHomeDirectory, '/var/empty')
  assert.equal(dscl.Users._hafacontrol.Password, '*')
  assert.equal(dscl.Users._hafacontrol.IsHidden, '1')
  assert.deepEqual([...dscl.Groups._hafashare.GroupMembership].sort(), ['_hafacontrol', 'agent'])

  await h.run('folders')
  await h.run('folders')

  await h.run('code')
  await h.run('code')
  const privPlist = readFileSync(join(h.root, 'usr/local/lib/hafa-control/com.shimizu.hafa-control.private.plist'), 'utf8')
  const netPlist = readFileSync(join(h.root, 'usr/local/lib/hafa-control/com.shimizu.hafa-control.network.plist'), 'utf8')
  assert.match(privPlist, /<string>--private<\/string>/)
  assert.doesNotMatch(netPlist, /<string>--private<\/string>/)
  assert.match(netPlist, /<key>KeepAlive<\/key>\s*<true\/>/)
  assert.match(netPlist, /<key>Umask<\/key>\s*<integer>63<\/integer>/)

  h.installSyntheticPem()
  await h.run('verify')
  await h.run('verify')

  await h.run('launchd', ['--mode', 'private'])
  await h.run('launchd', ['--mode', 'private'])
  assert.equal(h.readJson(h.launchdFile).loaded['com.shimizu.hafa-control'], true)

  await h.run('stage')
  await h.run('stage')
  const manifest = JSON.parse(readFileSync(join(h.root, 'Library/Application Support/HafaTVShared/published/manifest.json'), 'utf8'))
  assert.equal(manifest.photos.length, 3)

  await h.run('clean-staging')
  await h.run('clean-staging')
  assert.equal(existsSync(join(h.root, 'Library/Application Support/HafaControl-staging')), false)

  // Switch (with TV on launcher)
  h.setRuntime({ tvStatus: 'paired=yes reachable=yes power=on app=launcher takeover=watching host=listening' })
  await h.run('switch')
  // Confirm legacy photosDir is completely empty and archive has the 3 old photos
  assert.deepEqual(readdirSync(h.tvPhotos), [])
  assert.equal(readdirSync(join(h.tvState, 'cutover-photos-archive')).length, 3)
  const newCfg = JSON.parse(readFileSync(h.tvConfigPath, 'utf8'))
  assert.equal(newCfg.publishedDir, join(h.root, 'Library/Application Support/HafaTVShared/published'))
  assert.equal(newCfg.publishedOwner, '_hafacontrol')
  assert.equal(newCfg.sharedGroup, '_hafashare')
  assert.equal(newCfg.statusDir, join(h.root, 'Library/Application Support/HafaTVShared/status'))
  // Switch run a second time is idempotent
  await h.run('switch')

  // Rollback rehearsal: restores v1 binary and original config (without publishedDir), photosDir stays empty!
  const bundleBefore = readFileSync(join(h.tvState, 'cutover-rollback-bundle/bundle.json'), 'utf8')
  await h.run('rollback')
  await h.run('rollback')
  const rolledCfg = JSON.parse(readFileSync(h.tvConfigPath, 'utf8'))
  assert.equal(rolledCfg.publishedDir, undefined)
  assert.deepEqual(readdirSync(h.tvPhotos), [], 'rolled-back host must find photosDir empty and show no photos')
  assert.match(readFileSync(join(h.tvLib, 'hafa-tv-home'), 'utf8'), /hafa-tv-home\(v1\)/)

  // Re-switch after rollback preserves original rollback bundle and brings publishedDir back live
  await h.run('switch')
  assert.equal(readFileSync(join(h.tvState, 'cutover-rollback-bundle/bundle.json'), 'utf8'), bundleBefore)
  assert.match(readFileSync(join(h.tvLib, 'hafa-tv-home'), 'utf8'), /hafa-tv-home\(v2\)/)
  assert.equal(JSON.parse(readFileSync(h.tvConfigPath, 'utf8')).publishedDir, join(h.root, 'Library/Application Support/HafaTVShared/published'))

  // Network mode now succeeds (and reruns idempotently)
  await h.run('launchd', ['--mode', 'network'])
  await h.run('launchd', ['--mode', 'network'])
  const activeCtrlPlist = readFileSync(join(h.root, 'Library/LaunchDaemons/com.shimizu.hafa-control.plist'), 'utf8')
  assert.doesNotMatch(activeCtrlPlist, /--private/)

  // Verify fake commands were actually recorded (never real system binaries)
  const calls = h.readCalls()
  assert.match(calls, /^dscl /m)
  assert.match(calls, /^dseditgroup /m)
  assert.match(calls, /^launchctl /m)
  assert.match(calls, /^lsof /m)
  assert.match(calls, /^chown /m)
  assert.match(calls, /^hafa-tv-home\(v1\) status/m)
})

test('account handles taken numeric IDs and refuses existing account with different settings', async t => {
  // 1. Auto mode skips already-taken ID 350 and picks 351.
  const h1 = createHarness(t, {
    extraUsers: { _taken: { UniqueID: '350', PrimaryGroupID: '350', UserShell: '/usr/bin/false', NFSHomeDirectory: '/var/empty', Password: '*', IsHidden: '1' } },
    extraGroups: { _takeng: { PrimaryGroupID: '350', GroupMembership: [] } }
  })
  await h1.run('account')
  const db1 = h1.readJson(h1.dsclFile)
  assert.equal(db1.Users._hafacontrol.UniqueID, '351')
  assert.equal(db1.Groups._hafashare.PrimaryGroupID, '351')

  // 2. Explicit UID/GID already taken by another user/group is refused.
  const h2 = createHarness(t, {
    extraUsers: { _other: { UniqueID: '377', PrimaryGroupID: '20' } },
    extraGroups: { _otherg: { PrimaryGroupID: '378', GroupMembership: [] } },
    configOverrides: { CONTROL_UID: '377', SHARED_GID: '379' }
  })
  assert.match((await h2.run('account', [], { expectFail: true })).stderr, /377 is already taken/)
  h2.writeConfig({ CONTROL_UID: '379', SHARED_GID: '378' })
  assert.match((await h2.run('account', [], { expectFail: true })).stderr, /378 is already taken/)

  // 3. Account already exists with different UserShell (or IsHidden/NFSHomeDirectory/Password) is refused.
  const h3 = createHarness(t, {
    extraUsers: {
      _hafacontrol: {
        UniqueID: '360', PrimaryGroupID: '360',
        UserShell: '/bin/bash', NFSHomeDirectory: '/var/empty', Password: '*', IsHidden: '1'
      }
    },
    extraGroups: { _hafashare: { PrimaryGroupID: '360', GroupMembership: ['agent', '_hafacontrol'] } }
  })
  assert.match((await h3.run('account', [], { expectFail: true })).stderr, /different UserShell/)

  // 4. Existing shared group with an unexpected extra member is refused.
  const h4 = createHarness(t, {
    extraGroups: { _hafashare: { PrimaryGroupID: '360', GroupMembership: ['agent', 'stranger'] } }
  })
  assert.match((await h4.run('account', [], { expectFail: true })).stderr, /unexpected member.*stranger/)
})

test('verify catches isolation breaches, widened TV private data, wrong shared modes, and extra group members', async t => {
  const h = createHarness(t)
  await h.run('account')
  await h.run('folders')
  await h.run('code')
  h.installSyntheticPem()
  await h.run('verify')

  // Widened TV private state directory (0755 -> _hafacontrol can read Pairing.json!)
  chmodSync(h.tvState, 0o755)
  assert.match((await h.run('verify', [], { expectFail: true })).stderr, /Wrong mode|Isolation breach/)
  chmodSync(h.tvState, 0o700)

  // Widened control state directory (0755 -> agent can read HafaControl!)
  const ctrlState = join(h.root, 'Library/Application Support/HafaControl')
  chmodSync(ctrlState, 0o755)
  assert.match((await h.run('verify', [], { expectFail: true })).stderr, /Wrong mode|Isolation breach/)
  chmodSync(ctrlState, 0o700)

  // Broken shared access (published mode 0700 -> agent can't read)
  const pubDir = join(h.root, 'Library/Application Support/HafaTVShared/published')
  chmodSync(pubDir, 0o700)
  assert.match((await h.run('verify', [], { expectFail: true })).stderr, /Wrong mode|Shared access/)
  chmodSync(pubDir, 0o750)

  // Extra member added to _hafashare
  const db = h.readJson(h.dsclFile)
  db.Groups._hafashare.GroupMembership.push('stranger')
  writeFileSync(h.dsclFile, JSON.stringify(db, null, 2))
  assert.match((await h.run('verify', [], { expectFail: true })).stderr, /membership mismatch/)
})

test('symlink where a folder or file should be is refused without following it', async t => {
  const h = createHarness(t)
  await h.run('account')

  // 1. Symlink where HafaControl should be
  const decoy = join(h.base, 'decoy-dir')
  mkdirSync(decoy, { mode: 0o755 })
  const ctrlState = join(h.root, 'Library/Application Support/HafaControl')
  symlinkSync(decoy, ctrlState)
  assert.match((await h.run('folders', [], { expectFail: true })).stderr, /symlink/i)
  assert.equal(lstatSync(decoy).mode & 0o7777, 0o755, 'symlink target must not be modified')
  rmSync(ctrlState)

  await h.run('folders')
  await h.run('code')

  // 2. Symlink where published/ should be
  const pubDir = join(h.root, 'Library/Application Support/HafaTVShared/published')
  rmSync(pubDir, { recursive: true })
  symlinkSync(decoy, pubDir)
  assert.match((await h.run('verify', [], { expectFail: true })).stderr, /symlink/i)
  rmSync(pubDir)
  await h.run('folders')

  // 3. Symlink where HafaControl-staging should be
  await h.run('launchd', ['--mode', 'private'])
  const staging = join(h.root, 'Library/Application Support/HafaControl-staging')
  symlinkSync(decoy, staging)
  assert.match((await h.run('stage', [], { expectFail: true })).stderr, /symlink/i)
  assert.match((await h.run('clean-staging', [], { expectFail: true })).stderr, /symlink/i)
  assert.equal(existsSync(decoy), true, 'clean-staging must never follow or delete symlink target')
  rmSync(staging)

  // 4. Symlink inside LEGACY_PHOTOS_DIR is refused by stage
  const evilLink = join(h.tvPhotos, 'link.jpg')
  symlinkSync(h.pairingPath, evilLink)
  assert.match((await h.run('stage', [], { expectFail: true })).stderr, /Unsafe entry|symlink/i)
  rmSync(evilLink)
})

test('step ordering and TV-showing-app guards refuse unsafe transitions', async t => {
  const h = createHarness(t)

  // Out-of-order steps
  assert.match((await h.run('folders', [], { expectFail: true })).stderr, /does not exist|account/)
  await h.run('account')
  assert.match((await h.run('code', [], { expectFail: true })).stderr, /Missing expected dir|folders/)
  await h.run('folders')
  assert.match((await h.run('launchd', ['--mode', 'private'], { expectFail: true })).stderr, /Missing expected file|code/)
  await h.run('code')
  assert.match((await h.run('stage', [], { expectFail: true })).stderr, /plist not installed|launchd/)
  await h.run('launchd', ['--mode', 'private'])
  assert.match((await h.run('switch', [], { expectFail: true })).stderr, /No staging receipt/)
  await h.run('stage')

  // Refuses switch while staging folder still exists
  assert.match((await h.run('switch', [], { expectFail: true })).stderr, /clean-staging/)
  await h.run('clean-staging')

  // Refuses network mode before switch
  h.installSyntheticPem()
  assert.match((await h.run('launchd', ['--mode', 'network'], { expectFail: true })).stderr, /before 'switch'/)

  // Refuses switch when TV is showing any app or unknown screen
  for (const app of ['native', 'jellyfin', 'web', 'otherInput', 'home', 'bootHome', 'unknown', 'unreachable']) {
    h.setRuntime({ tvStatus: `paired=yes reachable=yes power=on app=${app} takeover=watching host=listening` })
    const r = await h.run('switch', [], { expectFail: true })
    assert.match(r.stderr, /Refusing to interrupt TV/, `switch must refuse when app=${app}`)
    assert.equal(h.readJson(h.launchdFile).loaded['com.shimizu.hafa-tv-home'], true, 'TV daemon must stay loaded')
    assert.equal(readdirSync(h.tvPhotos).length, 3, 'photos must remain untouched')
  }

  // Network mode also refuses if identity.pem is missing
  h.setRuntime({ tvStatus: 'paired=yes reachable=yes power=off app=off takeover=watching host=listening' })
  await h.run('switch')
  rmSync(join(h.root, 'Library/Application Support/HafaTVShared/control-tls/identity.pem'))
  assert.match((await h.run('launchd', ['--mode', 'network'], { expectFail: true })).stderr, /Missing control TLS certificate/)
})

test('switch refuses when old daemon, Node child, or ports 8753/8754 refuse to stop', async t => {
  await Promise.all([
    ['launchd job refuses unload', { faults: { launchctl_refuse_unload: 'com.shimizu.hafa-tv-home' } }],
    ['daemon or Node child still running', { runtime: { pgrepRunning: true } }],
    ['listener still on 8753', { runtime: { lsofPorts: [8753] } }],
    ['listener still on 8754', { runtime: { lsofPorts: [8754] } }]
  ].map(async ([label, patch]) => {
    const h = createHarness(t)
    await h.run('account')
    await h.run('folders')
    await h.run('code')
    await h.run('launchd', ['--mode', 'private'])
    await h.run('stage')
    await h.run('clean-staging')
    if (patch.faults) h.setFaults(patch.faults)
    if (patch.runtime) h.setRuntime(patch.runtime)

    const r = await h.run('switch', [], { expectFail: true })
    assert.match(r.stderr, /refused to stop cleanly/i, label)
    assert.match(r.stderr, /RECOVERY:/, label)
    // Photos must NOT have been archived and config.json must NOT have been changed!
    assert.equal(readdirSync(h.tvPhotos).length, 3, `${label}: photos must remain untouched`)
    assert.equal(JSON.parse(readFileSync(h.tvConfigPath, 'utf8')).publishedDir, undefined, `${label}: config untouched`)
  }))
})

test('switch refuses when photos change between staging and switching', async t => {
  const h = createHarness(t)
  await h.run('account')
  await h.run('folders')
  await h.run('code')
  await h.run('launchd', ['--mode', 'private'])
  await h.run('stage')
  await h.run('clean-staging')

  // Case 1: New photo added to shown folder after staging
  const extra = join(h.tvPhotos, '0000000000000099.jpg')
  writeFileSync(extra, syntheticJpeg('late-addition'))
  chmodSync(extra, 0o600)
  const r1 = await h.run('switch', [], { expectFail: true })
  assert.match(r1.stderr, /Photos changed between staging and switch/)
  assert.equal(h.readJson(h.launchdFile).loaded['com.shimizu.hafa-tv-home'], true, 'TV service was not stopped')

  // Case 2: Hidden folder changed after staging
  rmSync(extra)
  const extraHidden = join(h.tvHidden, '000000000000009c.jpg')
  writeFileSync(extraHidden, syntheticJpeg('late-hidden'))
  chmodSync(extraHidden, 0o600)
  const r2 = await h.run('switch', [], { expectFail: true })
  assert.match(r2.stderr, /Photos changed between staging and switch/)

  // Rerunning stage + clean-staging + switch resolves it cleanly
  await h.run('stage')
  await h.run('clean-staging')
  await h.run('switch')
  assert.deepEqual(readdirSync(h.tvPhotos), [])
})

test('each step failing halfway can be cleanly rerun and rolled back without exposing hidden photos', async t => {
  const h = createHarness(t)

  // 1. account fails halfway (after setting UniqueID, before UserShell) -> rerun completes cleanly
  h.setFaults({ dscl_fail_on: 'UserShell' })
  assert.match((await h.run('account', [], { expectFail: true })).stderr, /UserShell/)
  h.setFaults({})
  await h.run('account')
  assert.equal(h.readJson(h.dsclFile).Users._hafacontrol.UserShell, '/usr/bin/false')

  // 2. folders fails halfway -> rerun completes cleanly
  h.setFaults({ chown_fail_substr: 'status' })
  await h.run('folders', [], { expectFail: true })
  h.setFaults({})
  await h.run('folders')

  // 3. code fails halfway -> rerun completes cleanly
  h.setFaults({ chown_fail_substr: 'hafa-photo-convert' })
  await h.run('code', [], { expectFail: true })
  h.setFaults({})
  await h.run('code')

  // 4. launchd fails halfway (bootstrap fails) -> rerun completes cleanly
  h.setFaults({ launchctl_bootstrap_fail: 'com.shimizu.hafa-control' })
  await h.run('launchd', ['--mode', 'private'], { expectFail: true })
  h.setFaults({})
  await h.run('launchd', ['--mode', 'private'])

  // 5. stage fails halfway (import fails) -> TV untouched, rerun succeeds
  h.setFaults({ import_fail: true })
  assert.match((await h.run('stage', [], { expectFail: true })).stderr, /TV service is untouched/)
  assert.equal(readdirSync(h.tvPhotos).length, 3)
  h.setFaults({})
  await h.run('stage')
  await h.run('clean-staging')

  // 6. switch fails halfway (after archiving photos and installing new config, validate fails!)
  h.setRuntime({ tvValidateOk: false })
  const swFail = await h.run('switch', [], { expectFail: true })
  assert.match(swFail.stderr, /failed validation/)
  assert.match(swFail.stderr, /rollback/)
  // photosDir is ALREADY empty, so hidden photos can never become showable
  assert.deepEqual(readdirSync(h.tvPhotos), [])

  // Rollback recovers cleanly even though the daemon is currently stopped!
  h.setRuntime({ tvValidateOk: true })
  await h.run('rollback')
  assert.equal(h.readJson(h.launchdFile).loaded['com.shimizu.hafa-tv-home'], true)
  assert.equal(JSON.parse(readFileSync(h.tvConfigPath, 'utf8')).publishedDir, undefined)
  assert.deepEqual(readdirSync(h.tvPhotos), [], 'rollback shows no photos')

  // Then switch succeeds on rerun!
  await h.run('switch')
  assert.equal(JSON.parse(readFileSync(h.tvConfigPath, 'utf8')).publishedDir,
    join(h.root, 'Library/Application Support/HafaTVShared/published'))
})

test('rollback refuses if legacy photosDir is non-empty', async t => {
  const h = createHarness(t)
  await h.run('account')
  await h.run('folders')
  await h.run('code')
  await h.run('launchd', ['--mode', 'private'])
  await h.run('stage')
  await h.run('clean-staging')
  await h.run('switch')

  // Put a stray file back into photosDir -> rollback MUST refuse!
  writeFileSync(join(h.tvPhotos, 'stray.jpg'), syntheticJpeg('stray'))
  assert.match((await h.run('rollback', [], { expectFail: true })).stderr, /non-empty/)
})

test('uninstall refuses while TV uses publishedDir, preserves photo DB by default, removes it only when asked by name', async t => {
  const h = createHarness(t)
  await h.run('account')
  await h.run('folders')
  await h.run('code')
  h.installSyntheticPem()
  await h.run('launchd', ['--mode', 'private'])
  await h.run('stage')
  await h.run('clean-staging')
  await h.run('switch')

  // Refuses while TV service config still references publishedDir
  assert.match((await h.run('uninstall', [], { expectFail: true })).stderr, /publishedDir.*rollback/s)

  // After rollback, uninstall removes installer artifacts but PRESERVES photo database and TV files
  await h.run('rollback')
  await h.run('uninstall')

  assert.equal(existsSync(join(h.root, 'Library/LaunchDaemons/com.shimizu.hafa-control.plist')), false)
  assert.equal(existsSync(join(h.root, 'usr/local/lib/hafa-control')), false)
  assert.equal(existsSync(join(h.root, 'Library/Application Support/HafaTVShared')), false)
  assert.equal(existsSync(join(h.root, 'Library/Application Support/HafaControl/control.sqlite')), true, 'photo DB preserved by default')
  assert.equal(existsSync(h.pairingPath), true, 'TV pairing data untouched')
  assert.equal(existsSync(join(h.tvState, 'cutover-photos-archive')), true, 'photo archive untouched')
  const db = h.readJson(h.dsclFile)
  assert.equal(db.Users._hafacontrol, undefined)
  assert.equal(db.Groups._hafashare, undefined)
  assert.ok(db.Users.agent, 'TV service user agent is never removed')

  // Explicit --remove-photo-database removes HafaControl too, still leaving TV files intact
  await h.run('uninstall', ['--remove-photo-database'])
  assert.equal(existsSync(join(h.root, 'Library/Application Support/HafaControl')), false)
  assert.equal(existsSync(h.pairingPath), true)
  assert.equal(existsSync(join(h.tvState, 'cutover-photos-archive')), true)
})
})
