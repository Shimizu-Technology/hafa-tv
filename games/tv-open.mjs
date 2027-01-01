// Says to this Mac that the games are open on the TV, with a file beside the control socket: `tv-open` is there and no older
// than RENEW_MS while they are, and gone otherwise. Its reader takes an old one for none, so a server that's killed or hangs says
// nothing for long. Nothing depends on anybody reading it. games/deploy/quiet-radio.sh does, and turns a radio off meanwhile.

import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const TV_OPEN_NAME = 'tv-open'
export const RENEW_MS = 15_000

export function startTvOpen({ dir, isOpen, report = () => {}, now = () => performance.now(), everyMs = 1_000 }) {
  const path = join(dir, TV_OPEN_NAME)
  let writtenAt = null
  let hasFailed = false
  const away = () => { try { rmSync(path, { force: true }) } catch { /* It gets old by itself. */ } }

  function look() {
    if (!isOpen()) {
      if (writtenAt !== null) away()
      writtenAt = null
      return
    }
    if (writtenAt !== null && now() - writtenAt < RENEW_MS) return
    writtenAt = now()
    try {
      writeFileSync(path, 'open\n', { mode: 0o600 })
    } catch {
      if (!hasFailed) report('gamesTvOpenFailed')
      hasFailed = true
    }
  }

  away() // From a server that was killed.
  const timer = setInterval(look, everyMs)
  timer.unref()
  return {
    look,
    close() {
      clearInterval(timer)
      away()
    },
  }
}
