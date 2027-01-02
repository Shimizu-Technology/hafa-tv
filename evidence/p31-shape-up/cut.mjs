#!/usr/bin/env node
// A film from what evening.mjs --film left: at each sixtieth of a second the newest picture there was, nothing made up in between.
//   node evidence/p31-shape-up/cut.mjs film.mp4 folder:from:to [folder:from:to ...]     seconds since the recording began; the parts follow each other
import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { even } from '../../games/test-show.mjs'

const [film, ...parts] = process.argv.slice(2), made = []
for (const [i, part] of parts.entries()) {
  const [folder, from, to] = part.split(':'), times = JSON.parse(readFileSync(join(folder, 'stage.json')))
  made[i] = `${resolve(film)}.${i}.mp4`
  await even(join(folder, 'stage.h264'), times, [1920, 1080], times[0] + from * 1000, times[0] + to * 1000, made[i])
}
execFileSync('ffmpeg', ['-v', 'error', '-y', ...made.flatMap(path => ['-i', path]), '-filter_complex', `${made.map((_, i) => `[${i}:v]`).join('')}concat=n=${made.length}:v=1:a=0`, '-an', '-c:v', 'libx264', '-threads', '3', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', film])
for (const path of made) rmSync(path)
process.exit()
