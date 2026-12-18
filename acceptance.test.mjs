// Synthetic regression tests only. No household data, network calls, devices, or builds.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SERVICES,
  NATIVE_SERVICES,
  LIMITS,
  median,
  createTemplate,
  scoreResults,
  formatSummary,
  runCli,
} from './acceptance.mjs'

function makePassingRecord() {
  const rec = createTemplate()
  rec.timing.sameAwakeSet = true
  rec.timing.warmCaches = true
  rec.timing.sameExternalInput = true
  rec.timing.customNoNetworkWaitOnMove = true
  rec.timing.stock = {
    startsMs: [6400, 6100, 6250],
    movesMs: [240, 260, 250, 270, 280, 290, 300, 310, 320, 330],
    missedMoves: 0,
    extraMoves: 0,
  }
  rec.timing.custom = {
    startsMs: [4900, 4700, 4800],
    movesMs: [120, 130, 140, 150, 160, 170, 180, 190, 195, 200],
    missedMoves: 0,
    extraMoves: 0,
  }

  rec.services.Jellyfin = {
    mode: 'manual',
    availability: 'available',
    pressesFromFreshStart: 0,
    fixedDestinationUsed: true,
    quickConnectAvailable: true,
    quickConnectPresses: 4,
    operatorConfirmedWithin10s: true,
    confirmMs: 4200,
    playbackSeconds: 125,
    playbackControlsAndSubtitlesVerified: true,
    secondTitleVerified: true,
    signOutVerified: true,
    freshAuthAfterSignOut: true,
    returnedToStockHome: true,
  }

  for (const [idx, name] of NATIVE_SERVICES.entries()) {
    rec.services[name] = {
      mode: 'native',
      availability: 'available',
      pressesFromFreshStart: Math.min(idx + 1, LIMITS.maxTilePresses),
      separateLaunchAndReadbackRecorded: true,
      startedFromDifferentVerifiedDestination: true,
      observedReadbackVerified: true,
      transitionVerifiedWithin10s: true,
      transitionMs: 3100 + idx * 100,
      interveningAppChange: false,
      visiblyOpened: true,
      returnedToStockHome: true,
    }
  }

  rec.resilience = {
    quickConnectCancelRestoresFocus: 'pass', viewerUnaided: 'pass',
    staleOkRejected: 'pass', pairingCancelBlocksControl: 'pass',
    missedPressesHandled: 'pass',
    doubleOkSingleLaunch: 'pass',
    expiredPageRejected: 'pass',
    hostOutageGuidanceAndEscape: 'pass',
    disconnectGuidanceMs: 2400,
    disabledTileKeepsFocusAndAllowsSwitch: 'pass',
    freshRestartClearsPriorInput: 'pass',
    stockHomeEscapeReliable: 'pass',
    threeConsecutiveJellyfinCycles: 'pass',
    abruptRestartWarningRecovery: 'pass',
    backKeyRecorded: 'pass',
  }

  rec.privacy = {
    noAddressesOrIdentifiers: true,
    noPairingOrLoginMaterial: true,
    noLibraryTitlesOrPrivateMedia: true,
    noUntrustedEchoesInOutput: true,
  }

  rec.shutdown = {
    signedOutBeforeShutdown: true,
    pairingForgottenOnMac: true,
    listenersAndProcessesClosed: true,
    temporaryDnsRemoved: true,
    stockHomeVerifiedAfterStop: true,
    lifecycleClaimsReleased: true,
  }

  return rec
}

test('template preserves fixed seven-service order and scores as pending without failures', () => {
  const tpl = createTemplate()
  assert.deepEqual(Object.keys(tpl.services), SERVICES)
  assert.equal(tpl.services.Jellyfin.mode, 'manual')
  for (const name of NATIVE_SERVICES) {
    assert.equal(tpl.services[name].mode, 'native')
  }

  const report = scoreResults(tpl)
  assert.equal(report.status, 'pending')
  assert.equal(report.acceptanceAwarded, false)
  assert.equal(report.waiversApplied, 0)
  assert.equal(report.requiresLeonSignOff, true)
  assert.equal(report.sections.services.pendingCount, 7)
  assert.equal(report.sections.services.failedCount, 0)
})

test('complete passing synthetic record meets criteria but never awards acceptance', () => {
  const report = scoreResults(makePassingRecord())
  assert.equal(report.status, 'meets_criteria')
  assert.equal(report.acceptanceAwarded, false)
  assert.equal(report.waiversApplied, 0)
  assert.equal(report.requiresLeonSignOff, true)
  assert.deepEqual(report.reasons, [])
  assert.equal(report.sections.timing.custom.startMedianMs, 4800)
  assert.equal(report.sections.timing.stock.startMedianMs, 6250)
  assert.equal(report.sections.timing.custom.moveMedianMs, 165)
  assert.equal(report.sections.timing.startupComparison, 'faster')
  assert.equal(report.sections.timing.fasterStartupClaimAllowed, true)
  assert.equal(report.sections.services.passedCount, 7)
})

test('median handles odd and even sample counts accurately', () => {
  assert.equal(median([5200, 4800, 5000]), 5000)
  assert.equal(median([100, 120, 140, 160, 199, 201, 220, 240, 260, 280]), 200)
  assert.equal(median([100, 120, 140, 160, 200, 201, 220, 240, 260, 280]), 200.5)
  assert.equal(median([]), null)
  assert.equal(median([100, Number.NaN]), null)
})

test('timing enforces startup, move median, missed/extra move, and comparison boundaries', () => {
  // Exact passing boundaries: 10000 ms start, 200 ms move median, equal startup median
  const boundary = makePassingRecord()
  boundary.timing.stock.startsMs = [9500, 9500, 9500]
  boundary.timing.custom.startsMs = [9000, 9500, 10000]
  boundary.timing.custom.movesMs = [100, 120, 140, 160, 199, 201, 220, 240, 260, 280]
  const ok = scoreResults(boundary)
  assert.equal(ok.status, 'meets_criteria')
  assert.equal(ok.sections.timing.custom.allStartsWithinLimit, true)
  assert.equal(ok.sections.timing.custom.moveMedianMs, 200)
  assert.equal(ok.sections.timing.custom.moveMedianWithinLimit, true)
  assert.equal(ok.sections.timing.startupComparison, 'equal')
  assert.equal(ok.sections.timing.fasterStartupClaimAllowed, false)

  // Slower custom startup still meets 10s timing criteria but cannot claim faster startup
  const slower = makePassingRecord()
  slower.timing.stock.startsMs = [4000, 4100, 4200]
  slower.timing.custom.startsMs = [5000, 5100, 5200]
  const slowerRep = scoreResults(slower)
  assert.equal(slowerRep.status, 'meets_criteria')
  assert.equal(slowerRep.sections.timing.startupComparison, 'slower')
  assert.equal(slowerRep.sections.timing.fasterStartupClaimAllowed, false)

  // Custom start over 10000 ms fails even when remaining samples are pending
  const overStart = makePassingRecord()
  overStart.timing.custom.startsMs = [10000.1, null, null]
  const overStartRep = scoreResults(overStart)
  assert.equal(overStartRep.status, 'failed')
  assert.ok(overStartRep.sections.timing.reasons.includes('custom_start_exceeds_10000ms'))

  // Custom move median 200.5 ms fails
  const overMove = makePassingRecord()
  overMove.timing.custom.movesMs = [100, 120, 140, 160, 200, 201, 220, 240, 260, 280]
  const overMoveRep = scoreResults(overMove)
  assert.equal(overMoveRep.status, 'failed')
  assert.ok(overMoveRep.sections.timing.reasons.includes('custom_move_median_exceeds_200ms'))

  // Custom missed or extra moves fail
  const missed = makePassingRecord()
  missed.timing.custom.missedMoves = 1
  missed.timing.custom.movesMs[0] = null
  assert.equal(scoreResults(missed).status, 'failed')

  const extra = makePassingRecord()
  extra.timing.custom.extraMoves = 1
  assert.equal(scoreResults(extra).status, 'failed')

  // Stock missed moves without replacement (8 valid + 2 missed = 10) do not fail Hafa TV
  const stockMissed = makePassingRecord()
  stockMissed.timing.stock.missedMoves = 2
  stockMissed.timing.stock.extraMoves = 1
  stockMissed.timing.stock.movesMs = [240, 260, 270, 280, 290, 300, 310, 320, null, null]
  const stockMissedRep = scoreResults(stockMissed)
  assert.equal(stockMissedRep.status, 'meets_criteria')
  assert.equal(stockMissedRep.sections.timing.stock.validMoveCount, 8)
  assert.equal(stockMissedRep.sections.timing.stock.moveMedianMs, 285)

  // Invalid durations (0, negative, extra samples) return invalid
  for (const badStarts of [[0, 4000, 4000], [-1, 4000, 4000], [4000, 4000, 4000, 4000]]) {
    const rec = makePassingRecord()
    rec.timing.custom.startsMs = badStarts
    assert.equal(scoreResults(rec).status, 'invalid')
  }
})

test('missing, unavailable, or excluded service is never waived', () => {
  for (const availability of ['unavailable', 'excluded']) {
    const rec = makePassingRecord()
    rec.services.Peacock.availability = availability
    const report = scoreResults(rec)
    assert.equal(report.status, 'failed')
    assert.equal(report.waiversApplied, 0)
    assert.equal(report.acceptanceAwarded, false)
    assert.equal(report.sections.services.items.Peacock.status, 'failed')
  }

  const missing = makePassingRecord()
  delete missing.services.Hulu
  assert.equal(scoreResults(missing).status, 'invalid')
})

test('native services require separate observed readback, different baseline, and clean transition', () => {
  const fieldsToBreak = [
    ['pressesFromFreshStart', 0],
    ['separateLaunchAndReadbackRecorded', false],
    ['startedFromDifferentVerifiedDestination', false],
    ['observedReadbackVerified', false],
    ['transitionVerifiedWithin10s', false],
    ['transitionMs', 10001],
    ['interveningAppChange', true],
    ['visiblyOpened', false],
    ['returnedToStockHome', false],
    ['pressesFromFreshStart', 5],
  ]

  for (const [field, badValue] of fieldsToBreak) {
    const rec = makePassingRecord()
    rec.services.YouTube[field] = badValue
    const report = scoreResults(rec)
    assert.equal(report.status, 'failed', `expected failure when YouTube.${field}=${badValue}`)
    assert.equal(report.sections.services.items.YouTube.status, 'failed')
  }

  // Native service cannot masquerade as manual
  const wrongMode = makePassingRecord()
  wrongMode.services.Netflix.mode = 'manual'
  assert.equal(scoreResults(wrongMode).status, 'invalid')
})

test('Jellyfin requires manual operator confirmation within 10s, playback >= 120s, and sign-out', () => {
  const fieldsToBreak = [
    ['availability', 'unavailable'],
    ['pressesFromFreshStart', 1],
    ['pressesFromFreshStart', 5],
    ['quickConnectPresses', 7],
    ['fixedDestinationUsed', false],
    ['quickConnectAvailable', false],
    ['operatorConfirmedWithin10s', false],
    ['confirmMs', 10001],
    ['playbackSeconds', 119],
    ['playbackControlsAndSubtitlesVerified', false],
    ['secondTitleVerified', false],
    ['signOutVerified', false],
    ['freshAuthAfterSignOut', false],
    ['returnedToStockHome', false],
  ]

  for (const [field, badValue] of fieldsToBreak) {
    const rec = makePassingRecord()
    rec.services.Jellyfin[field] = badValue
    const report = scoreResults(rec)
    assert.equal(report.status, 'failed', `expected failure when Jellyfin.${field}=${badValue}`)
    assert.equal(report.sections.services.items.Jellyfin.status, 'failed')
  }

  // Jellyfin cannot claim native readback mode
  const wrongMode = makePassingRecord()
  wrongMode.services.Jellyfin.mode = 'native'
  assert.equal(scoreResults(wrongMode).status, 'invalid')
})

test('resilience, privacy, and clean shutdown enforce failure vs pending semantics', () => {
  // Disconnect guidance boundary: 10000 passes, 10001 fails
  const exactDisconnect = makePassingRecord()
  exactDisconnect.resilience.disconnectGuidanceMs = 10000
  assert.equal(scoreResults(exactDisconnect).status, 'meets_criteria')

  const slowDisconnect = makePassingRecord()
  slowDisconnect.resilience.disconnectGuidanceMs = 10001
  assert.equal(scoreResults(slowDisconnect).status, 'failed')

  // Any single resilience check failing fails the run; pending keeps it pending
  const doubleOkFail = makePassingRecord()
  doubleOkFail.resilience.doubleOkSingleLaunch = 'fail'
  assert.equal(scoreResults(doubleOkFail).status, 'failed')

  const expiredPending = makePassingRecord()
  expiredPending.resilience.expiredPageRejected = 'pending'
  assert.equal(scoreResults(expiredPending).status, 'pending')

  // Unblinded metadata fails privacy
  const unblinded = makePassingRecord()
  unblinded.meta.blinded = false
  const unblindedRep = scoreResults(unblinded)
  assert.equal(unblindedRep.status, 'failed')
  assert.equal(unblindedRep.sections.privacy.status, 'failed')
  assert.ok(unblindedRep.sections.privacy.reasons.includes('meta_not_blinded'))

  // Clean shutdown failure blocks criteria
  const dirtyShutdown = makePassingRecord()
  dirtyShutdown.shutdown.listenersAndProcessesClosed = false
  assert.equal(scoreResults(dirtyShutdown).status, 'failed')

  const pendingShutdown = makePassingRecord()
  pendingShutdown.shutdown.pairingForgottenOnMac = null
  assert.equal(scoreResults(pendingShutdown).status, 'pending')
})

test('strict blinded output never echoes addresses, titles, identifiers, or unknown keys', () => {
  const sensitiveTokens = [
    '192.0.2.55',
    '02:00:5E:10:00:01',
    'Synthetic-Private-Episode-Title',
    'tok-synthetic-secret-999',
    'secret_custom_key_name',
  ]

  const tainted = makePassingRecord()
  tainted[sensitiveTokens[4]] = sensitiveTokens[0]
  tainted.services.YouTube.availability = sensitiveTokens[2]

  const report = scoreResults(tainted)
  assert.equal(report.status, 'invalid')

  const serialized = JSON.stringify(report) + '\n' + formatSummary(report)
  for (const token of sensitiveTokens) {
    assert.equal(serialized.includes(token), false, `output must not echo ${token}`)
  }

  // CLI unreadable file path must never be echoed
  const chunks = []
  const code = runCli(['score', '/synthetic/192.0.2.55/tok-synthetic-secret-999.json'], {
    writeOut: s => chunks.push(s),
    readFile: () => {
      throw new Error('ENOENT: /synthetic/192.0.2.55/tok-synthetic-secret-999.json')
    },
  })
  assert.equal(code, 1)
  const out = chunks.join('\n')
  assert.equal(out.includes('192.0.2.55'), false)
  assert.equal(out.includes('tok-synthetic-secret-999'), false)
})

test('CLI supports template generation, exit codes, text summary, and rejects network paths', () => {
  // template
  const tplOut = []
  assert.equal(runCli(['template'], { writeOut: s => tplOut.push(s) }), 0)
  const parsedTpl = JSON.parse(tplOut.join('\n'))
  assert.equal(scoreResults(parsedTpl).status, 'pending')

  // score meets_criteria -> exit 0
  const passOut = []
  assert.equal(
    runCli(['score', 'synthetic-pass.json'], {
      writeOut: s => passOut.push(s),
      readFile: () => JSON.stringify(makePassingRecord()),
    }),
    0,
  )
  assert.equal(JSON.parse(passOut.join('\n')).status, 'meets_criteria')

  // score pending -> exit 2
  const pendOut = []
  assert.equal(
    runCli(['score', 'synthetic-pending.json', '--text'], {
      writeOut: s => pendOut.push(s),
      readFile: () => JSON.stringify(createTemplate()),
    }),
    2,
  )
  assert.match(pendOut.join('\n'), /^status: pending/m)
  assert.match(pendOut.join('\n'), /^acceptance_awarded: false/m)

  // score failed -> exit 1
  const failRec = makePassingRecord()
  failRec.resilience.stockHomeEscapeReliable = 'fail'
  const failOut = []
  assert.equal(
    runCli(['score', 'synthetic-fail.json'], {
      writeOut: s => failOut.push(s),
      readFile: () => JSON.stringify(failRec),
    }),
    1,
  )
  assert.equal(JSON.parse(failOut.join('\n')).status, 'failed')

  // network URL rejected without calling readFile
  let readCalled = false
  const urlOut = []
  assert.equal(
    runCli(['score', 'https://trial.invalid/results.json'], {
      writeOut: s => urlOut.push(s),
      readFile: () => {
        readCalled = true
        return '{}'
      },
    }),
    1,
  )
  assert.equal(readCalled, false)
  assert.equal(urlOut.join('\n').includes('trial.invalid'), false)

  // malformed JSON -> exit 1, no echo
  const badJsonOut = []
  assert.equal(
    runCli(['score', 'synthetic-bad.json'], {
      writeOut: s => badJsonOut.push(s),
      readFile: () => '{ "leak": "192.0.2.99"',
    }),
    1,
  )
  assert.equal(badJsonOut.join('\n').includes('192.0.2.99'), false)
})

test('exact dispatch cutoff, inconsistent counts and missing evidence cannot pass', () => {
  for (const [name, key] of [['Jellyfin', 'confirmMs'], ['Netflix', 'transitionMs']]) {
    const rec = makePassingRecord()
    rec.services[name][key] = 10000
    assert.equal(scoreResults(rec).status, 'failed')
  }
  const rec = makePassingRecord()
  rec.timing.stock.missedMoves = 1
  assert.equal(scoreResults(rec).status, 'invalid')
  rec.timing.stock.movesMs[1] = null
  rec.resilience.viewerUnaided = 'pending'
  assert.equal(scoreResults(rec).status, 'pending')
  rec.resilience.staleOkRejected = 'fail'
  assert.equal(scoreResults(rec).status, 'failed')
})

test('timing report includes the measured samples and Jellyfin cannot be excluded', () => {
  const rec = makePassingRecord()
  const timing = scoreResults(rec).sections.timing
  for (const key of ['stock', 'custom']) {
    assert.deepEqual(timing[key].startsMs, rec.timing[key].startsMs)
    assert.deepEqual(timing[key].movesMs, rec.timing[key].movesMs)
  }
  rec.services.Jellyfin.availability = 'excluded'
  assert.equal(scoreResults(rec).status, 'invalid')
})
