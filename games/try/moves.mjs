// The storybook figure doing what people do, as a film: node games/try/moves.mjs out.mp4 [move ...]
//
// Three times the same person, as a camera sees them 6, 10 and 30 times a second, in whole percents and unsure about the last
// one. The lines beside each are what the camera said. Games are never like that: this is for looking at the figure alone.

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { MOVES, asSeen } from '../test-moves.mjs'
import { openBrowser } from '../test-browser.mjs'

const [out, ...only] = process.argv.slice(2)
if (!out?.endsWith('.mp4')) throw new Error('node games/try/moves.mjs out.mp4 [move ...]')
const RATE = 30
const LONG_MS = 2_600
const LOOKS = [6, 10, 30]
const read = name => readFileSync(new URL(`../storybook/${name}`, import.meta.url), 'utf8')

// All that the page needs: for every move and every camera its looks, one after the other.
const moves = Object.entries(MOVES).filter(([name]) => only.length === 0 || only.includes(name)).map(([name, joints]) => ({
  name,
  looks: LOOKS.map(hz => Array.from({ length: Math.ceil(LONG_MS * hz / 1000) + 1 }, (_, i) => asSeen(joints(i * 1000 / hz)))),
}))

const fonts = [['Fraunces', '900', 'fraunces-900'], ['DM Sans', '700', 'dm-sans-700']].map(([family, weight, file]) => ({ family, weight, bytes: readFileSync(new URL(`../storybook/fonts/${file}.woff2`, import.meta.url)).toString('base64') }))

async function paintMoves(moves, LOOKS, LONG_MS, fonts) {
  const story = window.HafaStory
  const canvas = document.body.appendChild(Object.assign(document.createElement('canvas'), { width: 1280, height: 720 }))
  const g = canvas.getContext('2d')
  for (const { family, bytes, ...how } of fonts) document.fonts.add(await new FontFace(family, Uint8Array.from(atob(bytes), c => c.charCodeAt(0)), how).load())
  const LINES = [[1, 2], [1, 3], [3, 5], [2, 4], [4, 6], [1, 7], [2, 8], [7, 8], [7, 9], [9, 11], [8, 10], [10, 12]]
  let who = null
  let last = -1
  window.paintOne = n => {
    const at = n * 1000 / 60
    const move = Math.min(moves.length - 1, Math.floor(at / LONG_MS))
    const ms = at - move * LONG_MS
    if (move !== last) { who = LOOKS.map(() => story.follower()); last = move }
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.fillStyle = story.paint.grad(g, 0, 0, 0, 720, [[0, '#5a4a63'], [0.72, '#d99a7c'], [0.721, '#caa06c'], [1, '#a5764f']])
    g.fillRect(0, 0, 1280, 720)
    story.words(g, moves[move].name, 64, 88, 52, { style: 'display' })
    LOOKS.forEach((hz, i) => {
      const x = 230 + i * 390
      const points = moves[move].looks[i][Math.floor(ms * hz / 1000)]
      const pose = who[i].see(points, at, 125 / 21)
      story.words(g, `${hz} looks a second`, x, 690, 28, { align: 'center' })
      story.paint.oval(g, x, 600, 84, 14, 'rgba(38,26,45,0.3)')
      if (pose) {
        g.save()
        g.translate(x, 598)
        g.scale(1.45, 1.45)
        story.figure([1, 4, 2][i]).draw(g, pose, { face: 'smile', at, seat: who[i].sits, look: who[i].look || 0 })
        g.restore()
      }
      g.save()
      g.translate(x + 158 - 480 * 0.3, 598 - 515 * 0.3)
      g.scale(0.3, 0.3)
      g.strokeStyle = g.fillStyle = 'rgba(255,242,209,0.85)'
      g.lineWidth = 8
      for (const [a, b] of LINES) if (points[a] && points[b]) { g.beginPath(); g.moveTo(...points[a]); g.lineTo(...points[b]); g.stroke() }
      if (points[0]) { g.beginPath(); g.arc(...points[0], 26, 0, 7); g.stroke() }
      g.restore()
    })
  }
  window.paintSome = (from, to) => {
    const some = []
    for (let n = from; n < to; n++) { window.paintOne(n); if (n % 2 === 0) some.push(canvas.toDataURL('image/jpeg', 0.9).slice(23)) }
    return some
  }
}

const after = []
const browser = await openBrowser({ after: run => after.push(run), diagnostic: console.error })
try {
  const page = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
  for (const name of ['paint.js', 'figure.js', 'stage.js']) await page.run(`${read(name)};1`)
  await page.run(`(${paintMoves})(${JSON.stringify(moves)}, ${JSON.stringify(LOOKS)}, ${LONG_MS}, ${JSON.stringify(fonts)})`)
  const film = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-r', String(RATE), '-i', '-', '-c:v', 'libx264', '-crf', '27', '-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] })
  const all = Math.floor(moves.length * LONG_MS * 60 / 1000)
  for (let from = 0; from < all; from += 60) {
    for (const picture of await page.run(`paintSome(${from}, ${Math.min(all, from + 60)})`)) if (!film.stdin.write(Buffer.from(picture, 'base64'))) await once(film.stdin, 'drain')
  }
  film.stdin.end()
  const [code, signal] = await once(film, 'close')
  if (code !== 0) throw new Error(`ffmpeg ended with ${signal ?? code}, so ${out} isn't whole`)
  console.log(`${out}: ${moves.length} moves, ${all / 60} s`)
} finally { for (const run of after.reverse()) await run() }
