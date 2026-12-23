import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DRAW_BURST,
  MAX_DRAWING_LINES,
  MAX_DRAWING_POINTS,
  MAX_POINTS_PER_BATCH,
  PAGE_FULL_MESSAGE,
  applyDrawBatch,
  clearDrawing,
  createDrawing,
  drawerCanvasStatus,
  drawingSnapshot,
} from './drawing.mjs'

test('drawing store accepts valid strokes, extends across batches, and snapshots for a new TV stream', () => {
  let d = createDrawing(1000)

  const b1 = applyDrawBatch(d, {
    seq: 1,
    ops: [{ op: 'start', color: 0, points: [[0, 0], [4, 0], [8, 0]] }],
  }, 1000)
  assert.equal(b1.ok, true)
  assert.equal(b1.duplicate, false)
  assert.equal(b1.expectedSeq, 2)
  assert.equal(b1.pointsAdded, 3)
  d = b1.drawing

  // Extend across batch boundary, then end and start second line in color 5
  const b2 = applyDrawBatch(d, {
    seq: 2,
    ops: [
      { op: 'extend', points: [[12, 0], [16, 4]] },
      { op: 'end' },
      { op: 'start', color: 5, points: [[1000, 1000]] },
    ],
  }, 1100)
  assert.equal(b2.ok, true)
  assert.equal(b2.pointsAdded, 3)
  d = b2.drawing

  const snap = drawingSnapshot(d)
  assert.equal(snap.lastSeq, 2)
  assert.equal(snap.pointCount, 6)
  assert.equal(snap.lineCount, 2)
  assert.equal(snap.maxPoints, 8000)
  assert.equal(snap.maxLines, 200)
  assert.equal(snap.full, false)
  assert.deepEqual(snap.lines, [
    { color: 0, points: [[0, 0], [4, 0], [8, 0], [12, 0], [16, 4]] },
    { color: 5, points: [[1000, 1000]] },
  ])

  // Mutating snapshot does not mutate internal store
  snap.lines[0].points.push([999, 999])
  assert.equal(drawingSnapshot(d).lines[0].points.length, 5)
})

test('repeated batches are ignored by number, gaps get 409 with expectedSeq, and Clear preserves lastSeq', () => {
  let d = createDrawing(0)
  d = applyDrawBatch(d, { seq: 1, ops: [{ op: 'start', color: 1, points: [[10, 10], [20, 10]] }] }, 0).drawing
  d = applyDrawBatch(d, { seq: 2, ops: [{ op: 'extend', points: [[30, 10]] }] }, 100).drawing

  // Repeated batch 1 and 2 are acknowledged but not redrawn
  const rep = applyDrawBatch(d, { seq: 1, ops: [{ op: 'start', color: 2, points: [[50, 50]] }] }, 200)
  assert.equal(rep.ok, true)
  assert.equal(rep.duplicate, true)
  assert.equal(rep.pointsAdded, 0)
  assert.equal(rep.expectedSeq, 3)
  assert.equal(rep.drawing.pointCount, 3)
  d = rep.drawing

  // Gap (seq 4 when 3 expected) -> 409 with expectedSeq: 3
  const gap = applyDrawBatch(d, { seq: 4, ops: [{ op: 'start', color: 1, points: [[50, 50]] }] }, 300)
  assert.equal(gap.ok, false)
  assert.equal(gap.status, 409)
  assert.equal(gap.code, 'batch-gap')
  assert.equal(gap.expectedSeq, 3)

  // Clear resets lines & points, increments revision, keeps lastSeq = 2 so stale retry stays ignored
  const cleared = clearDrawing(d)
  assert.equal(cleared.revision, 1)
  d = cleared.drawing
  assert.equal(d.pointCount, 0)
  assert.equal(d.lines.length, 0)

  const staleAfterClear = applyDrawBatch(d, { seq: 2, ops: [{ op: 'start', color: 1, points: [[50, 50]] }] }, 400)
  assert.equal(staleAfterClear.ok, true)
  assert.equal(staleAfterClear.duplicate, true)
  assert.equal(staleAfterClear.drawing.pointCount, 0)

  // Next real batch uses seq 3
  const fresh = applyDrawBatch(staleAfterClear.drawing, { seq: 3, ops: [{ op: 'start', color: 3, points: [[50, 50]] }] }, 500)
  assert.equal(fresh.ok, true)
  assert.equal(fresh.drawing.pointCount, 1)
})

test('drawing rejects out-of-range, non-integer, too-close, invalid color, oversized, and no-active-line batches', () => {
  let d = createDrawing(0)

  // Out-of-range coordinates
  assert.equal(applyDrawBatch(d, { seq: 1, ops: [{ op: 'start', color: 0, points: [[-1, 0]] }] }, 0).code, 'invalid-point')
  assert.equal(applyDrawBatch(d, { seq: 1, ops: [{ op: 'start', color: 0, points: [[1001, 0]] }] }, 0).code, 'invalid-point')
  assert.equal(applyDrawBatch(d, { seq: 1, ops: [{ op: 'start', color: 0, points: [[0, 1001]] }] }, 0).code, 'invalid-point')

  // Non-whole numbers
  assert.equal(applyDrawBatch(d, { seq: 1, ops: [{ op: 'start', color: 0, points: [[10.5, 10]] }] }, 0).code, 'invalid-point')
  assert.equal(applyDrawBatch(d, { seq: 1, ops: [{ op: 'start', color: 0, points: [[NaN, 10]] }] }, 0).code, 'invalid-point')

  // Invalid colors (only 0..5)
  assert.equal(applyDrawBatch(d, { seq: 1, ops: [{ op: 'start', color: -1, points: [[10, 10]] }] }, 0).code, 'invalid-color')
  assert.equal(applyDrawBatch(d, { seq: 1, ops: [{ op: 'start', color: 6, points: [[10, 10]] }] }, 0).code, 'invalid-color')
  assert.equal(applyDrawBatch(d, { seq: 1, ops: [{ op: 'start', color: 'red', points: [[10, 10]] }] }, 0).code, 'invalid-color')

  // Points < 4 units apart within a line
  assert.equal(applyDrawBatch(d, { seq: 1, ops: [{ op: 'start', color: 0, points: [[10, 10], [13, 10]] }] }, 0).code, 'points-too-close')
  assert.equal(applyDrawBatch(d, { seq: 1, ops: [{ op: 'start', color: 0, points: [[10, 10], [12, 12]] }] }, 0).code, 'points-too-close') // sqrt(8) < 4
  // Exactly 4 units apart passes
  const ok4 = applyDrawBatch(d, { seq: 1, ops: [{ op: 'start', color: 0, points: [[10, 10], [14, 10]] }] }, 0)
  assert.equal(ok4.ok, true)
  d = ok4.drawing

  // < 4 units across batch boundary rejected
  assert.equal(applyDrawBatch(d, { seq: 2, ops: [{ op: 'extend', points: [[15, 10]] }] }, 100).code, 'points-too-close')

  // Extend with no active line rejected
  d = applyDrawBatch(d, { seq: 2, ops: [{ op: 'end' }] }, 200).drawing
  assert.equal(applyDrawBatch(d, { seq: 3, ops: [{ op: 'extend', points: [[50, 50]] }] }, 300).code, 'no-active-line')

  // Oversized batch (> 128 points) rejected
  const tooManyPoints = Array.from({ length: MAX_POINTS_PER_BATCH + 1 }, (_, i) => [i * 5, 0])
  assert.equal(applyDrawBatch(d, { seq: 3, ops: [{ op: 'start', color: 0, points: tooManyPoints }] }, 400).code, 'batch-too-large')

  // Oversized op list (> 128 end ops) rejected
  const tooManyOps = Array.from({ length: MAX_POINTS_PER_BATCH + 1 }, () => ({ op: 'end' }))
  assert.equal(applyDrawBatch(d, { seq: 3, ops: tooManyOps }, 500).code, 'batch-too-large')
})

test('drawing enforces 8,000-point limit, 200-line limit, and 15/s burst-20 rate limit', () => {
  // 8,000-point limit
  let d = createDrawing(0)
  let seq = 1
  let now = 0
  // 62 batches * 128 pts = 7,936 pts; plus 64 pts = 8,000 pts exact
  const pts128 = Array.from({ length: 128 }, (_, i) => [(i % 200) * 5, Math.floor(i / 200) * 5])
  for (let b = 0; b < 62; b++) {
    const res = applyDrawBatch(d, { seq: seq++, ops: [{ op: 'start', color: 0, points: pts128 }] }, now)
    assert.equal(res.ok, true)
    d = res.drawing
    now += 100
  }
  const pts64 = pts128.slice(0, 64)
  const fillRes = applyDrawBatch(d, { seq: seq++, ops: [{ op: 'start', color: 0, points: pts64 }] }, now)
  assert.equal(fillRes.ok, true)
  d = fillRes.drawing
  assert.equal(d.pointCount, MAX_DRAWING_POINTS)
  assert.equal(drawerCanvasStatus(d).full, true)
  assert.equal(drawerCanvasStatus(d).message, PAGE_FULL_MESSAGE)

  // Point 8,001 is rejected with page-full
  const overPts = applyDrawBatch(d, { seq, ops: [{ op: 'start', color: 0, points: [[0, 500]] }] }, now + 100)
  assert.equal(overPts.ok, false)
  assert.equal(overPts.status, 409)
  assert.equal(overPts.code, 'page-full')
  assert.equal(overPts.message, PAGE_FULL_MESSAGE)

  // Clear allows drawing again
  d = clearDrawing(d).drawing
  const afterClear = applyDrawBatch(d, { seq, ops: [{ op: 'start', color: 0, points: [[0, 500]] }] }, now + 200)
  assert.equal(afterClear.ok, true)

  // 200-line limit
  let dLines = createDrawing(0)
  for (let i = 1; i <= MAX_DRAWING_LINES; i++) {
    const r = applyDrawBatch(dLines, { seq: i, ops: [{ op: 'start', color: i % 6, points: [[i, i]] }] }, i * 100)
    assert.equal(r.ok, true)
    dLines = r.drawing
  }
  assert.equal(dLines.lines.length, MAX_DRAWING_LINES)
  const overLines = applyDrawBatch(dLines, { seq: 201, ops: [{ op: 'start', color: 0, points: [[500, 500]] }] }, 25_000)
  assert.equal(overLines.ok, false)
  assert.equal(overLines.status, 409)
  assert.equal(overLines.code, 'page-full')
  assert.equal(overLines.message, PAGE_FULL_MESSAGE)

  // Rate limit: 20 burst succeeds at t=0, 21st gets 429, refills after 1000/15 ms (~67 ms)
  let dRate = createDrawing(0)
  for (let i = 1; i <= DRAW_BURST; i++) {
    const r = applyDrawBatch(dRate, { seq: i, ops: [{ op: 'start', color: 0, points: [[i * 5, 10]] }] }, 0)
    assert.equal(r.ok, true)
    dRate = r.drawing
  }
  const tooFast = applyDrawBatch(dRate, { seq: 21, ops: [{ op: 'start', color: 0, points: [[200, 10]] }] }, 0)
  assert.equal(tooFast.ok, false)
  assert.equal(tooFast.status, 429)
  assert.equal(tooFast.code, 'rate-limited')

  // After 67 ms (> 1/15 s), 1 token has refilled
  const afterWait = applyDrawBatch(dRate, { seq: 21, ops: [{ op: 'start', color: 0, points: [[200, 10]] }] }, 67)
  assert.equal(afterWait.ok, true)
})
