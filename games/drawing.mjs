// Pure drawing store for Draw and Guess.
//
// Canvas & limits:
// - Square canvas: integer coordinates in [0, 1000] x [0, 1000]
// - Consecutive points within a line must be at least 4 units apart (dx^2 + dy^2 >= 16)
// - 6 colours (integer 0..5), one thick line width
// - At most 128 points per batch
// - At most 8,000 points and 200 lines on the page ("The page is full. Clear it to keep drawing.")
// - Rate limit: 15 batches/s, burst 20 (pure token bucket driven by caller-supplied `now`)
// - Numbered batches starting at 1:
//   - seq <= lastSeq: acknowledged as duplicate, not drawn, no event
//   - seq > lastSeq + 1: 409 'batch-gap' with expectedSeq
// - Clear resets lines/points to 0, increments revision, keeps lastSeq so stale retries stay ignored.
//
// Operations inside a batch (`ops` array):
// - { op: 'start', color: 0..5, points: [[x, y], ...] }  (starts a new line, >= 1 point)
// - { op: 'extend', points: [[x, y], ...] }              (continues current open line, >= 1 point)
// - { op: 'end' }                                        (closes current open line)
//
// Exports:
// - createDrawing(now)
// - applyDrawBatch(drawing, { seq, ops }, now) -> { ok, status, code, message, duplicate?, expectedSeq, drawing, normalizedOps?, pointsAdded? }
// - clearDrawing(drawing) -> { drawing, revision }
// - drawingSnapshot(drawing) -> plain snapshot for a new TV stream
// - drawerCanvasStatus(drawing) -> compact limits/seq status for the drawer's phone (no lines)

export const CANVAS_SIZE = 1000
export const MIN_POINT_DISTANCE = 4
export const MIN_POINT_DISTANCE_SQ = MIN_POINT_DISTANCE * MIN_POINT_DISTANCE
export const DRAW_COLOR_COUNT = 6
export const MAX_POINTS_PER_BATCH = 128
export const MAX_DRAWING_POINTS = 8000
export const MAX_DRAWING_LINES = 200
export const DRAW_RATE_PER_SEC = 15
export const DRAW_BURST = 20
export const PAGE_FULL_MESSAGE = 'The page is full. Clear it to keep drawing.'

const START_KEYS = new Set(['op', 'color', 'points'])
const EXTEND_KEYS = new Set(['op', 'points'])
const END_KEYS = new Set(['op'])

export function createDrawing(now) {
  return {
    revision: 0,
    lastSeq: 0,
    lines: [],
    activeLine: false,
    pointCount: 0,
    tokens: DRAW_BURST,
    lastTokenAt: now,
  }
}

function hasOnlyKeys(obj, allowed) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return false
  }
  return true
}

function isValidPoint(point) {
  if (!Array.isArray(point) || point.length !== 2) return false
  const [x, y] = point
  return (
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    x >= 0 && x <= CANVAS_SIZE &&
    y >= 0 && y <= CANVAS_SIZE
  )
}

function isFarEnough(a, b) {
  const dx = a[0] - b[0]
  const dy = a[1] - b[1]
  return dx * dx + dy * dy >= MIN_POINT_DISTANCE_SQ
}

function refillTokens(drawing, now) {
  const elapsed = Math.max(0, now - drawing.lastTokenAt)
  const refilled = Math.min(DRAW_BURST, drawing.tokens + (elapsed * DRAW_RATE_PER_SEC) / 1000)
  return refilled
}

export function applyDrawBatch(drawing, batch, now) {
  if (!batch || typeof batch !== 'object' || Array.isArray(batch)) {
    return { ok: false, status: 400, code: 'invalid-batch', drawing }
  }
  const { seq, ops } = batch
  if (!Number.isInteger(seq) || seq < 1) {
    return { ok: false, status: 400, code: 'invalid-batch-seq', drawing }
  }

  // Rate limit check (15 batches/s, burst 20)
  const availableTokens = refillTokens(drawing, now)
  if (availableTokens < 1) {
    return {
      ok: false,
      status: 429,
      code: 'rate-limited',
      expectedSeq: drawing.lastSeq + 1,
      drawing,
    }
  }
  const nextTokens = availableTokens - 1

  // Duplicate batch: acknowledged, not drawn, consumes token to prevent flood.
  if (seq <= drawing.lastSeq) {
    return {
      ok: true,
      status: 200,
      duplicate: true,
      expectedSeq: drawing.lastSeq + 1,
      pointsAdded: 0,
      drawing: {
        ...drawing,
        tokens: nextTokens,
        lastTokenAt: now,
      },
    }
  }

  // Gap check: 409 with expected batch number.
  if (seq > drawing.lastSeq + 1) {
    return {
      ok: false,
      status: 409,
      code: 'batch-gap',
      expectedSeq: drawing.lastSeq + 1,
      drawing,
    }
  }

  if (!Array.isArray(ops) || ops.length === 0) {
    return { ok: false, status: 400, code: 'empty-batch', drawing }
  }
  if (ops.length > MAX_POINTS_PER_BATCH) {
    return { ok: false, status: 400, code: 'batch-too-large', drawing }
  }

  // Validate and simulate ops atomically before committing.
  let simActive = drawing.activeLine
  let simLastPoint = simActive && drawing.lines.length > 0
    ? drawing.lines[drawing.lines.length - 1].points[drawing.lines[drawing.lines.length - 1].points.length - 1]
    : null
  let simPointCount = drawing.pointCount
  let simLineCount = drawing.lines.length
  let batchPoints = 0
  const normalizedOps = []

  for (const rawOp of ops) {
    if (!rawOp || typeof rawOp !== 'object' || Array.isArray(rawOp)) {
      return { ok: false, status: 400, code: 'invalid-op', drawing }
    }
    if (rawOp.op === 'start') {
      if (!hasOnlyKeys(rawOp, START_KEYS)) {
        return { ok: false, status: 400, code: 'invalid-op', drawing }
      }
      if (!Number.isInteger(rawOp.color) || rawOp.color < 0 || rawOp.color >= DRAW_COLOR_COUNT) {
        return { ok: false, status: 400, code: 'invalid-color', drawing }
      }
      if (!Array.isArray(rawOp.points) || rawOp.points.length === 0) {
        return { ok: false, status: 400, code: 'invalid-points', drawing }
      }
      batchPoints += rawOp.points.length
      if (batchPoints > MAX_POINTS_PER_BATCH) {
        return { ok: false, status: 400, code: 'batch-too-large', drawing }
      }
      simLineCount += 1
      if (simLineCount > MAX_DRAWING_LINES) {
        return {
          ok: false,
          status: 409,
          code: 'page-full',
          message: PAGE_FULL_MESSAGE,
          expectedSeq: drawing.lastSeq + 1,
          drawing,
        }
      }
      simPointCount += rawOp.points.length
      if (simPointCount > MAX_DRAWING_POINTS) {
        return {
          ok: false,
          status: 409,
          code: 'page-full',
          message: PAGE_FULL_MESSAGE,
          expectedSeq: drawing.lastSeq + 1,
          drawing,
        }
      }

      const cleanPoints = []
      let prev = null
      for (const pt of rawOp.points) {
        if (!isValidPoint(pt)) {
          return { ok: false, status: 400, code: 'invalid-point', drawing }
        }
        if (prev && !isFarEnough(prev, pt)) {
          return { ok: false, status: 400, code: 'points-too-close', drawing }
        }
        cleanPoints.push([pt[0], pt[1]])
        prev = pt
      }
      simActive = true
      simLastPoint = cleanPoints[cleanPoints.length - 1]
      normalizedOps.push({ op: 'start', color: rawOp.color, points: cleanPoints })
    } else if (rawOp.op === 'extend') {
      if (!hasOnlyKeys(rawOp, EXTEND_KEYS)) {
        return { ok: false, status: 400, code: 'invalid-op', drawing }
      }
      if (!simActive || !simLastPoint) {
        return { ok: false, status: 409, code: 'no-active-line', drawing }
      }
      if (!Array.isArray(rawOp.points) || rawOp.points.length === 0) {
        return { ok: false, status: 400, code: 'invalid-points', drawing }
      }
      batchPoints += rawOp.points.length
      if (batchPoints > MAX_POINTS_PER_BATCH) {
        return { ok: false, status: 400, code: 'batch-too-large', drawing }
      }
      simPointCount += rawOp.points.length
      if (simPointCount > MAX_DRAWING_POINTS) {
        return {
          ok: false,
          status: 409,
          code: 'page-full',
          message: PAGE_FULL_MESSAGE,
          expectedSeq: drawing.lastSeq + 1,
          drawing,
        }
      }

      const cleanPoints = []
      let prev = simLastPoint
      for (const pt of rawOp.points) {
        if (!isValidPoint(pt)) {
          return { ok: false, status: 400, code: 'invalid-point', drawing }
        }
        if (!isFarEnough(prev, pt)) {
          return { ok: false, status: 400, code: 'points-too-close', drawing }
        }
        cleanPoints.push([pt[0], pt[1]])
        prev = pt
      }
      simLastPoint = cleanPoints[cleanPoints.length - 1]
      normalizedOps.push({ op: 'extend', points: cleanPoints })
    } else if (rawOp.op === 'end') {
      if (!hasOnlyKeys(rawOp, END_KEYS)) {
        return { ok: false, status: 400, code: 'invalid-op', drawing }
      }
      simActive = false
      simLastPoint = null
      normalizedOps.push({ op: 'end' })
    } else {
      return { ok: false, status: 400, code: 'invalid-op', drawing }
    }
  }

  // Commit onto fresh lines array so previous drawing state remains immutable.
  const nextLines = drawing.lines.map(line => ({ color: line.color, points: [...line.points] }))
  for (const op of normalizedOps) {
    if (op.op === 'start') {
      nextLines.push({ color: op.color, points: op.points.map(p => [p[0], p[1]]) })
    } else if (op.op === 'extend') {
      const target = nextLines[nextLines.length - 1]
      for (const p of op.points) target.points.push([p[0], p[1]])
    }
  }

  const nextDrawing = {
    revision: drawing.revision,
    lastSeq: seq,
    lines: nextLines,
    activeLine: simActive,
    pointCount: simPointCount,
    tokens: nextTokens,
    lastTokenAt: now,
  }

  return {
    ok: true,
    status: 200,
    duplicate: false,
    expectedSeq: seq + 1,
    pointsAdded: batchPoints,
    normalizedOps,
    drawing: nextDrawing,
  }
}

export function clearDrawing(drawing) {
  const revision = drawing.revision + 1
  return {
    revision,
    drawing: {
      ...drawing,
      revision,
      lines: [],
      activeLine: false,
      pointCount: 0,
    },
  }
}

export function isDrawingFull(drawing) {
  return drawing.pointCount >= MAX_DRAWING_POINTS || drawing.lines.length >= MAX_DRAWING_LINES
}

export function drawingSnapshot(drawing) {
  return {
    revision: drawing.revision,
    lastSeq: drawing.lastSeq,
    size: CANVAS_SIZE,
    colorCount: DRAW_COLOR_COUNT,
    pointCount: drawing.pointCount,
    maxPoints: MAX_DRAWING_POINTS,
    lineCount: drawing.lines.length,
    maxLines: MAX_DRAWING_LINES,
    full: isDrawingFull(drawing),
    lines: drawing.lines.map(line => ({
      color: line.color,
      points: line.points.map(p => [p[0], p[1]]),
    })),
  }
}

export function drawerCanvasStatus(drawing) {
  return {
    revision: drawing.revision,
    expectedSeq: drawing.lastSeq + 1,
    size: CANVAS_SIZE,
    colorCount: DRAW_COLOR_COUNT,
    pointCount: drawing.pointCount,
    maxPoints: MAX_DRAWING_POINTS,
    lineCount: drawing.lines.length,
    maxLines: MAX_DRAWING_LINES,
    full: isDrawingFull(drawing),
    ...(isDrawingFull(drawing) ? { message: PAGE_FULL_MESSAGE } : {}),
  }
}
