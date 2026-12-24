import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'

import { ORDER } from './destination.mjs'

const nonce = () => randomBytes(32).toString('base64url')
const decode = (value, size) => {
  if (typeof value !== 'string' || value.length > 128) return null
  const bytes = Buffer.from(value, 'base64')
  return bytes.length === size && bytes.toString('base64') === value ? bytes : null
}

// Single attempt. Nothing here can connect to a TV or execute a command.
export function choiceTrial(origin, now = () => performance.now(), enabled = ['Jellyfin'], unattended = false, signals = []) {
  const choices = new Set(ORDER.filter(name => enabled.includes(name)))
  if (unattended) choices.add('Vizio Home')
  if (!Array.isArray(signals)) throw new Error('Invalid signals list')
  const signalSet = new Set()
  for (const name of signals) {
    if (typeof name !== 'string' || !name || choices.has(name) ||
        name === 'focus' || name === 'pulse' || name === 'move') {
      throw new Error('Invalid signal name')
    }
    signalSet.add(name)
  }
  const id = nonce()
  let challenge = nonce()
  const start = now()
  let input = start
  let contact = start
  let matchDeadline = null
  let state = 'waiting'
  let key
  let match

  function stop() {
    state = 'ended'
    key = match = null
  }

  function live() {
    const t = now()
    if ((!unattended && (t - start >= 900000 || t - input >= 300000)) ||
        ((state === 'active' || matchDeadline !== null) && t - contact >= 9000) ||
        (state !== 'active' && t >= (matchDeadline ?? start + 10000))) stop()
    return state !== 'ended'
  }

  function submit(packet) {
    if (!live() || !Array.isArray(packet) || packet.length !== 3) return null
    const [event, publicKey, signature] = packet
    const sig = decode(signature, 64)
    if (!sig) return null
    let candidate = key
    if (state === 'waiting') {
      const der = decode(publicKey, 91)
      if (!der || event !== 'focus') return null
      try {
        candidate = createPublicKey({key: der, format: 'der', type: 'spki'})
      } catch { return null }
      if (candidate.asymmetricKeyType !== 'ec' ||
          candidate.asymmetricKeyDetails.namedCurve !== 'prime256v1' ||
          !candidate.export({format: 'der', type: 'spki'}).equals(der)) return null
    } else if (publicKey !== null || !(event === 'pulse' ||
        (state === 'active' && (event === 'move' || signalSet.has(event) || choices.has(event))))) return null

    const message = Buffer.from(JSON.stringify([origin, id, challenge, event]))
    if (!verify('sha256', message, {key: candidate, dsaEncoding: 'ieee-p1363'}, sig) || !live()) return null
    contact = now()
    if (event === 'focus') {
      key = candidate
      match = createHash('sha256').update(JSON.stringify([origin, id, publicKey])).digest('hex').slice(0, 12)
      state = 'comparing'
    }
    if (choices.has(event)) {
      stop()
      return { state: 'simulated' }
    }
    if (event === 'move' || signalSet.has(event)) input = contact
    challenge = nonce()
    return { state, challenge }
  }

  return {
    begin: () => live() && state === 'waiting' ? {id, challenge} : null,
    comparison: () => live() && state === 'comparing' ? match : null,
    // Private host method. A page cannot arm or refresh its own window.
    beginComparison(deadline) {
      if (!live() || state !== 'comparing' || !Number.isFinite(deadline)) return false
      matchDeadline ??= deadline
      return true
    },
    confirm(value) {
      if (!live() || state !== 'comparing') return false
      if (value !== match) { stop(); return false }
      state = 'active'
      match = null
      return true
    },
    submit, live, stop
  }
}
