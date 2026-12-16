// Test-only stand-in for operator.mjs, launched by OperatorEndToEndTests through HostProcess.
// It runs the real channel, rehearsal and journal over the Mac's stdin and stdout.
// No listener, socket, settings file or TV transport. An in-process signed viewer plays the page.
import { basename, join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import { generateKeyPairSync, sign } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { channel } from '../../../../operator.mjs'
import { rehearsal, privateJournal } from '../../../../rehearsal.mjs'

// The Swift test expects the opening reply to arrive after the Mac's three-second action timeout.
const HOLD = 4500
const { HOME, NAME } = process.env
// Only a disposable home from the test. Never the operator's own journal.
if (!HOME || !basename(HOME).startsWith('hafatv-e2e-') || NAME !== 'launcher.example.test') process.exit(1)

// Each launch in one test shares the home. The count picks this process's part of the script.
const counter = join(HOME, 'fixture-runs')
let run = 1
try { run = Number(readFileSync(counter, 'utf8')) + 1 } catch {}
writeFileSync(counter, String(run))
const plan = { 1: { hold: true, tile: 'Netflix' }, 2: { tile: 'Jellyfin' } }[run] ?? {}

const journal = privateJournal()
let hold = plan.hold
const store = {
  load: journal.load,
  // On a fresh journal the first save is Start's pending record. Delay its reply, not the write.
  async save(value) {
    await journal.save(value)
    if (hold) { hold = false; await delay(HOLD) }
  },
  close: () => journal.close()
}

const origin = 'https://' + NAME + ':8754'
const trial = await rehearsal({ origin, store, report: () => {} })

// Any broken page expectation becomes a malformed line, which the Mac treats as a violation.
const fail = () => process.stdout.write('fixture-failure\n')

function viewer() {
  const start = trial.page.begin()
  if (!start) return null
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  let next = start.challenge
  return async event => {
    const data = Buffer.from(JSON.stringify([origin, start.id, next, event]))
    const sig = sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64')
    const reply = await trial.page.submit([event, event === 'focus' ? pub : null, sig])
    if (reply?.challenge) next = reply.challenge
    return reply
  }
}

let waits = 0, page = null, chose = false
async function react(state) {
  if (state === 'waiting' && ++waits === 1 && plan.tile) {
    page = viewer()
    if ((await page?.('focus'))?.state !== 'comparing') fail()
  } else if (state === 'waiting' && page) {
    // Relaunch replaced the session. The earlier page cannot reach the new attempt.
    if (await page(plan.tile) !== null) fail()
  } else if (state === 'active' && page && !chose) {
    chose = true
    if ((await page(plan.tile))?.state !== 'simulated') fail()
    // One selection per screen. Duplicate OK and a fresh enrollment both fail.
    if (await page(plan.tile) !== null || trial.page.begin() !== null) fail()
  }
}

const output = new PassThrough()
output.on('data', chunk => {
  process.stdout.write(chunk)
  for (const text of chunk.toString('latin1').split('\n').filter(Boolean)) {
    react(JSON.parse(text).state).catch(fail)
  }
})
const session = channel({ trial, input: process.stdin, output })
session.done.then(code => { process.exitCode = code })
setTimeout(session.stop, 60000).unref()
