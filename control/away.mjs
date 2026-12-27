// The control page's second address, for phones away from home. It's served only on this Mac's
// Tailscale address, and only to callers with one. Nothing here can stop the home address.
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'

// Tailscale gives every device one IPv4 address in 100.64.0.0/10.
export function inTailscaleRange(address) {
  if (isIP(address) !== 4) return false
  const [first, second] = address.split('.').map(Number)
  return first === 100 && second >= 64 && second <= 127
}

// This Mac's own Tailscale address, or null. The tunnel's number changes, so it's found by its
// address. Other interfaces never count: some internet providers use the same range. Another VPN
// can too, and then nobody can tell which one is Tailscale, so neither is used.
export function tailscaleAddress(interfaces = networkInterfaces()) {
  const found = Object.entries(interfaces)
    .filter(([name]) => /^(utun|tailscale)\d+$/.test(name))
    .flatMap(([, entries]) => entries)
    .filter(entry => !entry.internal && inTailscaleRange(entry.address))
  return found.length === 1 ? found[0].address : null
}

// The page's address over Tailscale is a setting, IPv4 or IPv6, and its kind says who may call there:
// - A private address of the page's own, which this Mac announces to Tailscale as a route. Tailscale hands those
//   callers on, so all of them come as this Mac itself, with that same address.
// - One of Tailscale's own addresses. Every device comes with its own one from the same range.
// Null for anything else. `address` is spelled as the system spells it.
export function pageAddress(value) {
  const address = plainAddress(value)
  if (!address) return null
  for (const inRange of [inTailscaleRange, inTailscaleRange6]) {
    if (inRange(address)) return { address, allowed: inRange, shared: false }
  }
  return isPrivate(address) ? { address, allowed: caller => caller === address, shared: true } : null
}

function plainAddress(value) {
  if (typeof value !== 'string' || !/^[0-9a-f:.]+$/i.test(value)) return null
  if (isIP(value) === 4) return value
  return isIP(value) === 6 ? new URL(`http://[${value}]/`).hostname.slice(1, -1) : null
}

function isPrivate(address) {
  if (isIP(address) === 6) return /^f[cd][0-9a-f]{2}:/.test(address)
  const [first, second] = address.split('.').map(Number)
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168)
}

function inTailscaleRange6(address) {
  return isIP(address) === 6 && address.startsWith('fd7a:115c:a1e0:')
}

// Opens the second address when Tailscale is there, closes it when it goes, and moves it when the
// address changes. `open` returns { close }, and calls its second argument if the listener breaks.
export function followAddress({ find, open, report }) {
  let current = null
  let checking = null
  let stopped = false
  let lastProblem = null

  async function shut() {
    const { listener } = current
    current = null
    await listener.close()
  }

  async function follow() {
    let address = null
    try { address = find() } catch { /* The same as no address. */ }
    if (current && (current.broken || current.address !== address)) {
      await shut()
      report('controlAwayClosed')
    }
    if (!address || current || stopped) return
    const next = { address, broken: false }
    try {
      next.listener = await open(address, () => { next.broken = true })
    } catch (error) {
      // It's tried again every second. Say so once.
      const problem = error.message === 'invalid-tls-pair' ? 'controlAwayNoCertificate' : 'controlAwayUnavailable'
      if (problem !== lastProblem) report(problem)
      lastProblem = problem
      return
    }
    current = next
    if (stopped) return shut()
    lastProblem = null
    report('controlAwayOpened')
  }

  return {
    check: () => checking ??= follow().finally(() => { checking = null }),
    listener: () => current && !current.broken ? current.listener : null,
    async close() {
      stopped = true
      await checking
      if (current) await shut()
    }
  }
}
