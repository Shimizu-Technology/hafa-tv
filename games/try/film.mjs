// The film: the TV beside every phone, on one clock. Each page sends a picture when something changes,
// and ffmpeg lays them side by side at the end. The same layout makes one sheet of all screens for a stage.

import { execFile } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const [WIDTH, HEIGHT] = [1920, 1080]
const GAP = 12
const FRAMES_A_SECOND = 10

export async function hasFfmpeg() {
  return run('ffmpeg', ['-version']).then(() => true, () => false)
}

// The TV on the left as big as it can be, the phones in one or two rows on the right.
export function layout(phones) {
  const rows = phones > 3 ? 2 : 1
  const across = Math.ceil(phones / rows)
  const tall = Math.floor((HEIGHT - GAP * (rows + 1)) / rows)
  const wide = Math.min(Math.floor(tall * 0.47), Math.floor((WIDTH * 0.42) / across) - GAP)
  const side = across * (wide + GAP)
  const tvWide = WIDTH - side - GAP * 2
  const even = n => Math.floor(n / 2) * 2
  const tv = { x: GAP, y: 0, w: even(tvWide), h: even(tvWide * 9 / 16) }
  tv.y = even((HEIGHT - tv.h) / 2)
  return [tv, ...Array.from({ length: phones }, (_, i) => ({
    x: even(WIDTH - side + (i % across) * (wide + GAP)),
    y: even(GAP + Math.floor(i / across) * (tall + GAP)),
    w: even(wide),
    h: even(tall),
  }))]
}

// One picture laid on another, from a plain background up. (xstack loses time when its inputs start apart.)
function overlay(boxes) {
  const parts = [`color=0x202a33:s=${WIDTH}x${HEIGHT}:r=${FRAMES_A_SECOND}[on0]`]
  boxes.forEach(({ x, y, w, h }, i) => {
    parts.push(`[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,setsar=1[screen${i}]`)
    parts.push(`[on${i}][screen${i}]overlay=${x}+(${w}-w)/2:${y}+(${h}-h)/2:eof_action=repeat[on${i + 1}]`)
  })
  return parts.join(';')
}

export async function sheet(files, to) {
  const boxes = layout(files.length - 1)
  await run('ffmpeg', ['-y', '-loglevel', 'error', ...files.flatMap(file => ['-i', file]),
    '-filter_complex', overlay(boxes), '-map', `[on${files.length}]`, '-frames:v', '1', '-update', '1', to])
}

export function startFilm(screens, folder) {
  mkdirSync(folder, { recursive: true })
  const startedAt = Date.now()
  let rolling = true
  const writing = [] // The game server runs in this process, so it never waits for a picture.
  const reels = screens.map((screen, i) => ({ screen, i, frames: [], stop: async () => {} }))

  function keep(reel, bytes) {
    if (!rolling) return
    const file = join(folder, `${reel.i}-${String(reel.frames.length).padStart(5, '0')}.jpg`)
    writing.push(writeFile(file, bytes))
    reel.frames.push({ at: Date.now(), file })
  }

  async function roll(reel) {
    const { screen } = reel
    if (screen.webkit) { // It can't send pictures by itself, so it's asked twice a second.
      const loop = (async () => {
        while (rolling) {
          await screen.page.screenshot({ type: 'jpeg', quality: 70, scale: 'css', caret: 'initial', timeout: 5_000 }).then(bytes => keep(reel, bytes), () => {})
          await new Promise(resolve => setTimeout(resolve, 500))
        }
      })()
      reel.stop = () => loop
      return
    }
    const session = await screen.context.newCDPSession(screen.page)
    session.on('Page.screencastFrame', ({ data, sessionId }) => {
      keep(reel, Buffer.from(data, 'base64'))
      setTimeout(() => session.send('Page.screencastFrameAck', { sessionId }).catch(() => {}), 1_000 / FRAMES_A_SECOND)
    })
    await session.send('Page.startScreencast', {
      format: 'jpeg', quality: 70, maxWidth: screen.phone ? 540 : 1_280, maxHeight: screen.phone ? 1_000 : 720,
    })
    reel.stop = () => session.detach().catch(() => {})
  }

  const ready = Promise.all(reels.map(roll))
  return {
    ready,
    // The page of this screen is another one now (a second tab).
    again: async screen => {
      const reel = reels.find(other => other.screen === screen)
      if (!reel) return
      await reel.stop()
      await roll(reel)
    },
    // Returns what makes the film, for after the last game: it takes the whole computer for a while, and a TV
    // that the server doesn't hear for nine seconds is gone, and the room with it.
    async stop() {
      const endedAt = Date.now()
      rolling = false
      await Promise.all(reels.map(reel => reel.stop()))
      await Promise.all(writing)
      const lists = reels.filter(({ frames }) => frames.length > 0).map(({ frames, i }) => {
        const shown = frames.map(({ at, file }, n) => {
          const from = n === 0 ? startedAt : at
          const seconds = Math.max(0.001, ((frames[n + 1]?.at ?? endedAt) - from) / 1_000)
          return `file '${file}'\nduration ${seconds.toFixed(3)}`
        })
        const list = join(folder, `${i}.txt`)
        writeFileSync(list, `${shown.join('\n')}\nfile '${frames.at(-1).file}'\n`)
        return list
      })
      if (lists.length !== screens.length) throw new Error('A screen sent no pictures, so there is no film')
      // A page now and then sends a picture of another size. Without -reinit_filter 0 every screen that
      // isn't changing goes blank then.
      return async to => {
        await run('ffmpeg', ['-y', '-loglevel', 'error', '-filter_complex_threads', '2',
          ...lists.flatMap(list => ['-threads', '1', '-reinit_filter', '0', '-f', 'concat', '-safe', '0', '-i', list]),
          '-filter_complex', overlay(layout(screens.length - 1)), '-map', `[on${screens.length}]`, '-t', String((endedAt - startedAt) / 1_000),
          '-threads', '4', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '27', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', to], { maxBuffer: 1 << 24 })
        rmSync(folder, { recursive: true, force: true })
      }
    },
  }
}
