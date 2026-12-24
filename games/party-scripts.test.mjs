import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
const SERVE_SH = path.join(MODULE_DIR, 'party/serve.sh')
const SHOW_SH = path.join(MODULE_DIR, 'party/show.sh')

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(predicate, label, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await delay(50)
  }
  throw new Error(`Timed out waiting for: ${label}`)
}

function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function writeExecutable(filePath, content) {
  fs.writeFileSync(filePath, content, { mode: 0o755 })
}

async function pickFreePort() {
  for (let tries = 0; tries < 20; tries++) {
    const srv = net.createServer()
    await new Promise((resolve, reject) => {
      srv.once('error', reject)
      srv.listen(0, '127.0.0.1', resolve)
    })
    const port = srv.address().port
    await new Promise(resolve => srv.close(resolve))
    if (port < 8753 || port > 8757) return port
  }
  throw new Error('Could not find free non-reserved port')
}

function makeFakeTools(binDir, logFile, sshCountFile, pidsDir) {
  writeExecutable(path.join(binDir, 'caffeinate'), `#!/usr/bin/env bash
echo "caffeinate:$*" >> "${logFile}"
echo "$$" > "${pidsDir}/caffeinate.pid"
trap 'echo "caffeinate-term:$$" >> "${logFile}"; exit 0' TERM INT
while true; do sleep 5 & wait $!; done
`)

  writeExecutable(path.join(binDir, 'ssh'), `#!/usr/bin/env bash
c=0
if [ -f "${sshCountFile}" ]; then c="$(cat "${sshCountFile}")"; fi
c=$((c + 1))
echo "$c" > "${sshCountFile}"
echo "ssh:$c:$*" >> "${logFile}"
echo "$$" > "${pidsDir}/ssh-$c.pid"
if [ "$c" -eq 1 ]; then
  exit 255
fi
trap 'echo "ssh-term:$c:$$" >> "${logFile}"; exit 0' TERM INT
while true; do sleep 5 & wait $!; done
`)

  writeExecutable(path.join(binDir, 'google-chrome'), `#!/usr/bin/env bash
echo "chrome:$*" >> "${logFile}"
echo "$$" > "${pidsDir}/chrome.pid"
trap 'echo "chrome-term:$$" >> "${logFile}"; exit 0' TERM INT
while true; do sleep 5 & wait $!; done
`)
}

test('party scripts pass bash -n and are executable', () => {
  for (const script of [SERVE_SH, SHOW_SH]) {
    execFileSync('/bin/bash', ['-n', script])
    const stat = fs.statSync(script)
    assert.ok((stat.mode & 0o111) !== 0, `${script} must be executable`)
    const src = fs.readFileSync(script, 'utf8')
    assert.doesNotMatch(src, /\bdeclare\s+-A\b|\breadarray\b|\bmapfile\b|\bwait\s+-n\b/)
  }
  const showSrc = fs.readFileSync(SHOW_SH, 'utf8')
  assert.doesNotMatch(showSrc, /HAFA_GAMES_BROWSER_DELAY/)
})

test('serve.sh restarts stopped server, survives nohup + SIGHUP, and stops both on SIGTERM', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hafa-serve-test-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

  const logFile = path.join(tmpDir, 'runs.log')
  const pidFile = path.join(tmpDir, 'child.pid')
  const countFile = path.join(tmpDir, 'count')
  const fakeServer = path.join(tmpDir, 'fake-server.mjs')

  // First run exits on its own; second run stays up until SIGTERM and logs exit.
  fs.writeFileSync(fakeServer, `
    import fs from 'node:fs'
    const count = fs.existsSync(${JSON.stringify(countFile)})
      ? Number(fs.readFileSync(${JSON.stringify(countFile)}, 'utf8')) + 1
      : 1
    fs.writeFileSync(${JSON.stringify(countFile)}, String(count))
    fs.appendFileSync(${JSON.stringify(logFile)}, 'start:' + count + ':' + process.pid + '\\n')
    fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
    if (count === 1) {
      process.exit(1)
    }
    process.on('SIGHUP', () => {})
    process.on('SIGTERM', () => {
      fs.appendFileSync(${JSON.stringify(logFile)}, 'term:' + count + ':' + process.pid + '\\n')
      process.exit(0)
    })
    setInterval(() => {}, 1000)
  `)

  // Simulate nohup / closed terminal: detached, closed stdio, and SIGHUP sent to both script and child
  const proc = spawn('/bin/bash', [SERVE_SH], {
    stdio: ['ignore', 'ignore', 'ignore'],
    detached: true,
    env: {
      ...process.env,
      HAFA_GAMES_NODE: process.execPath,
      HAFA_GAMES_SERVER: fakeServer,
      HAFA_GAMES_RESTART_DELAY: '0.2',
    },
  })
  t.after(() => {
    try { process.kill(proc.pid, 'SIGKILL') } catch {}
  })

  await waitFor(
    () => fs.existsSync(logFile) && fs.readFileSync(logFile, 'utf8').includes('start:2:'),
    'serve.sh restarts server after exit',
  )

  const childPid = Number(fs.readFileSync(pidFile, 'utf8').trim())
  process.kill(proc.pid, 'SIGHUP')
  process.kill(childPid, 'SIGHUP')
  await delay(200)
  assert.equal(isAlive(proc.pid), true, 'serve.sh stays alive after SIGHUP')
  assert.equal(isAlive(childPid), true, 'server child stays alive after SIGHUP')

  const exitPromise = new Promise(resolve => proc.once('exit', (code, signal) => resolve({ code, signal })))
  process.kill(proc.pid, 'SIGTERM')
  await exitPromise
  await waitFor(() => !isAlive(childPid), 'child server stopped after SIGTERM')

  const log = fs.readFileSync(logFile, 'utf8')
  assert.match(log, /start:1:/)
  assert.match(log, /start:2:/)
  assert.match(log, new RegExp(`term:2:${childPid}`))
})

test('show.sh starts caffeinate, retries ssh tunnel, opens Chrome once port answers, and Ctrl-C cleans only what it started', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hafa-show-test-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

  const binDir = path.join(tmpDir, 'bin')
  fs.mkdirSync(binDir)
  const logFile = path.join(tmpDir, 'calls.log')
  const sshCountFile = path.join(tmpDir, 'ssh.count')
  const pidsDir = path.join(tmpDir, 'pids')
  fs.mkdirSync(pidsDir)

  // Missing argument exits non-zero
  const bad = spawn('/bin/bash', [SHOW_SH], { stdio: 'ignore' })
  const badCode = await new Promise(resolve => bad.once('exit', code => resolve(code)))
  assert.equal(badCode, 2)

  makeFakeTools(binDir, logFile, sshCountFile, pidsDir)

  // Ephemeral local HTTP server (never binds 8753..8757)
  const testPort = await pickFreePort()
  const readyServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end('ok')
  })
  await new Promise(resolve => readyServer.listen(testPort, '127.0.0.1', resolve))
  t.after(() => readyServer.close())

  // Start an unrelated decoy process to prove show.sh only stops its own children
  const decoyScript = path.join(tmpDir, 'decoy-caffeinate')
  writeExecutable(decoyScript, `#!/usr/bin/env bash
while true; do sleep 5 & wait $!; done
`)
  const decoy = spawn(decoyScript, [], { stdio: 'ignore' })
  t.after(() => {
    try { process.kill(decoy.pid, 'SIGKILL') } catch {}
  })

  const proc = spawn('/bin/bash', [SHOW_SH, 'party-host.example'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
      HAFA_GAMES_PORT: String(testPort),
      HAFA_GAMES_RETRY_DELAY: '0.2',
    },
  })
  t.after(() => {
    try { process.kill(proc.pid, 'SIGKILL') } catch {}
  })

  await waitFor(
    () => {
      if (!fs.existsSync(logFile)) return false
      const text = fs.readFileSync(logFile, 'utf8')
      return text.includes('caffeinate:-d') && text.includes('ssh:2:') && text.includes('chrome:')
    },
    'show.sh started caffeinate, retried ssh, and opened chrome',
  )

  const logBeforeStop = fs.readFileSync(logFile, 'utf8')
  const expectedSshArgs = `-N -o ServerAliveInterval=5 -o ServerAliveCountMax=2 -o ExitOnForwardFailure=yes -L ${testPort}:127.0.0.1:${testPort} party-host.example`
  assert.ok(logBeforeStop.includes(`ssh:1:${expectedSshArgs}`), `unexpected ssh args:\n${logBeforeStop}`)
  assert.ok(logBeforeStop.includes(`ssh:2:${expectedSshArgs}`), `expected ssh retry:\n${logBeforeStop}`)

  const chromeLine = logBeforeStop.split('\n').find(l => l.startsWith('chrome:'))
  assert.ok(chromeLine, 'expected chrome invocation')
  assert.match(chromeLine, new RegExp(`--app=http://127\\.0\\.0\\.1:${testPort}/`))
  assert.match(chromeLine, /--no-first-run --no-default-browser-check/)
  assert.match(chromeLine, /--start-fullscreen/)
  const profileMatch = chromeLine.match(/--user-data-dir=(\S+)/)
  assert.ok(profileMatch, 'expected --user-data-dir=<temp>')
  const profileDir = profileMatch[1]
  assert.equal(fs.existsSync(profileDir), true, 'temp Chrome profile dir exists while running')

  const caffeinatePid = Number(fs.readFileSync(path.join(pidsDir, 'caffeinate.pid'), 'utf8').trim())
  const ssh2Pid = Number(fs.readFileSync(path.join(pidsDir, 'ssh-2.pid'), 'utf8').trim())
  const chromePid = Number(fs.readFileSync(path.join(pidsDir, 'chrome.pid'), 'utf8').trim())

  const exitPromise = new Promise(resolve => proc.once('exit', (code, signal) => resolve({ code, signal })))
  process.kill(proc.pid, 'SIGINT')
  const { code } = await exitPromise
  assert.equal(code, 0)

  await waitFor(
    () => !isAlive(caffeinatePid) && !isAlive(ssh2Pid) && !isAlive(chromePid),
    'all started processes exited on Ctrl-C',
  )
  assert.equal(fs.existsSync(profileDir), false, 'temp Chrome profile dir removed on exit')
  assert.equal(isAlive(decoy.pid), true, 'unrelated process was NOT touched')
})

test('show.sh waits to open Chrome until the forwarded port answers, retrying ssh meanwhile', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hafa-show-delayed-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

  const binDir = path.join(tmpDir, 'bin')
  fs.mkdirSync(binDir)
  const logFile = path.join(tmpDir, 'calls.log')
  const sshCountFile = path.join(tmpDir, 'ssh.count')
  const pidsDir = path.join(tmpDir, 'pids')
  fs.mkdirSync(pidsDir)
  makeFakeTools(binDir, logFile, sshCountFile, pidsDir)

  const testPort = await pickFreePort()
  let stderr = ''
  const proc = spawn('/bin/bash', [SHOW_SH, 'delayed-host.example'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
      HAFA_GAMES_PORT: String(testPort),
      HAFA_GAMES_RETRY_DELAY: '0.2',
    },
  })
  proc.stderr.on('data', chunk => { stderr += String(chunk) })
  t.after(() => {
    try { process.kill(proc.pid, 'SIGKILL') } catch {}
  })

  // While the port is NOT listening yet: wait message printed once, ssh already retried, Chrome NOT launched!
  await waitFor(
    () => stderr.includes('Waiting for the game server') && fs.existsSync(logFile) && fs.readFileSync(logFile, 'utf8').includes('ssh:2:'),
    'waiting message and ssh retry while port is down',
  )
  await delay(2200)
  assert.equal(
    (stderr.match(/Waiting for the game server/g) || []).length,
    1,
    `expected waiting line printed once, got stderr: ${stderr}`,
  )
  assert.equal(
    fs.readFileSync(logFile, 'utf8').includes('chrome:'),
    false,
    'Chrome must not open before the port answers',
  )

  // Now bring the port up after a few seconds -> Chrome opens promptly!
  const delayedServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end('ready')
  })
  await new Promise(resolve => delayedServer.listen(testPort, '127.0.0.1', resolve))
  t.after(() => delayedServer.close())

  await waitFor(
    () => fs.readFileSync(logFile, 'utf8').includes('chrome:'),
    'Chrome opened once port answered',
    5000,
  )

  const exitPromise = new Promise(resolve => proc.once('exit', code => resolve(code)))
  process.kill(proc.pid, 'SIGINT')
  assert.equal(await exitPromise, 0)
})
