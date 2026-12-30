import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { pretendPage } from '../../pretend-tv.mjs'
import { ARC, GOAL } from './rules.mjs'

test('an undecided ball goes into the net and a late goal continues from that spot', () => {
  const { window } = pretendPage()
  let panel
  window.HafaBody = { add: (_, game) => { panel = game } }
  for (const file of ['../../body/art.js', './screen.js']) {
    runInNewContext(readFileSync(new URL(file, import.meta.url), 'utf8'), window)
  }
  const drawn = (width, height, paint) => {
    const canvas = window.document.createElement('canvas')
    Object.assign(canvas, { width, height })
    paint(canvas.getContext('2d'))
    return canvas
  }
  panel.mount({ art: window.HafaBodyArt, still: false, write() {}, fit() {}, drawn })
  const g = window.document.createElement('canvas').getContext('2d')
  const balls = []
  let position
  g.translate = (x, y) => { position = [x, y] }
  g.drawImage = (image, x, y, width) => {
    if (image.width === 108 && image.height === 132) balls.push({ position, width })
  }
  const impact = 3200, verdict = impact + 720
  const shot = [1, 0, ARC, 0, 1100, 2200, impact, 0]
  const paint = (ms, out = 0, ended = 0) => {
    balls.length = 0
    const newest = [[0, 0, 1, 1, 18], [[shot, [[615, 145, out, ended, 0]]]]]
    panel.draw(g, { newest, ms, people: [] })
    assert.equal(balls.length, 1, 'exactly one ball in the shot')
    return balls[0]
  }

  const arrival = paint(impact)
  const waiting = paint(verdict)
  assert.ok(waiting.position[1] > arrival.position[1] + 20, 'the ball drifts down into the net')
  assert.ok(waiting.width < arrival.width * 0.8, 'the ball gets smaller while awaiting the verdict')
  assert.deepEqual(paint(verdict, GOAL, verdict), waiting, 'a late goal starts from the painted position')
})
