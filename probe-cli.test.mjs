import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function findBinary() {
  const candidates = [
    join(process.cwd(), 'MacPairing/.build/debug/hafa-tv-home'),
    join(process.cwd(), 'MacPairing/.build/release/hafa-tv-home')
  ]
  return candidates.find(p => existsSync(p)) ?? null
}

function runCLI(bin, args, lines = [], { signalAfterMatch = null, signalName = 'SIGINT' } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let sentSignal = false
    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8')
      if (signalAfterMatch && !sentSignal && stdout.includes(signalAfterMatch)) {
        sentSignal = true
        child.kill(signalName)
      }
    })
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8') })
    child.on('error', reject)
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }))
    if (!signalAfterMatch) {
      child.stdin.end(lines.join('\n') + '\n')
    } else if (lines.length) {
      child.stdin.write(lines.join('\n') + '\n')
    }
  })
}

const bin = process.platform === 'darwin' ? findBinary() : null

test('hafa-tv-home probe --rehearse runs all 12 steps, shows QR before clock starts, warns not to share terminal, and writes 0600 file', {
  skip: !bin && 'hafa-tv-home Swift binary not built on this platform'
}, async t => {
  const outDir = mkdtempSync(join(tmpdir(), 'synthetic-probe-cli-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  chmodSync(outDir, 0o700)

  const answers = [
    '', '1', 'y',                       // Step 1
    '', '', '4', '', '4', '', '4', 'y', // Step 2 (load, menu, 30 s play)
    '', '4', '3', 'y',                  // Step 3 (pre-send 4=Jellyfin, YouTube from Jellyfin)
    '', '', '3', '1', 'y',              // Step 4 (YouTube 60 s + Return via Vizio Home)
    '',                                 // Step 5 enter
    '', '3', 'y',                       //   Disney+
    '', '3', 'y',                       //   Hulu
    '', '3', 'y',                       //   Peacock
    '', '3', 'y',                       //   Netflix
    '', '1', 'y',                       // Step 6 (Return from Netflix + arrow)
    '', 'y', '', '', '', '1', 'y',      // Step G1 (handoff + glyphs + keys/SSE + fetch + Back last + Home return)
    '', '', '1', 'y',                   // Step G2 (launch from Vizio Home + Home return)
    '', '', '1', 'y',                   // Step 8 (Jellyfin + Return via Vizio Home)
    '', '', '3', 'y',                   // Step 8b (Jellyfin OK -> immediately YouTube -> watch 15 s)
    '', '2', 'n',                       // Step 9 (power-on launch -> stays on bootHome)
    '', '', '4', 'y', '', '4', 'y'      // Step 7 (optional direct Jellyfin from Hafa TV & from YouTube)
  ]

  const res = await runCLI(bin, ['probe', '--rehearse', '--out', outDir], answers)
  assert.equal(res.code, 0, `stderr=${res.stderr}\nstdout=${res.stdout}`)
  assert.match(res.stdout, /PROBE SUMMARY \(completed\)/)
  assert.match(res.stdout, /Public-safe summary for issue #55/)
  assert.match(res.stdout, /Do NOT screenshot, copy, or share this terminal output\./)
  assert.match(res.stdout, /ONE-TIME PHONE LINK FOR STEP G1/)
  assert.match(res.stdout, /Throwaway HTTPS server stopped\./)

  // Item 13: QR code and phone link text MUST appear BEFORE Step 1 (before clock starts)
  const qrHeadingIdx = res.stdout.indexOf('ONE-TIME PHONE LINK FOR STEP G1')
  const step1Idx = res.stdout.indexOf('Step 1 [')
  assert.ok(qrHeadingIdx >= 0 && step1Idx > qrHeadingIdx, 'QR link must appear before Step 1')
  const preClockSection = res.stdout.slice(qrHeadingIdx, step1Idx)
  assert.ok(preClockSection.includes('█') || preClockSection.includes('▀') || preClockSection.includes('▄'),
    'Terminal QR block characters must appear before Step 1')
  assert.match(preClockSection, /https:\/\/placeholder\.shimizu-technology\.com:\d+\/phone\/[0-9a-f]{32}/)

  const files = readdirSync(outDir).filter(f => f.startsWith('probe-') && f.endsWith('.json'))
  assert.equal(files.length, 1)
  const recordPath = join(outDir, files[0])
  assert.equal(statSync(recordPath).mode & 0o7777, 0o600)

  const record = JSON.parse(readFileSync(recordPath, 'utf8'))
  assert.equal(record.rehearsal, true)
  assert.equal(record.outcome, 'completed')
  assert.deepEqual(record.steps.map(s => s.stepCode), ['1', '2', '3', '4', '5', '6', 'G1', 'G2', '8', '8b', '9', '7'])
  assert.ok(record.steps.every(s => s.status === 'completed'))
  const s5 = record.steps.find(s => s.id === 'step5')
  assert.deepEqual(s5.attempts.map(a => a.subLabel), ['Disney+', 'Hulu', 'Peacock', 'Netflix'])
  const s8b = record.steps.find(s => s.id === 'step8b')
  assert.equal(s8b.attempts[0].actionSent, 'YouTube')
  assert.equal(s8b.attempts[0].jellyfinOpenBegan, true)
  assert.equal(s8b.attempts[0].exactMatch, true)
  const sG1 = record.steps.find(s => s.id === 'stepG1')
  assert.equal(sG1.attempts[0].serverMetrics.tvLoaded, true)
  assert.equal(sG1.attempts[0].serverMetrics.capabilities.sseConnected, true)
  assert.equal(sG1.attempts[0].serverMetrics.sse.batchesDrawn, 5)
  assert.equal(sG1.attempts[0].serverMetrics.fetchLoop.batchesDrawn, 5)
  assert.deepEqual(sG1.attempts[0].serverMetrics.remoteKeys,
    ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', 'Back'])
  // Item 9: G1 recorded beforeHandoff, afterLoad, and atEnd
  const g1Phases = sG1.attempts[0].screenObservations.map(o => o.phase)
  assert.ok(g1Phases.includes('beforeHandoff') && g1Phases.includes('afterLoad') && g1Phases.includes('atEnd'))
  const sG2 = record.steps.find(s => s.id === 'stepG2')
  assert.equal(sG2.attempts[0].readingOnTestPage?.readingClass, 'testPage')
  assert.equal(sG2.attempts[0].exactMatch, true)
  assert.equal(sG2.attempts[0].homeBroughtHafaTVBack, true)
  assert.deepEqual(record.summary.phoneApps, ['YouTube', 'Disney+', 'Hulu', 'Peacock', 'Netflix'])
  assert.deepEqual(record.summary.excludedApps, ['Spotify'])
  assert.equal(record.summary.confirmationWindowSeconds, 10)
  assert.equal(record.summary.returnFromAppsOffered, true)
  assert.equal(record.summary.returnFromJellyfinOffered, true)
})

test('hafa-tv-home probe --rehearse handles SIGINT and SIGHUP cleanly and supports --resume --from', {
  skip: !bin && 'hafa-tv-home Swift binary not built on this platform'
}, async t => {
  for (const sig of ['SIGINT', 'SIGHUP']) {
    const outDir = mkdtempSync(join(tmpdir(), `synthetic-probe-${sig.toLowerCase()}-`))
    t.after(() => rmSync(outDir, { recursive: true, force: true }))
    chmodSync(outDir, 0o700)

    const res = await runCLI(bin, ['probe', '--rehearse', '--out', outDir], ['', '1', 'y'], {
      signalAfterMatch: 'Step 2 [',
      signalName: sig
    })
    assert.equal(res.code, 0, `${sig} stderr=${res.stderr}`)
    const files = readdirSync(outDir).filter(f => f.startsWith('probe-') && f.endsWith('.json'))
    assert.equal(files.length, 1)
    const recordPath = join(outDir, files[0])
    assert.equal(statSync(recordPath).mode & 0o7777, 0o600)
    const record = JSON.parse(readFileSync(recordPath, 'utf8'))
    assert.equal(record.outcome, 'cancelled')
    assert.equal(record.steps.find(s => s.id === 'step1').status, 'completed')
    assert.equal(record.steps.find(s => s.id === 'step5').status, 'notProven')

    // Resume from Step 9 keeping Step 1's recording in the exact same file
    if (sig === 'SIGHUP') {
      const resumed = await runCLI(bin, ['probe', '--rehearse', '--resume', recordPath, '--from', '9'], [
        '', '2', 'n', // Step 9
        's'           // Step 7 skip
      ])
      assert.equal(resumed.code, 0, `resume stderr=${resumed.stderr}\nstdout=${resumed.stdout}`)
      assert.equal(statSync(recordPath).mode & 0o7777, 0o600)
      const updated = JSON.parse(readFileSync(recordPath, 'utf8'))
      assert.equal(updated.steps.find(s => s.id === 'step1').status, 'completed')
      assert.equal(updated.steps.find(s => s.id === 'step9').status, 'completed')
      assert.equal(updated.steps.find(s => s.id === 'step7').status, 'notProven')
    }
  }
})

test('hafa-tv-home probe refuses invalid arguments', {
  skip: !bin && 'hafa-tv-home Swift binary not built on this platform'
}, async () => {
  for (const args of [
    ['probe'],
    ['probe', '--out', 'relative/path'],
    ['probe', '--unknown'],
    ['probe', '--rehearse', '--from', 'nope'],
    ['probe', '--out', '/tmp/a', '--resume', '/tmp/a/file.json']
  ]) {
    const res = await runCLI(bin, args, [])
    assert.notEqual(res.code, 0)
  }
})

test('PROBE.md stages the full single-commit asset list without mixing installed assets and asks for Back last in G1', () => {
  const probeDoc = readFileSync(join(process.cwd(), 'PROBE.md'), 'utf8')
  const installSh = readFileSync(join(process.cwd(), 'MacPairing/deploy/install-mini.sh'), 'utf8')

  // Item 16: never copy from installed/assets/*
  assert.ok(!probeDoc.includes('installed/assets/*'), 'PROBE.md must not copy from installed/assets/*')

  // Extract every asset listed in install-mini.sh's for loop
  const match = installSh.match(/for file in ([\s\S]*?); do/)
  assert.ok(match, 'install-mini.sh asset list found')
  const installAssets = match[1].replace(/\\\n/g, ' ').trim().split(/\s+/)
  const expectedAssets = [...installAssets, 'probe-server.mjs', 'probe-qr.mjs']
  for (const asset of expectedAssets) {
    assert.ok(existsSync(join(process.cwd(), asset)), `Repo asset missing: ${asset}`)
    assert.ok(probeDoc.includes(asset), `PROBE.md staging list missing asset: ${asset}`)
  }

  // Item 18: in Step G1, Back must be asked after Phase 2 scribbling
  const g1Start = probeDoc.indexOf('### Step G1')
  const g2Start = probeDoc.indexOf('### Step G2')
  assert.ok(g1Start > 0 && g2Start > g1Start)
  const g1Section = probeDoc.slice(g1Start, g2Start)
  const phase2Idx = g1Section.indexOf('Phase 2')
  const backLastIdx = g1Section.indexOf('press **Back**')
  assert.ok(phase2Idx > 0 && backLastIdx > phase2Idx, 'G1 must ask for Back after Phase 2 scribbling')

  // Rework 4 Item 16: two labelled windows (Admin for sudo, agent for the rest) and test Admin window before bootout
  assert.ok(probeDoc.includes('[Admin window]'), 'PROBE.md must label Admin window for sudo')
  assert.ok(probeDoc.includes('[agent window]'), 'PROBE.md must label agent window for non-sudo commands')
  const testAdminIdx = probeDoc.indexOf('sudo -v')
  const bootoutIdx = probeDoc.indexOf('sudo launchctl bootout')
  assert.ok(testAdminIdx > 0 && bootoutIdx > testAdminIdx, 'PROBE.md must test Admin window before stopping service')

  // Rework 4 Item 4: Step 9 requires bootHome (not "(or home)") and explains what a pass does/doesn't prove
  assert.ok(!probeDoc.includes('(or `home`)'), 'PROBE.md Step 9 must not accept home as first reading')
  assert.ok(probeDoc.includes('What a pass does and doesn\'t prove'), 'PROBE.md Step 9 must explain pass limits')

  // Rework 4 Item 21: Step 7 explains TV stays on Vizio Home while paused
  const s7Start = probeDoc.indexOf('### Step 7')
  const p3Start = probeDoc.indexOf('## Part 3')
  const s7Section = probeDoc.slice(s7Start, p3Start)
  assert.ok(s7Section.includes('stay on Vizio Home'), 'PROBE.md Step 7 must explain TV stays on Vizio Home until Enter')

  // Rework 4 Item 22: phone must scan again after --resume
  assert.ok(probeDoc.includes('scan the new QR code'), 'PROBE.md must tell the phone to scan again after resume')
})

test('closing the terminal (stdout + stdin closed + SIGHUP) and SIGKILL in the middle of a run leave clean state', {
  skip: !bin && 'hafa-tv-home Swift binary not built on this platform'
}, async t => {
  // 1) Closing terminal (closing stdout pipe + stdin + SIGHUP mid-run): must NOT crash with SIGPIPE/SIGABRT, must exit 0 & save 0600 JSON!
  {
    const outDir = mkdtempSync(join(tmpdir(), 'synthetic-probe-termclose-'))
    t.after(() => rmSync(outDir, { recursive: true, force: true }))
    chmodSync(outDir, 0o700)

    const child = spawn(bin, ['probe', '--rehearse', '--out', outDir], { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let closedTerminal = false
    const exited = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })))
    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8')
      if (!closedTerminal && stdout.includes('Step 2 [')) {
        closedTerminal = true
        // Simulate terminal closing abruptly: destroy stdout/stderr pipes, close stdin, send SIGHUP!
        child.stdout.destroy()
        child.stderr.destroy()
        child.stdin.end()
        child.kill('SIGHUP')
      }
    })
    child.stdin.write('\n1\ny\n')
    const { code, signal } = await exited
    assert.equal(signal, null, `Closing terminal must not crash with signal ${signal}`)
    assert.equal(code, 0, `Closing terminal must exit cleanly (0), got ${code}`)
    const files = readdirSync(outDir).filter(f => f.startsWith('probe-') && f.endsWith('.json'))
    assert.equal(files.length, 1)
    const recordPath = join(outDir, files[0])
    assert.equal(statSync(recordPath).mode & 0o7777, 0o600)
    const record = JSON.parse(readFileSync(recordPath, 'utf8'))
    assert.equal(record.steps.find(s => s.id === 'step1').status, 'completed')
  }

  // 2) SIGKILL mid-run (while probe-server is active in G1!): child probe-server must exit when parent pipe closes!
  {
    const outDir = mkdtempSync(join(tmpdir(), 'synthetic-probe-sigkill-'))
    t.after(() => rmSync(outDir, { recursive: true, force: true }))
    chmodSync(outDir, 0o700)

    const child = spawn(bin, ['probe', '--rehearse', '--out', outDir], { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let killed = false
    const exited = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })))
    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8')
      if (!killed && stdout.includes('ONE-TIME PHONE LINK (open/refresh on one phone):')) {
        killed = true
        child.kill('SIGKILL')
      }
    })
    // Advance quickly to Step G1 where the throwaway server is running
    child.stdin.write(['', '1', 'y', 's', 's', 's', 's', 's', ''].join('\n') + '\n')
    const { signal } = await exited
    assert.equal(signal, 'SIGKILL')
    // Prior Step 1 recording was already saved atomically with 0600 permissions before SIGKILL!
    const files = readdirSync(outDir).filter(f => f.startsWith('probe-') && f.endsWith('.json'))
    assert.equal(files.length, 1)
    const recordPath = join(outDir, files[0])
    assert.equal(statSync(recordPath).mode & 0o7777, 0o600)
    const record = JSON.parse(readFileSync(recordPath, 'utf8'))
    assert.equal(record.steps.find(s => s.id === 'step1').status, 'completed')
  }
})

test('validate CLI refuses missing or forbidden probePort with a clear REFUSED line', {
  skip: !bin && 'hafa-tv-home Swift binary not built on this platform'
}, async t => {
  const { writeFileSync, mkdirSync } = await import('node:fs')
  const base = mkdtempSync(join(tmpdir(), 'synthetic-probe-validate-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  chmodSync(base, 0o700)
  const stateDir = join(base, 'state')
  const photosDir = join(base, 'photos')
  mkdirSync(stateDir, { mode: 0o700 })
  mkdirSync(photosDir, { mode: 0o700 })
  const reviewFile = join(base, 'review.json')
  writeFileSync(reviewFile, JSON.stringify({
    launcherHost: 'placeholder.shimizu-technology.com',
    frontendAddress: '10.0.0.10',
    serverAddress: '10.0.0.30',
    operatorApproved: true,
    trustedLan: true,
    storageReviewed: true,
    provenanceVerified: true,
    licenseCompatible: true,
    browserCompatible: true,
    tvLayoutVerified: true,
    approvedVersion: '10.11.6'
  }), { mode: 0o600 })

  for (const probePort of [undefined, 8754]) {
    const cfgPath = join(base, `config-${probePort ?? 'missing'}.json`)
    const cfg = {
      hostname: 'placeholder.shimizu-technology.com',
      localAddress: '10.0.0.10',
      certificate: join(base, 'cert.pem'),
      key: join(base, 'key.pem'),
      jellyfinServer: '10.0.0.30',
      reviewFile,
      stateDir,
      photosDir
    }
    if (probePort !== undefined) cfg.probePort = probePort
    writeFileSync(cfgPath, JSON.stringify(cfg), { mode: 0o600 })
    const res = await runCLI(bin, ['--config', cfgPath, 'validate'], [])
    assert.notEqual(res.code, 0)
    assert.match(res.stderr, /REFUSED:.*probePort/)
  }
})
