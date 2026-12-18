// Offline worksheet. Only the fixed field names and validated measurements
// belong in reports. Never print a rejected value, file path or parser error.
import { readFileSync, statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { ORDER } from './destination.mjs'

export const SERVICES = ORDER
export const NATIVE_SERVICES = ORDER.slice(1)
export const LIMITS = { maxTilePresses: 4 }

const fields = (keys, value = null) => Object.fromEntries(keys.split(' ').map(key => [key, value]))
const launcher = () => ({
  startsMs: Array(3).fill(null), movesMs: Array(10).fill(null), missedMoves: null, extraMoves: null
})

export function createTemplate() {
  const services = {}
  for (const name of SERVICES) {
    const manual = name === 'Jellyfin'
    services[name] = {
      mode: manual ? 'manual' : 'native', availability: 'pending',
      pressesFromFreshStart: null, returnedToStockHome: null,
      ...(manual ? {
        fixedDestinationUsed: null, quickConnectAvailable: null, quickConnectPresses: null,
        operatorConfirmedWithin10s: null, confirmMs: null, playbackSeconds: null,
        playbackControlsAndSubtitlesVerified: null, secondTitleVerified: null,
        signOutVerified: null, freshAuthAfterSignOut: null
      } : {
        separateLaunchAndReadbackRecorded: null, startedFromDifferentVerifiedDestination: null,
        observedReadbackVerified: null, transitionVerifiedWithin10s: null,
        transitionMs: null, interveningAppChange: null, visiblyOpened: null
      })
    }
  }
  return {
    meta: { schemaVersion: 1, trialType: 'household_acceptance', blinded: true },
    timing: {
      sameAwakeSet: null, warmCaches: null, sameExternalInput: null,
      customNoNetworkWaitOnMove: null, stock: launcher(), custom: launcher()
    },
    services,
    resilience: {
      ...fields('missedPressesHandled doubleOkSingleLaunch expiredPageRejected hostOutageGuidanceAndEscape ' +
        'disabledTileKeepsFocusAndAllowsSwitch freshRestartClearsPriorInput stockHomeEscapeReliable ' +
        'threeConsecutiveJellyfinCycles abruptRestartWarningRecovery backKeyRecorded ' +
        'quickConnectCancelRestoresFocus viewerUnaided staleOkRejected pairingCancelBlocksControl', 'pending'),
      disconnectGuidanceMs: null
    },
    privacy: fields('noAddressesOrIdentifiers noPairingOrLoginMaterial noLibraryTitlesOrPrivateMedia noUntrustedEchoesInOutput'),
    shutdown: fields('signedOutBeforeShutdown pairingForgottenOnMac listenersAndProcessesClosed ' +
      'temporaryDnsRemoved stockHomeVerifiedAfterStop lifecycleClaimsReleased')
  }
}

function requireValid(ok) {
  if (!ok) throw Error('Invalid worksheet')
}

const positive = x => Number.isFinite(x) && x > 0 && x <= Number.MAX_SAFE_INTEGER
const count = x => Number.isSafeInteger(x) && x >= 0
export function median(values) {
  if (!values.length || !values.every(positive)) return null
  const sorted = [...values].sort((a, b) => a - b)
  const i = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2
}

// Use the template as the schema, including the exact number of sample slots.
function shape(value, template) {
  if (template === null || typeof template !== 'object') return
  requireValid(value && typeof value === 'object' && Array.isArray(value) === Array.isArray(template))
  requireValid(Object.keys(value).length === Object.keys(template).length)
  for (const [key, child] of Object.entries(template)) {
    requireValid(Object.hasOwn(value, key))
    shape(value[key], child)
  }
}

function section(reasons, missing) {
  return { status: reasons.length ? 'failed' : missing.length ? 'pending' : 'passed', reasons, missing }
}

function scoreTiming({ stock, custom, ...conditions }) {
  const { reasons, missing } = checks(conditions)
  function measure(row, name) {
    const { startsMs, movesMs, missedMoves, extraMoves } = row
    requireValid([...startsMs, ...movesMs].every(x => x === null || positive(x)))
    requireValid([missedMoves, extraMoves].every(x => x === null || count(x)))
    requireValid(missedMoves === null || missedMoves <= 10)
    const valid = movesMs.filter(positive)
    if (startsMs.includes(null)) missing.push(name + '_starts')
    if (missedMoves === null || extraMoves === null || valid.length + missedMoves < 10) missing.push(name + '_moves')
    if (missedMoves !== null) requireValid(valid.length + missedMoves <= 10)
    return { startsMs: [...startsMs], movesMs: [...movesMs], missedMoves, extraMoves,
      startMedianMs: median(startsMs), moveMedianMs: median(valid), validMoveCount: valid.length }
  }
  const a = measure(stock, 'stock'), b = measure(custom, 'custom')
  if (custom.missedMoves || custom.extraMoves) reasons.push('custom_missed_or_extra')
  if (custom.startsMs.some(ms => ms > 10000)) reasons.push('custom_start_exceeds_10000ms')
  if (b.validMoveCount === 10 && b.moveMedianMs > 200) reasons.push('custom_move_median_exceeds_200ms')
  b.allStartsWithinLimit = !!b.startMedianMs && custom.startsMs.every(ms => ms <= 10000)
  b.moveMedianWithinLimit = b.validMoveCount === 10 && b.moveMedianMs <= 200
  const diff = b.startMedianMs - a.startMedianMs
  const startupComparison = !a.startMedianMs || !b.startMedianMs ? 'pending'
    : diff < 0 ? 'faster' : diff > 0 ? 'slower' : 'equal'
  return { ...section(reasons, missing), stock: a, custom: b, startupComparison,
    fasterStartupClaimAllowed: !reasons.length && !missing.length && startupComparison === 'faster' }
}

const numeric = {
  pressesFromFreshStart: [count, n => n <= LIMITS.maxTilePresses],
  quickConnectPresses: [count, n => n <= 6],
  playbackSeconds: [x => positive(x) || x === 0, n => n >= 120],
  confirmMs: [positive, n => n < 10000],
  transitionMs: [positive, n => n < 10000],
  disconnectGuidanceMs: [positive, n => n <= 10000]
}

function checks(row, journey = false, service) {
  const reasons = [], missing = []
  for (const [key, value] of Object.entries(row)) {
    if (key === 'availability') {
      requireValid(['available', 'pending', 'unavailable', 'excluded'].includes(value))
      if (value === 'pending') missing.push(key)
      else if (value !== 'available') reasons.push(key)
    } else if (Object.hasOwn(numeric, key)) {
      if (value === null) { missing.push(key); continue }
      const [valid, passes] = numeric[key]
      requireValid(valid(value))
      if (key === 'pressesFromFreshStart') {
        if (service === 'Jellyfin' ? value !== 0 : value === 0 || !passes(value)) reasons.push(key)
      } else if (!passes(value)) reasons.push(key)
    } else if (journey) {
      requireValid(['pending', 'pass', 'fail'].includes(value))
      if (value === 'pending') missing.push(key)
      if (value === 'fail') reasons.push(key)
    } else {
      requireValid(value === null || typeof value === 'boolean')
      if (value === null) missing.push(key)
      else if (value !== (key !== 'interveningAppChange')) reasons.push(key)
    }
  }
  return section(reasons, missing)
}

function aggregate(items) {
  const names = Object.keys(items)
  const failed = names.filter(k => items[k].status === 'failed')
  const missing = names.filter(k => items[k].status === 'pending')
  return { ...section(failed, missing), passedCount: names.length - failed.length - missing.length,
    pendingCount: missing.length, failedCount: failed.length }
}

const policy = { acceptanceAwarded: false, waiversApplied: 0, requiresLeonSignOff: true }
export function scoreResults(input) {
  try {
    const template = createTemplate()
    shape(input, template)
    const { meta, services, privacy, timing, resilience, shutdown } = input
    requireValid(meta.schemaVersion === 1 && meta.trialType === template.meta.trialType && typeof meta.blinded === 'boolean')
    const items = {}
    for (const name of SERVICES) {
      const { mode, ...entry } = services[name]
      requireValid(mode === template.services[name].mode)
      if (name === 'Jellyfin') requireValid(entry.availability !== 'excluded')
      items[name] = checks(entry, false, name)
    }
    const sections = {
      timing: scoreTiming(timing), services: { ...aggregate(items), items },
      resilience: checks(resilience, true), privacy: checks({ ...privacy, meta_not_blinded: meta.blinded }),
      shutdown: checks(shutdown)
    }
    const totals = aggregate(sections)
    if (totals.status === 'passed') totals.status = 'meets_criteria'
    return { ...policy, ...totals, sections }
  } catch {
    return { ...policy, status: 'invalid' }
  }
}

export function formatSummary(report) {
  const lines = ['status: ' + report.status, 'acceptance_awarded: false']
  for (const [key, s] of Object.entries(report.sections ?? {})) {
    lines.push([key, s.status, ...s.reasons, ...s.missing].join(' '))
  }
  return lines.join('\n')
}

const limit = 256 * 1024
function readLocal(path) {
  const info = statSync(path)
  requireValid(info.isFile() && info.size <= limit)
  return readFileSync(path, 'utf8')
}

export function runCli(args, { writeOut = console.log, readFile = readLocal } = {}) {
  if (args.length === 1 && args[0] === 'template') {
    writeOut(JSON.stringify(createTemplate(), null, 2))
    return 0
  }
  const [action, path, flag] = args
  let report
  try {
    requireValid(action === 'score' && path && !/^(?:[a-z]+:|[/\\]{2})/i.test(path))
    requireValid(args.length === 2 || (args.length === 3 && flag === '--text'))
    const raw = readFile(path)
    requireValid(Buffer.byteLength(raw) <= limit)
    report = scoreResults(JSON.parse(raw))
  } catch { report = { ...policy, status: 'invalid' } }
  writeOut(flag === '--text' ? formatSummary(report) : JSON.stringify(report, null, 2))
  return report.status === 'meets_criteria' ? 0 : report.status === 'pending' ? 2 : 1
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = runCli(process.argv.slice(2))
}
