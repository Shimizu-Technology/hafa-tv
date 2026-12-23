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

function runCLI(bin, args, lines = [], { sigintAfterMatch = null } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let sentSigint = false
    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8')
      if (sigintAfterMatch && !sentSigint && stdout.includes(sigintAfterMatch)) {
        sentSigint = true
        child.kill('SIGINT')
      }
    })
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8') })
    child.on('error', reject)
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }))
    if (!sigintAfterMatch) {
      child.stdin.end(lines.join('\n') + '\n')
    } else if (lines.length) {
      child.stdin.write(lines.join('\n') + '\n')
    }
  })
}

const bin = process.platform === 'darwin' ? findBinary() : null

test('hafa-tv-home probe --rehearse runs all 12 steps (1..6, G1, G2, 8, 8b, 9, optional 7) and writes 0600 file', {
  skip: !bin && 'hafa-tv-home Swift binary not built on this platform'
}, async t => {
  const outDir = mkdtempSync(join(tmpdir(), 'synthetic-probe-cli-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  chmodSync(outDir, 0o700)

  const answers = [
    '', '1', 'y',                       // Step 1
    '', '', '4', '', '4', '', '4', 'y', // Step 2 (load, menu, 30 s play)
    '', '3', 'y',                       // Step 3 (YouTube from Jellyfin)
    '', '', '3', '1', 'y',              // Step 4 (YouTube 60 s + Return via Vizio Home)
    '',                                 // Step 5 enter
    '', '3', 'y',                       //   Disney+
    '', '3', 'y',                       //   Hulu
    '', '3', 'y',                       //   Peacock
    '', '3', 'y',                       //   Netflix
    '', '1', 'y',                       // Step 6 (Return from Netflix + arrow)
    '', 'y', '', '', '1', 'y',          // Step G1 (handoff + keys + glyphs + SSE + fetch + Home return)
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
  assert.match(res.stdout, /ONE-TIME PHONE LINK/)
  assert.match(res.stdout, /Throwaway HTTPS server stopped\./)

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
  assert.equal(s8b.attempts[0].exactMatch, true)
  const sG1 = record.steps.find(s => s.id === 'stepG1')
  assert.equal(sG1.attempts[0].serverMetrics.tvLoaded, true)
  assert.equal(sG1.attempts[0].serverMetrics.capabilities.sseConnected, true)
  assert.equal(sG1.attempts[0].serverMetrics.sse.batchesDrawn, 5)
  assert.equal(sG1.attempts[0].serverMetrics.fetchLoop.batchesDrawn, 5)
  assert.deepEqual(sG1.attempts[0].serverMetrics.remoteKeys,
    ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', 'Back'])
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

test('hafa-tv-home probe --rehearse handles SIGINT cleanly and marks remaining steps notProven', {
  skip: !bin && 'hafa-tv-home Swift binary not built on this platform'
}, async t => {
  const outDir = mkdtempSync(join(tmpdir(), 'synthetic-probe-sigint-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))
  chmodSync(outDir, 0o700)

  const res = await runCLI(bin, ['probe', '--rehearse', '--out', outDir], ['', '1', 'y'], {
    sigintAfterMatch: 'Step 2 ['
  })
  assert.equal(res.code, 0, `stderr=${res.stderr}`)
  const files = readdirSync(outDir).filter(f => f.startsWith('probe-') && f.endsWith('.json'))
  assert.equal(files.length, 1)
  const recordPath = join(outDir, files[0])
  assert.equal(statSync(recordPath).mode & 0o7777, 0o600)
  const record = JSON.parse(readFileSync(recordPath, 'utf8'))
  assert.equal(record.outcome, 'cancelled')
  assert.equal(record.steps.find(s => s.id === 'step1').status, 'completed')
  assert.equal(record.steps.find(s => s.id === 'step5').status, 'notProven')
})

test('hafa-tv-home probe refuses invalid arguments', {
  skip: !bin && 'hafa-tv-home Swift binary not built on this platform'
}, async () => {
  for (const args of [['probe'], ['probe', '--out', 'relative/path'], ['probe', '--unknown']]) {
    const res = await runCLI(bin, args, [])
    assert.notEqual(res.code, 0)
  }
})
