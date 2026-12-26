import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { can, earlierTv, familyRights, familyTv, rightNames, switches, withRight } from './public/rights.js'

const day = 86_400_000
export const token = () => randomBytes(32).toString('base64url')
export const isToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
export const hash = value => createHash('sha256').update(value).digest('hex')
// The control page can have two addresses, one for home and one for away. A cookie or link made for one is
// worth nothing at the other, because the same secret is remembered differently there.
const awayMark = 'away-'
export const hashFor = (place, value) => (place === 'away' ? awayMark : '') + hash(value)
export const placeOf = stored => stored.startsWith(awayMark) ? 'away' : 'home'
// Where a device has no sign-in, a value that no cookie can match.
const signedOutMark = 'signed-out-'
const crossingLife = 120_000
export const isRole = value => value === 'owner' || value === 'member'

export class ControlError extends Error {
  constructor(status, code, details = {}) {
    super(code)
    this.status = status
    this.details = details
  }
}

function requireName(value) {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name.isWellFormed() || !/[^\p{Default_Ignorable_Code_Point}\p{White_Space}\p{C}\p{M}\u2800]/u.test(name) || name.length > 64 || /[\p{Cc}\p{Bidi_Control}]/u.test(name)) {
    throw new ControlError(400, 'invalid-name')
  }
  return name
}

function optionalName(value) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new ControlError(400, 'invalid-name')
  if (/[\p{Cc}\p{Bidi_Control}]/u.test(value)) throw new ControlError(400, 'invalid-name')
  const trimmed = value.trim()
  if (!trimmed) return null
  return requireName(trimmed)
}

const parseRights = text => rightNames.filter(name => text.split(' ').includes(name))
const formatRights = rights => rights.join(' ')
const everySwitch = formatRights(switches)
const mayInviteWith = [...switches, familyTv]

// What an invite turns on. Without a word about it, that's what Family has, or everything for somebody who can manage.
function invitedRights(value, role) {
  if (value === undefined) return role === 'owner' ? everySwitch : formatRights(familyRights)
  if (!Array.isArray(value) || value.some((right, index) => !mayInviteWith.includes(right) || value.indexOf(right) !== index) ||
      (value.includes('tv') && value.includes(familyTv))) {
    throw new ControlError(400, 'invalid-right')
  }
  return formatRights(mayInviteWith.filter(right => value.includes(right)))
}

export function deviceStore(db, now, nextCode = randomInt) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
      token_hash TEXT UNIQUE NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('active', 'removed')),
      created INTEGER NOT NULL, last_seen INTEGER NOT NULL,
      rights TEXT NOT NULL DEFAULT '${earlierTv}'
    ) STRICT;
    CREATE TABLE IF NOT EXISTS invites (
      id TEXT PRIMARY KEY, secret_hash TEXT UNIQUE NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
      purpose TEXT NOT NULL CHECK (purpose IN ('normal', 'first-owner', 'replace-owner')),
      target_device TEXT REFERENCES devices(id), inviter TEXT REFERENCES devices(id),
      created INTEGER NOT NULL, expires INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('open', 'used', 'cancelled')),
      name TEXT, rights TEXT NOT NULL DEFAULT '${earlierTv}'
    ) STRICT;
    CREATE TABLE IF NOT EXISTS joins (
      id TEXT PRIMARY KEY, invite TEXT NOT NULL REFERENCES invites(id),
      token_hash TEXT NOT NULL, name TEXT NOT NULL, code TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('waiting', 'approved', 'declined')),
      created INTEGER NOT NULL, UNIQUE (invite, token_hash)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS recent_codes ON joins(created, code);
    CREATE UNIQUE INDEX IF NOT EXISTS waiting_codes ON joins(code) WHERE state = 'waiting';
    CREATE UNIQUE INDEX IF NOT EXISTS waiting_tokens ON joins(token_hash) WHERE state = 'waiting';
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY, actor TEXT REFERENCES devices(id), action TEXT NOT NULL,
      device TEXT REFERENCES devices(id), photo TEXT, created INTEGER NOT NULL
    ) STRICT;
    -- A device's sign-in at the second address, once it has one at home too. That one is in devices.
    CREATE TABLE IF NOT EXISTS other_sign_ins (
      device TEXT PRIMARY KEY REFERENCES devices(id), token_hash TEXT UNIQUE NOT NULL
    ) STRICT;
  `)

  if (!db.prepare('PRAGMA table_info(invites)').all().some(col => col.name === 'name')) {
    db.exec('ALTER TABLE invites ADD COLUMN name TEXT')
  }

  // The default gives members from before the switches, and anyone an older version adds after
  // a rollback, exactly what they could do then. An owner's rights never count: whoever becomes
  // a member starts with what Family has.
  for (const table of ['devices', 'invites']) {
    if (db.prepare(`PRAGMA table_info(${table})`).all().some(col => col.name === 'rights')) continue
    db.exec(`
      ALTER TABLE ${table} ADD COLUMN rights TEXT NOT NULL DEFAULT '${earlierTv}';
      UPDATE ${table} SET rights = '${everySwitch}' WHERE role = 'owner';
    `)
  }

  const withRights = row => row && { ...row, rights: parseRights(row.rights) }
  const byToken = db.prepare('SELECT id, name, role, state, last_seen, rights FROM devices WHERE token_hash = ?1 ' +
    'OR id = (SELECT device FROM other_sign_ins WHERE token_hash = ?1)')
  const selectActive = db.prepare("SELECT id, role, rights FROM devices WHERE id = ? AND state = 'active'")
  const activeById = id => withRights(selectActive.get(id))
  const bySecret = db.prepare('SELECT * FROM invites WHERE secret_hash = ?')
  const lookupInvite = (secret, place) => isToken(secret) ? bySecret.get(hashFor(place, secret)) : null
  const byInviteId = db.prepare('SELECT * FROM invites WHERE id = ?')
  const activeOwners = db.prepare("SELECT id FROM devices WHERE role = 'owner' AND state = 'active'")
  const latestJoin = db.prepare(`
    SELECT joins.*, invites.expires, invites.state AS invite_state FROM joins
    JOIN invites ON invites.id = joins.invite
    WHERE joins.token_hash = ?
    ORDER BY (joins.state = 'waiting') DESC, joins.rowid DESC LIMIT 1
  `)
  const decline = db.prepare("UPDATE joins SET state = 'declined' WHERE invite = ? AND state = 'waiting'")
  const setCancelled = db.prepare("UPDATE invites SET state = 'cancelled' WHERE id = ? AND state = 'open'")

  function event(actor, action, device) {
    const time = now()
    db.prepare('INSERT INTO events (actor, action, device, created) VALUES (?, ?, ?, ?)')
      .run(actor, action, device, time)
    db.prepare('DELETE FROM events WHERE created <= ?').run(time - 90 * day)
  }

  function identity(tokenHash) {
    if (!tokenHash) return { state: 'signed-out' }
    const device = byToken.get(tokenHash)
    if (device) return device.state === 'active' ? withRights(device) : { state: 'removed' }
    const join = latestJoin.get(tokenHash)
    // A device's sign-in moved to another browser: this one isn't declined, it's just not signed in.
    if (!join || join.state === 'approved') return { state: 'signed-out' }
    if (join.invite_state === 'cancelled') return { state: 'cancelled' }
    if (join.state === 'declined' && join.invite_state === 'used') return { state: 'declined' }
    if (join.expires <= now() && join.invite_state === 'open') return { state: 'expired' }
    if (join.state === 'waiting') return { state: 'waiting', code: join.code }
    return { state: 'declined' }
  }

  function inviteState(invite) {
    if (!invite) return 'invalid-invite'
    if (invite.state !== 'open') return invite.state
    if (invite.expires <= now()) return 'expired'
    if (invite.purpose === 'normal' && activeById(invite.inviter)?.role !== 'owner') return 'cancelled'
    return 'open'
  }

  function requireOpen(invite) {
    const state = inviteState(invite)
    if (state !== 'open') throw new ControlError(state === 'invalid-invite' ? 404 : 409, state)
  }

  function cancel(id) {
    setCancelled.run(id)
    decline.run(id)
  }

  function cancelInvalidHostInvites() {
    const owners = activeOwners.all()
    const candidates = db.prepare("SELECT id, purpose, target_device FROM invites WHERE state = 'open' AND purpose <> 'normal'").all()
    for (const invite of candidates) {
      const valid = invite.purpose === 'first-owner'
        ? owners.length === 0
        : owners.length === 1 && owners[0].id === invite.target_device
      if (!valid) cancel(invite.id)
    }
  }

  function createInvite(role, purpose, { inviter = null, target = null, name = null, rights = everySwitch, place = 'home' } = {}) {
    if (!isRole(role)) throw new ControlError(400, 'invalid-role')
    const secret = token()
    const id = randomUUID()
    const created = now()
    db.prepare(`
      INSERT INTO invites (id, secret_hash, role, purpose, target_device, inviter, created, expires, state, name, rights)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
    `).run(id, hashFor(place, secret), role, purpose, target, inviter, created, created + day, name, rights)
    return { id, secret, expires: created + day, name }
  }

  function requireActive(id) {
    const device = activeById(id)
    if (!device) throw new ControlError(404, 'device-unavailable')
    return device
  }

  function requireAnotherOwner(device) {
    if (device.role === 'owner' && activeOwners.all().length <= 1) throw new ControlError(409, 'last-owner')
  }

  function cancelInvitesFrom(id) {
    for (const invite of db.prepare("SELECT id FROM invites WHERE inviter = ? AND state = 'open'").all(id)) {
      cancel(invite.id)
    }
  }

  function remove(id, actor) {
    requireAnotherOwner(requireActive(id))
    db.prepare("UPDATE devices SET state = 'removed' WHERE id = ?").run(id)
    cancelInvitesFrom(id)
    cancelInvalidHostInvites()
    event(actor, 'device-removed', id)
  }

  function accessOf(id) {
    const { role, rights } = activeById(id)
    return { id, role, rights }
  }

  function approve(join, invite, name, actor) {
    const id = randomUUID()
    const time = now()
    db.prepare("UPDATE invites SET state = 'used' WHERE id = ?").run(invite.id)
    db.prepare("UPDATE joins SET state = 'approved' WHERE id = ?").run(join.id)
    decline.run(invite.id)
    db.prepare(`
      INSERT INTO devices (id, name, role, token_hash, state, created, last_seen, rights)
      VALUES (?, ?, ?, ?, 'active', ?, ?, ?)
    `).run(id, name, invite.role, join.token_hash, time, time, invite.rights)
    if (invite.role === 'owner') cancelInvalidHostInvites()
    event(actor, 'device-approved', id)
    return { id }
  }

  function devices() {
    return db.prepare(`
      SELECT id, name, role, rights, created, last_seen AS lastSeen FROM devices
      WHERE state = 'active' ORDER BY created, id
    `).all().map(withRights)
  }

  const storedSignIns = db.prepare('SELECT token_hash FROM devices WHERE id = ?1 UNION ALL SELECT token_hash FROM other_sign_ins WHERE device = ?1')
  const signIns = id => storedSignIns.all(id).map(row => row.token_hash).filter(stored => !stored.startsWith(signedOutMark))

  // For the operator, before the second address is taken out: who could still get in at home?
  function devicesByAddress() {
    return devices().map(device => ({ ...device, signedInAt: signIns(device.id).map(placeOf).sort() }))
  }

  // Without this sign-in, could any owner still open the page?
  const ownerElsewhere = tokenHash => activeOwners.all().some(owner => signIns(owner.id).some(stored => stored !== tokenHash))

  // Links that take a signed-in device to the page's other address: one for each device and direction,
  // for two minutes. Only in memory, so a restart ends them all.
  const crossings = new Map()
  function crossing(secret, place) {
    if (!isToken(secret)) return null
    const found = crossings.get(hashFor(place, secret))
    return found && found.expires > now() && activeById(found.device) ? found.device : null
  }

  // One address only. The device stays, and can come back with a link from where it's still signed in.
  function signOut(device, tokenHash) {
    db.prepare('DELETE FROM other_sign_ins WHERE token_hash = ?').run(tokenHash)
    db.prepare('UPDATE devices SET token_hash = ? WHERE token_hash = ?').run(signedOutMark + randomUUID(), tokenHash)
    event(device, 'device-signed-out-' + placeOf(tokenHash), device)
  }

  cancelInvalidHostInvites()

  return {
    // Where the link will be opened, not where it's made.
    startCrossing(device, place) {
      for (const [key, link] of crossings) {
        if (link.expires <= now() || (link.device === device && placeOf(key) === place)) crossings.delete(key)
      }
      const secret = token()
      const expires = now() + crossingLife
      crossings.set(hashFor(place, secret), { device, expires })
      return { secret, expires }
    },
    crossingWorks: (secret, place) => crossing(secret, place) !== null,
    crossingPreview(secret, place, tokenHash) {
      const device = crossing(secret, place)
      if (!device) throw new ControlError(404, 'link-finished')
      const here = identity(tokenHash)
      return {
        name: db.prepare('SELECT name FROM devices WHERE id = ?').get(device).name,
        already: here.id === device,
        here: here.state === 'active' ? here.name : null
      }
    },
    // This browser becomes the device that made the link, at this address too. The browser that had
    // the device's sign-in here before loses it.
    cross(secret, tokenHash) {
      if (!tokenHash) throw new ControlError(409, 'cookie-required')
      const place = placeOf(tokenHash)
      const device = crossing(secret, place)
      if (!device) throw new ControlError(404, 'link-finished')
      const here = identity(tokenHash)
      if (!['signed-out', 'waiting', 'active'].includes(here.state)) throw new ControlError(409, 'fresh-cookie-required')
      if (here.role === 'owner' && activeById(device).role !== 'owner' && !ownerElsewhere(tokenHash)) {
        throw new ControlError(409, 'only-owner-here')
      }
      crossings.delete(hashFor(place, secret))
      if (here.id === device) return { device }
      if (here.id) signOut(here.id, tokenHash)
      db.prepare("UPDATE joins SET state = 'declined' WHERE token_hash = ? AND state = 'waiting'").run(tokenHash)
      const joined = db.prepare('SELECT token_hash FROM devices WHERE id = ?').get(device).token_hash
      const setMain = value => db.prepare('UPDATE devices SET token_hash = ? WHERE id = ?').run(value, device)
      const setOther = value => db.prepare(`INSERT INTO other_sign_ins VALUES (?, ?)
        ON CONFLICT (device) DO UPDATE SET token_hash = excluded.token_hash`).run(device, value)
      if (placeOf(joined) === place) setMain(tokenHash)
      else if (place === 'away') setOther(tokenHash)
      else {
        // Versions from before the second address only look in devices, so the home sign-in belongs there.
        setMain(tokenHash)
        setOther(joined)
      }
      event(device, 'device-crossed-' + place, device)
      return { device }
    },
    identity,
    devicesByAddress,
    joinInviteState: (secret, place) => inviteState(lookupInvite(secret, place)),
    invitePreview(secret, place) {
      const invite = lookupInvite(secret, place)
      const state = inviteState(invite)
      if (state !== 'open') return { state, name: null }
      return { state: 'open', name: invite.name ?? null }
    },
    devices,
    touch(id) {
      const time = now()
      db.prepare('UPDATE devices SET last_seen = ? WHERE id = ? AND last_seen <= ?').run(time, id, time - 60_000)
    },
    overview() {
      const time = now()
      const invites = db.prepare(`
        SELECT invites.id, invites.role, invites.rights, invites.expires, invites.name, invites.secret_hash FROM invites
        JOIN devices ON devices.id = invites.inviter
        WHERE invites.purpose = 'normal' AND invites.state = 'open'
          AND invites.expires > ? AND devices.state = 'active' AND devices.role = 'owner'
        ORDER BY invites.created DESC, invites.id
      `).all(time).map(({ secret_hash, ...invite }) => ({ ...withRights(invite), place: placeOf(secret_hash) }))
      const waiting = db.prepare(`
        SELECT joins.id, joins.name, joins.code, invites.role, invites.rights FROM joins
        JOIN invites ON invites.id = joins.invite JOIN devices ON devices.id = invites.inviter
        WHERE joins.state = 'waiting' AND invites.purpose = 'normal' AND invites.state = 'open'
          AND invites.expires > ? AND devices.state = 'active' AND devices.role = 'owner'
        ORDER BY joins.created, joins.id
      `).all(time).map(withRights)
      return { devices: devices(), invites, waiting }
    },
    join(secret, rawName, tokenHash) {
      if (!tokenHash) throw new ControlError(409, 'cookie-required')
      const device = byToken.get(tokenHash)
      if (device?.state === 'active') throw new ControlError(409, 'already-approved')
      const invite = lookupInvite(secret, placeOf(tokenHash))
      requireOpen(invite)
      const previous = db.prepare('SELECT state, code FROM joins WHERE invite = ? AND token_hash = ?')
        .get(invite.id, tokenHash)
      if (previous?.state === 'waiting') return { state: 'waiting', code: previous.code }
      const state = identity(tokenHash).state
      if (state === 'waiting') throw new ControlError(409, 'already-waiting')
      if (previous || state !== 'signed-out') throw new ControlError(409, 'fresh-cookie-required')

      const name = requireName(rawName)
      db.prepare(`
        UPDATE joins SET state = 'declined' WHERE state = 'waiting'
          AND invite IN (SELECT id FROM invites WHERE expires <= ?)
      `).run(now())
      const count = db.prepare("SELECT COUNT(*) AS count FROM joins WHERE invite = ? AND state = 'waiting'")
        .get(invite.id).count
      if (count >= 5) throw new ControlError(409, 'invite-full')
      const codes = new Set(db.prepare("SELECT code FROM joins WHERE created > ? OR state = 'waiting'")
        .all(now() - day).map(row => row.code))
      if (codes.size >= 10_000) throw new ControlError(503, 'try-again')
      let candidate = nextCode(10_000)
      let code = String(candidate).padStart(4, '0')
      while (codes.has(code)) {
        candidate = (candidate + 1) % 10_000
        code = String(candidate).padStart(4, '0')
      }
      db.prepare("INSERT INTO joins VALUES (?, ?, ?, ?, ?, 'waiting', ?)")
        .run(randomUUID(), invite.id, tokenHash, name, code, now())
      return { state: 'waiting', code }
    },
    createInvite(role, actor, rawName, rights, place) {
      return createInvite(role, 'normal', { inviter: actor, name: optionalName(rawName), rights: invitedRights(rights, role), place })
    },
    cancelInvite(id) {
      const invite = byInviteId.get(id)
      if (invite?.purpose !== 'normal') throw new ControlError(404, 'invite-unavailable')
      requireOpen(invite)
      cancel(id)
      return {}
    },
    confirm(id, code, name, actor) {
      const join = db.prepare('SELECT * FROM joins WHERE id = ?').get(id)
      if (!join) throw new ControlError(404, 'join-unavailable')
      const invite = byInviteId.get(join.invite)
      if (invite.purpose !== 'normal') throw new ControlError(403, 'approval-on-host')
      if (join.code !== code) throw new ControlError(409, 'code-mismatch')
      if (join.state === 'approved') return { alreadyApproved: true }
      requireOpen(invite)
      if (join.state !== 'waiting') throw new ControlError(409, 'join-unavailable')
      return approve(join, invite, requireName(name), actor)
    },
    rename(id, rawName, actor) {
      requireActive(id)
      db.prepare('UPDATE devices SET name = ? WHERE id = ?').run(requireName(rawName), id)
      event(actor, 'device-renamed', id)
      return {}
    },
    remove(id, actor) {
      remove(id, actor)
      return {}
    },
    // Asked again for work that takes a while, such as an approved photo that is still being fetched.
    mayNow: (id, need) => can(activeById(id), need),
    setRole(id, role, actor) {
      if (!isRole(role)) throw new ControlError(400, 'invalid-role')
      const device = requireActive(id)
      if (device.role !== role) {
        requireAnotherOwner(device)
        db.prepare('UPDATE devices SET role = ? WHERE id = ?').run(role, id)
        if (role === 'member') {
          db.prepare('UPDATE devices SET rights = ? WHERE id = ?').run(formatRights(familyRights), id)
          cancelInvitesFrom(id)
        }
        cancelInvalidHostInvites()
        event(actor, 'device-made-' + role, id)
      }
      return accessOf(id)
    },
    setRight(id, right, on, actor) {
      if (!rightNames.includes(right) || typeof on !== 'boolean') throw new ControlError(400, 'invalid-right')
      const device = requireActive(id)
      if (device.role === 'owner') throw new ControlError(409, 'already-owner')
      const rights = formatRights(withRight(device.rights, right, on))
      if (rights !== formatRights(device.rights)) {
        db.prepare('UPDATE devices SET rights = ? WHERE id = ?').run(rights, id)
        event(actor, `device-${right}-${on ? 'on' : 'off'}`, id)
      }
      return accessOf(id)
    },
    hostInvite(purpose, target = null) {
      const owners = activeOwners.all()
      if (purpose === 'first-owner' && owners.length) throw new ControlError(409, 'owner-exists')
      if (purpose === 'replace-owner' && (owners.length !== 1 || owners[0].id !== target)) {
        throw new ControlError(409, 'target-must-be-only-owner')
      }
      const earlier = db.prepare("SELECT id FROM invites WHERE purpose <> 'normal' AND state = 'open'").all()
      for (const { id } of earlier) cancel(id)
      return createInvite('owner', purpose, { target })
    },
    hostConfirm(code) {
      const join = db.prepare("SELECT * FROM joins WHERE code = ? AND state = 'waiting'").get(code)
      if (!join) throw new ControlError(404, 'join-unavailable')
      const invite = byInviteId.get(join.invite)
      if (invite.purpose === 'normal') throw new ControlError(403, 'approval-in-browser')
      requireOpen(invite)
      const owners = activeOwners.all()
      if (invite.purpose === 'first-owner' && owners.length) throw new ControlError(409, 'owner-exists')
      if (invite.purpose === 'replace-owner' && (owners.length !== 1 || owners[0].id !== invite.target_device)) {
        throw new ControlError(409, 'target-must-be-only-owner')
      }
      const result = approve(join, invite, join.name, null)
      if (invite.purpose === 'replace-owner') remove(invite.target_device, null)
      return { ...result, name: join.name, purpose: invite.purpose }
    }
  }
}
