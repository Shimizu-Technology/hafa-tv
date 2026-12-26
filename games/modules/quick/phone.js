// Quick Hands on the phone: 22 distinct tactile five-second challenges.
//
// - Acts on per-finger `pointerdown` (with deduped keyboard/accessibility `click` fallback)
//   so overlapping two-thumb taps, slightly sliding fingers, and resting second fingers all work.
// - "Hands off!" only fails on a fresh touch that began on its button after the job appeared.
// - Timing challenges start outside the target ring, and the phone never stays locked on an
//   action the server refused.
// - Reloading mid-round resumes the exact remaining time instead of restarting the full clock.

let root, ctx, drawnStage, drawnPhase
let cleanups = []
let waitingRowRef = null
let activeDoneFn = null
let activeBoard = null
let penaltyUntil = 0
let wrongCount = 0
let lastPointerTapAt = -10_000

// Persistent in-memory image cache so preloaded SVGs stay decoded across stages.
const artCache = new Map() // key -> { img, done, ok, promise }

const add = (parent, ...kids) => { parent.append(...kids.filter(Boolean)); return parent }
const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())
const prettyName = key => String(key || '').replace(/\.svg$/, '').replace(/-/g, ' ')

function cleanup() {
  for (const fn of cleanups) {
    try { fn() } catch {}
  }
  cleanups = []
  waitingRowRef = null
  activeDoneFn = null
  activeBoard = null
  penaltyUntil = 0
  wrongCount = 0
}

function trackTimer(id) {
  cleanups.push(() => clearTimeout(id))
  return id
}

function trackInterval(id) {
  cleanups.push(() => clearInterval(id))
  return id
}

function trackRaf(fn) {
  let stopped = false
  let rafId = 0
  const hasRaf = typeof requestAnimationFrame === 'function'
  const loop = () => {
    if (stopped) return
    fn()
    if (!stopped) rafId = hasRaf ? requestAnimationFrame(loop) : setTimeout(loop, 33)
  }
  rafId = hasRaf ? requestAnimationFrame(loop) : setTimeout(loop, 33)
  cleanups.push(() => {
    stopped = true
    if (hasRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
    else clearTimeout(rafId)
  })
}

// Per-finger immediate tap handler: fires on each finger's `pointerdown` so multi-touch overlap,
// slight finger slides, and a resting second thumb are never dropped by browser `click` synthesis.
// Shared `lastPointerTapAt` also suppresses the browser's follow-up synthetic `click` if the tapped
// element disappeared on `pointerdown` and revealed another button underneath (e.g. "Uncover it!").
// Keyboard Enter/Space and VoiceOver still fire `click` cleanly when no pointer tap preceded it.
function bindFastTap(btn, onTap) {
  btn.addEventListener('pointerdown', e => {
    if (btn.disabled || nowMs() < penaltyUntil) return
    if (e && e.pointerType === 'mouse' && e.button !== undefined && e.button !== 0) return
    lastPointerTapAt = nowMs()
    onTap(e)
  })
  btn.addEventListener('click', e => {
    if (btn.disabled || nowMs() < penaltyUntil) return
    if (nowMs() - lastPointerTapAt < 650) return
    onTap(e)
  })
}

function makeBtn(className, label, onTap) {
  const btn = ctx.el('button', className)
  btn.type = 'button'
  if (label) btn.setAttribute('aria-label', label)
  if (onTap) bindFastTap(btn, onTap)
  return btn
}

// Wrong-tap feedback & escalating lock so mashing every button never beats actually solving the job.
// Always adds `.is-wrong` (red border + tint) even under `prefers-reduced-motion` (which disables only shake).
function wrongShake(node, { lock = true } = {}) {
  ctx.buzz(55)
  const dur = lock ? Math.min(1400, 500 + wrongCount * 250) : 340
  if (lock) {
    wrongCount += 1
    penaltyUntil = nowMs() + dur
    if (activeBoard) activeBoard.classList.add('is-penalty')
  }
  if (node) {
    node.classList.remove('is-wrong')
    if (!ctx.reducedMotion) void node.offsetWidth
    node.classList.add('is-wrong')
  }
  const boardRef = activeBoard
  const until = penaltyUntil
  trackTimer(setTimeout(() => {
    if (node) node.classList.remove('is-wrong')
    if (lock && boardRef && penaltyUntil <= until) {
      boardRef.classList.remove('is-penalty')
    }
  }, dur))
}

function fmtSec(ms) {
  return ms === null || ms === undefined ? '—' : `${(ms / 1000).toFixed(1)} s`
}

function findPlayer(view, id) {
  return (view.players || []).find(p => p.id === id) || null
}

// ---- Priority art preloading & stand-ins

function artSrc(key) {
  try {
    const probe = ctx && ctx.art ? ctx.art(key, '') : null
    return probe && probe.src ? probe.src : ''
  } catch {
    return ''
  }
}

function loadArtKey(key) {
  if (!key) return Promise.resolve(false)
  const hit = artCache.get(key)
  if (hit) return hit.promise
  const src = artSrc(key)
  if (!src || typeof Image === 'undefined') {
    const entry = { img: null, done: true, ok: true, promise: Promise.resolve(true) }
    artCache.set(key, entry)
    return entry.promise
  }
  const img = new Image()
  let resolveDone
  const promise = new Promise(resolve => { resolveDone = resolve })
  const entry = { img, done: false, ok: false, promise }
  artCache.set(key, entry)
  const finish = ok => {
    if (entry.done) return
    entry.done = true
    entry.ok = ok
    resolveDone(ok)
  }
  img.onload = () => {
    if (typeof img.decode === 'function') img.decode().then(() => finish(true), () => finish(true))
    else finish(true)
  }
  img.onerror = () => finish(false)
  img.src = src
  if (img.complete && img.naturalWidth > 0) finish(true)
  return promise
}

function preloadKeys(keys) {
  if (!Array.isArray(keys) || keys.length === 0) return Promise.resolve()
  return Promise.all(keys.map(loadArtKey))
}

function makeArt(key, alt = '', extraClass = '', standIn = '') {
  const box = ctx.el('span', `quick-art-box${extraClass ? ` ${extraClass}` : ''}`)
  const fallback = ctx.el('span', 'quick-art-fallback', standIn || prettyName(key))
  fallback.setAttribute('aria-hidden', 'true')
  const img = ctx.art(key, alt)
  img.className = 'quick-art-img'
  const cached = artCache.get(key)
  const readyNow = Boolean((cached && cached.ok) || (img.complete && img.naturalWidth > 0) || typeof Image === 'undefined')
  if (readyNow) {
    box.classList.add('is-loaded')
  } else {
    box.classList.add('is-loading')
    img.addEventListener('load', () => {
      box.classList.remove('is-loading', 'is-broken')
      box.classList.add('is-loaded')
    })
    img.addEventListener('error', () => {
      box.classList.remove('is-loading')
      box.classList.add('is-broken')
    })
    void loadArtKey(key)
  }
  add(box, fallback, img)
  return box
}

const waitingImgCache = new Map() // `${id}:${avatar}` -> loaded <img> element (reused offline without re-fetching)

function makeWaitingWho(p) {
  const name = ctx.name(p)
  const cacheKey = `${p.id}:${p.avatar}`
  const item = ctx.el('span', 'quick-waiting-who')
  const nameEl = ctx.el('span', 'quick-waiting-name', name)
  const cachedImg = waitingImgCache.get(cacheKey)
  const img = cachedImg && cachedImg.complete && cachedImg.naturalWidth > 0
    ? cachedImg
    : ctx.art(p.avatar, name)
  img.className = 'quick-waiting-img'
  img.alt = name // The one from before may have an old name.
  const readyNow = Boolean(img.complete && img.naturalWidth > 0)
  if (readyNow) {
    waitingImgCache.set(cacheKey, img)
  } else {
    // Show the readable player name right away until (and unless) the avatar image actually decodes!
    item.classList.add('is-fallback')
    img.addEventListener('load', () => {
      if (img.naturalWidth > 0) {
        waitingImgCache.set(cacheKey, img)
        item.classList.remove('is-fallback')
      }
    })
  }
  img.addEventListener('error', () => {
    item.classList.add('is-fallback')
  })
  add(item, img, nameEl)
  return item
}

function makeWaitingRow() {
  const row = ctx.el('div', 'quick-waiting')
  let lastKey = ''
  return {
    el: row,
    update(view) {
      const others = (view.waiting || []).filter(id => id !== view.you?.id)
      const key = JSON.stringify(others.map(id => [id, ctx.name(findPlayer(view, id) || {})]))
      if (key === lastKey) return
      lastKey = key
      row.replaceChildren()
      if (others.length === 0) return
      add(row, ctx.el('span', 'quick-waiting-label', 'Waiting for'), ...others.map(id => {
        const p = findPlayer(view, id)
        return p ? makeWaitingWho(p) : null
      }))
    },
  }
}

const STAGE_KEY_PREFIX = 'quick-stage-start:'

function clearOldStageKeys(keepKey = null) {
  try {
    if (typeof sessionStorage === 'undefined') return
    const toRemove = []
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i)
      if (k && k.startsWith(STAGE_KEY_PREFIX) && k !== keepKey) toRemove.push(k)
    }
    for (const k of toRemove) sessionStorage.removeItem(k)
  } catch {}
}

// Preserve stage start across mid-round reloads within the SAME room & game,
// while clearing old keys so a new room or new game never inherits an expired clock.
function readElapsedBeforeMount(view, limitMs) {
  const roomTag = typeof location !== 'undefined' && location
    ? `${location.pathname || ''}${location.search || ''}`
    : ''
  const gameTag = view.gameId || 'g'
  const whoTag = view.you?.id || ''
  const key = `${STAGE_KEY_PREFIX}${roomTag}:${whoTag}:${gameTag}:${view.stageNumber}`
  const epochNow = Date.now()
  let elapsed = 0
  clearOldStageKeys(key)
  try {
    if (typeof sessionStorage !== 'undefined') {
      const saved = sessionStorage.getItem(key)
      if (saved) {
        const started = Number(saved)
        const age = epochNow - started
        if (Number.isFinite(started) && age >= 0 && age <= limitMs + 15_000) {
          elapsed = age
        } else {
          sessionStorage.setItem(key, String(epochNow))
        }
      } else {
        sessionStorage.setItem(key, String(epochNow))
      }
    }
  } catch {}
  // Fallback when sessionStorage is empty (fresh tab / reloaded incognito): if the server's
  // remaining time for this player is already well below `limitMs`, sync to server remaining time.
  if (elapsed === 0 && typeof view.timeLeftMs === 'number') {
    const grace = typeof view.roundGraceMs === 'number' ? view.roundGraceMs : 1000
    const serverLeftForMe = view.timeLeftMs - grace
    const serverElapsed = limitMs - serverLeftForMe
    if (serverElapsed > 750) elapsed = Math.max(0, serverElapsed)
  }
  return Math.min(limitMs, Math.round(elapsed))
}

// ---- Ready phase (waits for the first jobs' pictures to load, up to READY_MS)

function drawReady(view) {
  clearOldStageKeys()
  const sendReady = ctx.act('ready')
  const card = ctx.el('div', 'quick-ready')
  const icon = makeArt('icon.svg', 'Quick Hands', 'quick-ready-icon', '⏱')
  const status = ctx.el('p', 'quick-ready-status', Array.isArray(view.preload) && view.preload.length > 0 ? 'Loading pictures…' : 'Ready!')
  status.setAttribute('role', 'status')
  add(card,
    icon,
    ctx.el('h1', 'quick-ready-title', 'Get ready!'),
    ctx.el('p', 'quick-ready-sub', `${view.total} quick jobs · hands on your phone`),
    status,
    view.little ? ctx.el('p', 'quick-ready-badge', 'Extra time & simpler jobs on') : null,
    view.rivals > 0 ? ctx.el('p', 'quick-ready-badge', `Playing with ${view.rivals} computer players`) : null,
  )
  root.replaceChildren(card)

  let cancelled = false
  cleanups.push(() => { cancelled = true })
  const minBeat = new Promise(resolve => trackTimer(setTimeout(resolve, 900)))
  const cap = new Promise(resolve => trackTimer(setTimeout(resolve, 3600)))
  const loaded = Promise.race([preloadKeys(view.preload || []), cap])
  void Promise.all([loaded, minBeat]).then(() => {
    if (cancelled) return
    status.textContent = 'Ready!'
    void sendReady({})
  })
}

// ---- Play phase (one of 22 challenges)

function drawPlay(view) {
  const sendDone = ctx.act('done')
  const sendFail = ctx.act('fail')
  const ch = view.challenge
  const limitMs = view.limitMs || 5000
  const minMs = view.minMs || 150
  const priorElapsed = readElapsedBeforeMount(view, limitMs)
  const shownAt = nowMs() - priorElapsed
  let settled = view.mine !== null
  let cancelled = false
  cleanups.push(() => { cancelled = true })

  const shell = ctx.el('div', `quick-shell is-${ch.id}`)
  if (view.double) shell.classList.add('is-double')

  const head = ctx.el('div', 'quick-head')
  const titleRow = ctx.el('div', 'quick-title-row')
  const shoutEl = ctx.el('h1', 'quick-shout', ch.shout)
  const metaRight = ctx.el('div', 'quick-meta-right')
  const initialLeft = Math.max(0, limitMs - priorElapsed)
  const clockEl = ctx.el('span', 'quick-clock', `${(initialLeft / 1000).toFixed(1)}`)
  clockEl.setAttribute('aria-hidden', 'true')
  add(metaRight,
    view.double ? ctx.el('span', 'quick-double-pill', '2× PTS') : null,
    view.streak >= 2 ? ctx.el('span', 'quick-streak-pill', `★${view.streak}`) : null,
    clockEl,
  )
  add(titleRow, shoutEl, metaRight)

  const track = ctx.el('div', 'quick-meter')
  const fill = ctx.el('div', 'quick-meter-fill')
  fill.style.transform = `scaleX(${(initialLeft / limitMs).toFixed(4)})`
  track.appendChild(fill)
  add(head, titleRow, track)

  const stage = ctx.el('div', 'quick-stage')
  const board = ctx.el('div', 'quick-board')
  activeBoard = board
  const doneCard = ctx.el('div', 'quick-done')
  doneCard.setAttribute('role', 'status')
  doneCard.hidden = !settled
  const waiting = makeWaitingRow()
  waitingRowRef = waiting
  add(stage, board, doneCard)
  add(shell, head, stage)
  root.replaceChildren(shell)

  function showDoneCard(ok, ms, msg) {
    doneCard.replaceChildren()
    doneCard.className = ok ? 'quick-done is-good' : 'quick-done is-miss'
    const mark = ctx.el('div', 'quick-done-mark', ok ? '✓' : '✕')
    mark.setAttribute('aria-hidden', 'true')
    const headline = ctx.el('p', 'quick-done-title', msg || (ok ? 'Done!' : 'Time’s up!'))
    const timeLine = ctx.el('p', 'quick-done-time', ok && ch.id !== 'dont-touch' ? fmtSec(ms) : '')
    add(doneCard, mark, headline, timeLine, waiting.el)
    doneCard.hidden = false
    board.classList.add('is-locked')
    waiting.update(view)
  }

  function unlockAfterRefusal() {
    if (cancelled) return
    settled = false
    doneCard.hidden = true
    board.classList.remove('is-locked')
  }

  function finish(ok, customMsg, fromServer = false) {
    if (settled) return
    const elapsed = Math.max(1, Math.round(nowMs() - shownAt))
    // Never say yes to what the server will refuse for arriving faster than `minMs`.
    if (ok && !fromServer && ch.id !== 'dont-touch' && elapsed < minMs) {
      settled = true
      const waitMs = minMs - elapsed + 10
      trackTimer(setTimeout(() => {
        if (cancelled) return
        settled = false
        finish(true, customMsg)
      }, waitMs))
      return
    }
    settled = true
    const ms = Math.min(limitMs, Math.max(ok && ch.id !== 'dont-touch' ? minMs : 1, elapsed))
    ctx.buzz(ok ? 28 : 70)
    showDoneCard(ok, ms, customMsg)
    if (fromServer) return
    const req = ok ? sendDone({ ms }) : sendFail({ ms })
    void Promise.resolve(req).then(answer => {
      if (cancelled || !answer || answer.ok) return
      if (answer.code !== 'stale-stage' && answer.code !== 'already') {
        unlockAfterRefusal()
      }
    })
  }
  activeDoneFn = (ok, msg) => finish(ok, msg, true)

  if (settled) {
    showDoneCard(view.mine.ok, view.mine.ms, view.mine.ok ? 'Done!' : 'Missed')
    return
  }

  if (initialLeft <= 0) {
    if (ch.id === 'dont-touch') finish(true, 'Hands stayed off!')
    else finish(false, 'Time’s up!')
    return
  }

  trackRaf(() => {
    if (settled) return
    const elapsed = nowMs() - shownAt
    const left = Math.max(0, limitMs - elapsed)
    const share = left / limitMs
    fill.style.transform = `scaleX(${share.toFixed(4)})`
    fill.classList.toggle('is-urgent', left <= 1500)
    clockEl.textContent = (left / 1000).toFixed(1)
    clockEl.classList.toggle('is-urgent', left <= 1500)
    if (left <= 0) {
      if (ch.id === 'dont-touch') finish(true, 'Hands stayed off!')
      else finish(false, 'Time’s up!')
    }
  })

  const builder = BUILDERS[ch.id]
  if (builder) builder(board, ch, finish)
}

// ---- Shared gesture helper (tracks each pointer independently by pointerId)

// Analytic segment-vs-AABB intersection (Liang-Barsky) so even a very fast 3-point swipe
// crossing the target never skips over it, while swipes that stay away miss cleanly.
function segmentHitsRect(x1, y1, x2, y2, rect, pad = 24) {
  const left = rect.left - pad
  const right = rect.right + pad
  const top = rect.top - pad
  const bottom = rect.bottom + pad
  const dx = x2 - x1
  const dy = y2 - y1
  let t0 = 0
  let t1 = 1
  const clip = (p, q) => {
    if (p === 0) return q >= 0
    const r = q / p
    if (p < 0) {
      if (r > t1) return false
      if (r > t0) t0 = r
    } else {
      if (r < t0) return false
      if (r < t1) t1 = r
    }
    return true
  }
  return clip(-dx, x1 - left) && clip(dx, right - x1) && clip(-dy, y1 - top) && clip(dy, bottom - y1)
}

function bindSwipe(arena, onSwipe) {
  const starts = new Map()
  arena.addEventListener('pointerdown', e => {
    const id = e.pointerId ?? 1
    starts.set(id, { x: e.clientX, y: e.clientY })
    if (arena.setPointerCapture && e.pointerId !== undefined) {
      try { arena.setPointerCapture(e.pointerId) } catch {}
    }
  })
  arena.addEventListener('pointermove', e => {
    const id = e.pointerId ?? 1
    const s = starts.get(id)
    if (!s) return
    const dx = e.clientX - s.x
    const dy = e.clientY - s.y
    if (Math.hypot(dx, dy) >= 34) {
      starts.delete(id)
      onSwipe(dx, dy, { x1: s.x, y1: s.y, x2: e.clientX, y2: e.clientY })
    }
  })
  const end = e => {
    const id = e.pointerId ?? 1
    const s = starts.get(id)
    if (!s) return
    starts.delete(id)
    const dx = e.clientX - s.x
    const dy = e.clientY - s.y
    if (Math.hypot(dx, dy) >= 28) onSwipe(dx, dy, { x1: s.x, y1: s.y, x2: e.clientX, y2: e.clientY })
  }
  arena.addEventListener('pointerup', end)
  arena.addEventListener('pointercancel', e => { starts.delete(e.pointerId ?? 1) })
}

const ARROWS = { up: '↑', down: '↓', left: '←', right: '→' }

// ---- The 22 distinct interactive challenge builders

const BUILDERS = {
  // 1. Tap the only odd one among identical distractors
  'odd-one'(board, ch, finish) {
    const grid = ctx.el('div', `quick-grid cols-${ch.cols}`)
    for (let i = 0; i < ch.count; i++) {
      const isRight = i === ch.odd
      const artKey = isRight ? ch.target : ch.other
      const btn = makeBtn('quick-tile', isRight ? ch.target : ch.other, () => {
        if (isRight) { btn.classList.add('is-hit'); finish(true) }
        else wrongShake(btn)
      })
      if (isRight) btn.setAttribute('data-quick-right', '1')
      btn.appendChild(makeArt(artKey, artKey, 'quick-tile-art'))
      grid.appendChild(btn)
    }
    board.appendChild(grid)
  },

  // 2. Swipe the bug away
  'swipe-fly'(board, ch, finish) {
    let left = ch.swats
    const arena = ctx.el('div', 'quick-arena quick-swat-arena')
    const food = makeArt(ch.food, ch.food, 'quick-swat-food')
    const bugBtn = makeBtn('quick-swat-bug', `Swat ${ch.bug}`, e => {
      if (e && e.stopPropagation) e.stopPropagation()
      swat(60, -20)
    })
    bugBtn.setAttribute('data-quick-right', '1')
    bugBtn.appendChild(makeArt(ch.bug, ch.bug, 'quick-swat-bug-art'))
    const cue = ctx.el('div', 'quick-swat-cue', '⇄')
    cue.setAttribute('aria-hidden', 'true')
    const countBadge = ctx.el('div', 'quick-count-pill', left > 1 ? `${left} left` : 'Swipe!')

    function placeBug() {
      const x = left % 2 === ch.side ? 28 : 66
      const y = left % 2 === 0 ? 34 : 58
      bugBtn.style.left = `${x}%`
      bugBtn.style.top = `${y}%`
    }
    placeBug()

    function swat(dx, dy) {
      if (left <= 0 || nowMs() < penaltyUntil) return
      ctx.buzz(22)
      left -= 1
      if (left <= 0) {
        bugBtn.style.transform = `translate(${dx >= 0 ? 180 : -180}px, ${dy >= 0 ? 80 : -80}px) scale(0.5)`
        bugBtn.style.opacity = '0'
        finish(true, 'Swatted!')
      } else {
        countBadge.textContent = `${left} left`
        placeBug()
      }
    }

    // Follow each finger across the entire arena until its path meets the bug or it lifts.
    const tracks = new Map()
    const checkMove = (t, x, y) => {
      if (t.swatted || left <= 0 || nowMs() < penaltyUntil) return
      const rect = bugBtn.getBoundingClientRect()
      const moved = Math.hypot(x - t.startX, y - t.startY)
      if (rect.width > 0 && moved >= 14 && segmentHitsRect(t.prevX, t.prevY, x, y, rect, 24)) {
        t.swatted = true
        const dx = (x - t.prevX) || (x - t.startX)
        const dy = (y - t.prevY) || (y - t.startY)
        swat(dx, dy)
      }
      t.prevX = x
      t.prevY = y
    }
    arena.addEventListener('pointerdown', e => {
      const id = e.pointerId ?? 1
      tracks.set(id, { startX: e.clientX, startY: e.clientY, prevX: e.clientX, prevY: e.clientY, swatted: false })
      if (arena.setPointerCapture && e.pointerId !== undefined) {
        try { arena.setPointerCapture(e.pointerId) } catch {}
      }
    })
    arena.addEventListener('pointermove', e => {
      const t = tracks.get(e.pointerId ?? 1)
      if (t) checkMove(t, e.clientX, e.clientY)
    })
    arena.addEventListener('pointerup', e => {
      const id = e.pointerId ?? 1
      const t = tracks.get(id)
      if (!t) return
      tracks.delete(id)
      checkMove(t, e.clientX, e.clientY)
      if (!t.swatted && Math.hypot(e.clientX - t.startX, e.clientY - t.startY) >= 28) {
        wrongShake(arena, { lock: false })
      }
    })
    arena.addEventListener('pointercancel', e => { tracks.delete(e.pointerId ?? 1) })

    add(arena, food, cue, bugBtn, countBadge)
    board.appendChild(arena)
  },

  // 3. Hold until the vessel is full, let go in the target band
  'fill-coconut'(board, ch, finish) {
    const wrap = ctx.el('div', 'quick-split')
    const meterBox = ctx.el('div', 'quick-vessel')
    const zone = ctx.el('div', 'quick-vessel-zone')
    zone.style.bottom = `${ch.lo}%`
    zone.style.height = `${ch.hi - ch.lo}%`
    const liquid = ctx.el('div', `quick-vessel-liquid is-${ch.fill}`)
    const icon = makeArt(ch.art, ch.art, 'quick-vessel-art')
    const badge = ctx.el('span', 'quick-vessel-mark', '✓')
    zone.appendChild(badge)
    add(meterBox, liquid, zone, icon)

    const holdBtn = ctx.el('button', 'quick-hold-btn')
    holdBtn.type = 'button'
    holdBtn.setAttribute('aria-label', 'Hold to fill, let go in the band')
    holdBtn.appendChild(ctx.el('span', 'quick-hold-label', 'HOLD'))
    const hint = ctx.el('span', 'quick-hold-sub', 'Let go in ✓')
    holdBtn.appendChild(hint)

    let level = 0
    let holding = false
    let lastT = nowMs()
    let activeId = null

    trackRaf(() => {
      const t = nowMs()
      const dt = Math.min(80, Math.max(0, t - lastT))
      lastT = t
      if (holding) {
        level += (dt / ch.fillMs) * 100
        if (level >= 106) {
          holding = false
          activeId = null
          level = 0
          holdBtn.classList.remove('is-holding')
          wrongShake(meterBox, { lock: false })
          hint.textContent = 'Too full! Try again'
        }
      } else if (level > 0) {
        level = Math.max(0, level - (dt / 700) * 100)
      }
      liquid.style.transform = `scaleY(${Math.min(1, level / 100).toFixed(4)})`
      const inBand = level >= ch.lo && level <= ch.hi
      zone.classList.toggle('is-lit', inBand)
      holdBtn.classList.toggle('is-lit', inBand)
    })

    const startHold = e => {
      if (activeId !== null) return
      activeId = e.pointerId ?? 1
      holding = true
      lastT = nowMs()
      holdBtn.classList.add('is-holding')
      hint.textContent = 'Release in ✓!'
      ctx.buzz(15)
      if (holdBtn.setPointerCapture && e.pointerId !== undefined) {
        try { holdBtn.setPointerCapture(e.pointerId) } catch {}
      }
    }
    const endHold = e => {
      if (activeId === null || (e.pointerId ?? 1) !== activeId) return
      activeId = null
      holding = false
      holdBtn.classList.remove('is-holding')
      if (level >= ch.lo && level <= ch.hi) {
        finish(true, 'Just right!')
      } else if (level > 4) {
        wrongShake(meterBox, { lock: false })
        hint.textContent = level < ch.lo ? 'Hold longer!' : 'Too full!'
      }
    }
    holdBtn.addEventListener('pointerdown', startHold)
    holdBtn.addEventListener('pointerup', endHold)
    holdBtn.addEventListener('pointercancel', endHold)
    add(wrap, meterBox, holdBtn)
    board.appendChild(wrap)
  },

  // 4. Pop five bubbles
  'pop-bubbles'(board, ch, finish) {
    const arena = ctx.el('div', 'quick-arena quick-bubble-arena')
    let left = ch.spots.length
    ch.spots.forEach(([x, y], i) => {
      const b = makeBtn('quick-bubble', `Bubble ${i + 1}`, () => {
        if (b.classList.contains('is-popped')) return
        b.classList.add('is-popped')
        b.disabled = true
        ctx.buzz(18)
        left -= 1
        if (left <= 0) finish(true, 'All popped!')
      })
      b.style.left = `${x}%`
      b.style.top = `${y}%`
      const pic = makeArt(ch.art, '', 'quick-bubble-art')
      pic.style.animationDelay = `${(i % 3) * 140}ms`
      b.appendChild(pic)
      arena.appendChild(b)
    })
    board.appendChild(arena)
  },

  // 5. Connect the two matching pictures (left column to right column — tap both OR drag across!)
  'connect-pair'(board, ch, finish) {
    const wrap = ctx.el('div', 'quick-match-wrap')
    const leftCol = ctx.el('div', 'quick-match-col')
    const mid = ctx.el('div', 'quick-match-mid', '⇄')
    mid.setAttribute('aria-hidden', 'true')
    const rightCol = ctx.el('div', 'quick-match-col')

    let gotLeft = false
    let gotRight = false
    const rightBtns = []
    const leftBtns = []

    const tryComplete = () => {
      if (gotLeft && gotRight) finish(true, 'Matched!')
    }

    ch.left.forEach((artKey, i) => {
      const isRight = i === ch.leftHit
      const btn = makeBtn('quick-tile quick-match-tile', artKey, () => {
        if (isRight) {
          ctx.buzz(18)
          gotLeft = true
          btn.classList.add('is-hit')
          tryComplete()
        } else {
          wrongShake(btn)
        }
      })
      if (isRight) btn.setAttribute('data-quick-right', '1')
      btn.appendChild(makeArt(artKey, artKey, 'quick-tile-art'))
      leftCol.appendChild(btn)
      leftBtns.push({ btn, isRight })
    })

    ch.right.forEach((artKey, i) => {
      const isRight = i === ch.rightHit
      const btn = makeBtn('quick-tile quick-match-tile', artKey, () => {
        if (isRight) {
          ctx.buzz(18)
          gotRight = true
          btn.classList.add('is-hit')
          tryComplete()
        } else {
          wrongShake(btn)
        }
      })
      if (isRight) btn.setAttribute('data-quick-right', '1')
      btn.appendChild(makeArt(artKey, artKey, 'quick-tile-art'))
      rightCol.appendChild(btn)
      rightBtns.push({ btn, isRight })
    })

    // Also allow dragging a finger straight from one matching tile across to the other!
    let dragSide = null
    wrap.addEventListener('pointerdown', e => {
      const l = leftBtns.find(x => x.btn.contains(e.target))
      const r = rightBtns.find(x => x.btn.contains(e.target))
      if (l && l.isRight) dragSide = 'left'
      else if (r && r.isRight) dragSide = 'right'
    })
    const checkDrag = e => {
      if (!dragSide) return
      const targets = dragSide === 'left' ? rightBtns : leftBtns
      for (const item of targets) {
        const rect = item.btn.getBoundingClientRect()
        if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
          if (item.isRight) {
            item.btn.classList.add('is-hit')
            if (dragSide === 'left') gotRight = true
            else gotLeft = true
            dragSide = null
            tryComplete()
          }
          return
        }
      }
    }
    wrap.addEventListener('pointermove', checkDrag)
    wrap.addEventListener('pointerup', e => { checkDrag(e); dragSide = null })
    wrap.addEventListener('pointercancel', () => { dragSide = null })

    add(wrap, leftCol, mid, rightCol)
    board.appendChild(wrap)
  },

  // 6. Tap when the wave/icon is inside the target ring — ALWAYS starts OUTSIDE the ring!
  'wave-ring'(board, ch, finish) {
    const wrap = ctx.el('div', 'quick-timing-wrap')
    const track = ctx.el('div', 'quick-wave-track')
    const ring = ctx.el('div', 'quick-wave-ring')
    ring.style.width = `${ch.zone}%`
    const mover = ctx.el('div', 'quick-wave-mover')
    mover.appendChild(makeArt(ch.art, ch.art, 'quick-wave-art'))
    add(track, ring, mover)

    let inZone = false
    const tapBtn = makeBtn('quick-timing-btn', 'Tap when inside the ring', () => {
      if (inZone) {
        tapBtn.classList.add('is-hit')
        finish(true, 'Caught it!')
      } else {
        wrongShake(track)
      }
    })
    tapBtn.setAttribute('data-in-zone', '0')
    tapBtn.appendChild(ctx.el('span', 'quick-timing-label', 'TAP!'))

    const t0 = nowMs()
    const halfZone = ch.zone / 2 + 4
    // Math.cos(0) = +1 (88%) and Math.cos(PI) = -1 (12%): ALWAYS starts outside the ring!
    const startPhase = ch.side ? Math.PI : 0
    const paintPos = elapsed => {
      const angle = ((elapsed / ch.periodMs) * Math.PI * 2) + startPhase
      const pos = 50 + Math.cos(angle) * 38 // 12% to 88%, starting at edge!
      mover.style.left = `${pos.toFixed(1)}%`
      inZone = Math.abs(pos - 50) <= halfZone
      ring.classList.toggle('is-lit', inZone)
      tapBtn.classList.toggle('is-lit', inZone)
      tapBtn.setAttribute('data-in-zone', inZone ? '1' : '0')
    }
    paintPos(0)
    trackRaf(() => paintPos(nowMs() - t0))

    add(wrap, track, tapBtn)
    board.appendChild(wrap)
  },

  // 7. Put the hat on the right animal (portrait dock shows who wants the hat; NO arrow over answer!)
  'put-hat'(board, ch, finish) {
    const wrap = ctx.el('div', 'quick-hat-wrap')
    const dock = ctx.el('div', 'quick-hat-dock')
    const wantedAnimal = ch.animals[ch.target]

    const portrait = ctx.el('div', 'quick-hat-portrait')
    portrait.setAttribute('aria-label', `Put ${ch.hat} on ${wantedAnimal}`)
    portrait.appendChild(makeArt(wantedAnimal, wantedAnimal, 'quick-hat-portrait-art'))
    const plus = ctx.el('span', 'quick-hat-plus', '+')
    plus.setAttribute('aria-hidden', 'true')
    const hatEl = ctx.el('div', 'quick-hat-item')
    hatEl.appendChild(makeArt(ch.hat, ch.hat, 'quick-hat-art'))
    add(dock, portrait, plus, hatEl)

    const row = ctx.el('div', 'quick-animal-row')
    const targets = ch.animals.map((animal, i) => {
      const isRight = i === ch.target
      const btn = makeBtn('quick-animal', animal, () => {
        if (isRight) {
          btn.classList.add('is-hit')
          finish(true, 'Nice hat!')
        } else {
          wrongShake(btn)
        }
      })
      if (isRight) btn.setAttribute('data-quick-right', '1')
      btn.appendChild(makeArt(animal, animal, 'quick-animal-art'))
      row.appendChild(btn)
      return { btn, isRight }
    })

    // Drag the hat onto any animal (tap on the matching animal also works!)
    let activeId = null
    let startX = 0
    let startY = 0
    hatEl.addEventListener('pointerdown', e => {
      if (activeId !== null) return
      activeId = e.pointerId ?? 1
      startX = e.clientX
      startY = e.clientY
      hatEl.classList.add('is-dragging')
      if (hatEl.setPointerCapture && e.pointerId !== undefined) {
        try { hatEl.setPointerCapture(e.pointerId) } catch {}
      }
    })
    hatEl.addEventListener('pointermove', e => {
      if (activeId === null || (e.pointerId ?? 1) !== activeId) return
      hatEl.style.transform = `translate(${Math.round(e.clientX - startX)}px, ${Math.round(e.clientY - startY)}px) scale(1.08)`
    })
    const dropHat = e => {
      if (activeId === null || (e.pointerId ?? 1) !== activeId) return
      activeId = null
      hatEl.classList.remove('is-dragging')
      hatEl.style.transform = ''
      for (const { btn, isRight } of targets) {
        const rect = btn.getBoundingClientRect()
        if (e.clientX >= rect.left - 12 && e.clientX <= rect.right + 12 && e.clientY >= rect.top - 12 && e.clientY <= rect.bottom + 12) {
          if (isRight) { btn.classList.add('is-hit'); finish(true, 'Nice hat!') }
          else wrongShake(btn)
          return
        }
      }
    }
    hatEl.addEventListener('pointerup', dropHat)
    hatEl.addEventListener('pointercancel', dropHat)

    add(wrap, dock, row)
    board.appendChild(wrap)
  },

  // 8. Count the pictures and tap the matching number
  'count-tap'(board, ch, finish) {
    const wrap = ctx.el('div', 'quick-split')
    const display = ctx.el('div', 'quick-count-box')
    for (let i = 0; i < ch.answer; i++) {
      display.appendChild(makeArt(ch.art, ch.art, 'quick-count-img'))
    }
    const choices = ctx.el('div', 'quick-num-row')
    for (const n of ch.choices) {
      const isRight = n === ch.answer
      const btn = makeBtn('quick-num-btn', String(n), () => {
        if (isRight) { btn.classList.add('is-hit'); finish(true) }
        else wrongShake(btn)
      })
      btn.textContent = String(n)
      if (isRight) btn.setAttribute('data-quick-right', '1')
      choices.appendChild(btn)
    }
    add(wrap, display, choices)
    board.appendChild(wrap)
  },

  // 9. Follow the moving shell
  'follow-shell'(board, ch, finish) {
    const arena = ctx.el('div', 'quick-arena quick-shell-arena')
    const status = ctx.el('p', 'quick-sub-cue', 'Watch!')
    arena.appendChild(status)

    const slotX = [18, 50, 82]
    let order = [0, 1, 2]
    let readyToPick = false
    const cups = [0, 1, 2].map(cupId => {
      const isRight = cupId === ch.start
      const btn = makeBtn('quick-cup', `Shell ${cupId + 1}`, () => {
        if (!readyToPick) return
        if (isRight) {
          btn.classList.add('is-open', 'is-hit')
          finish(true, 'Found it!')
        } else {
          btn.classList.add('is-open')
          wrongShake(btn)
        }
      })
      btn.disabled = true
      if (isRight) btn.setAttribute('data-quick-right', '1')
      const prize = ctx.el('div', 'quick-cup-prize')
      if (isRight) prize.appendChild(makeArt(ch.prize, ch.prize, 'quick-cup-art'))
      const cover = ctx.el('div', 'quick-cup-cover')
      cover.appendChild(makeArt(ch.cover, ch.cover, 'quick-cup-art'))
      add(btn, prize, cover)
      btn.style.left = `${slotX[cupId]}%`
      arena.appendChild(btn)
      return btn
    })

    cups[ch.start].classList.add('is-open')
    trackTimer(setTimeout(() => {
      cups[ch.start].classList.remove('is-open')
      let delay = 260
      ch.swaps.forEach(([a, b]) => {
        trackTimer(setTimeout(() => {
          const tmp = order[a]
          order[a] = order[b]
          order[b] = tmp
          order.forEach((cupId, slot) => { cups[cupId].style.left = `${slotX[slot]}%` })
        }, delay))
        delay += 360
      })
      trackTimer(setTimeout(() => {
        readyToPick = true
        status.textContent = 'Tap it!'
        cups.forEach(c => { c.disabled = false })
      }, delay + 80))
    }, 520))

    board.appendChild(arena)
  },

  // 10. Drag the turtle to the sea
  'drag-sea'(board, ch, finish) {
    const arena = ctx.el('div', `quick-arena quick-sea-arena is-sea-${ch.seaSide}`)
    const sea = ctx.el('div', ch.wide ? 'quick-sea-zone is-wide' : 'quick-sea-zone')
    sea.appendChild(ctx.el('span', 'quick-sea-waves', '≈ ≈'))
    const arrow = ctx.el('span', 'quick-sea-arrow', ch.seaSide === 'right' ? '→' : '←')
    arrow.setAttribute('aria-hidden', 'true')
    const critter = ctx.el('div', 'quick-sea-critter')
    critter.setAttribute('role', 'img')
    critter.setAttribute('aria-label', `Drag ${ch.art} to the sea`)
    critter.appendChild(makeArt(ch.art, ch.art, 'quick-sea-art'))

    const startPct = ch.seaSide === 'right' ? 22 : 78
    critter.style.left = `${startPct}%`
    critter.style.top = '50%'

    // Track every touching pointer independently so a resting second finger never blocks or cancels dragging!
    const pointers = new Map()
    let curX = 0
    let curY = 0

    arena.addEventListener('pointerdown', e => {
      const id = e.pointerId ?? 1
      pointers.set(id, { x: e.clientX, y: e.clientY })
      critter.classList.add('is-dragging')
      if (arena.setPointerCapture && e.pointerId !== undefined) {
        try { arena.setPointerCapture(e.pointerId) } catch {}
      }
    })
    arena.addEventListener('pointermove', e => {
      const id = e.pointerId ?? 1
      const prev = pointers.get(id)
      if (!prev) return
      const dx = e.clientX - prev.x
      const dy = e.clientY - prev.y
      prev.x = e.clientX
      prev.y = e.clientY
      if (dx === 0 && dy === 0) return
      const rect = arena.getBoundingClientRect()
      const maxDx = rect.width * 0.62
      const maxDy = rect.height * 0.32
      curX = Math.max(-maxDx, Math.min(maxDx, curX + dx))
      curY = Math.max(-maxDy, Math.min(maxDy, curY + dy))
      critter.style.transform = `translate(-50%, -50%) translate(${Math.round(curX)}px, ${Math.round(curY)}px)`
      const seaRect = sea.getBoundingClientRect()
      const cRect = critter.getBoundingClientRect()
      const cx = (cRect.left + cRect.right) / 2
      if (cx >= seaRect.left && cx <= seaRect.right) {
        pointers.clear()
        finish(true, 'Splash!')
      }
    })
    const onUp = e => {
      const id = e.pointerId ?? 1
      pointers.delete(id)
      if (pointers.size === 0) critter.classList.remove('is-dragging')
    }
    arena.addEventListener('pointerup', onUp)
    arena.addEventListener('pointercancel', onUp)

    add(arena, sea, arrow, critter)
    board.appendChild(arena)
  },

  // 11. Don't touch! — ONLY a fresh touch that BEGAN on this button after the job appeared counts!
  'dont-touch'(board, ch, finish) {
    const wrap = ctx.el('div', 'quick-dont-wrap')
    const btn = ctx.el('button', 'quick-dont-btn')
    btn.type = 'button'
    btn.setAttribute('aria-label', 'Do not touch!')
    const trip = () => {
      btn.classList.add('is-tripped')
      finish(false, 'Oops! You touched it!')
    }
    // Strictly fresh pointerdown (never a lingering pointerup/click from the results screen before!)
    btn.addEventListener('pointerdown', e => {
      if (e && e.pointerType === 'mouse' && e.button !== undefined && e.button !== 0) return
      trip()
    })
    // Allow keyboard Enter/Space (detail === 0) without allowing pointer-release click synthesis.
    btn.addEventListener('click', e => {
      if (e && e.detail === 0) trip()
    })
    const art = makeArt(ch.art, ch.art, 'quick-dont-art')
    const stopRing = ctx.el('span', 'quick-dont-stop', 'NO!')
    stopRing.setAttribute('aria-hidden', 'true')
    const zzz = ctx.el('span', 'quick-dont-zzz', 'Zzz')
    zzz.setAttribute('aria-hidden', 'true')
    add(btn, art, stopRing, zzz)
    wrap.appendChild(btn)
    board.appendChild(wrap)
  },

  // 12. Trace the path (drag across checkpoints 1..N OR tap them in order)
  'trace-path'(board, ch, finish) {
    const arena = ctx.el('div', 'quick-arena quick-trace-arena')
    let nextIdx = 0

    for (let i = 0; i < ch.points.length - 1; i++) {
      const [x1, y1] = ch.points[i]
      const [x2, y2] = ch.points[i + 1]
      for (let d = 1; d <= 3; d++) {
        const dot = ctx.el('span', 'quick-trace-dot')
        dot.style.left = `${x1 + ((x2 - x1) * d) / 4}%`
        dot.style.top = `${y1 + ((y2 - y1) * d) / 4}%`
        arena.appendChild(dot)
      }
    }

    const nodes = ch.points.map(([x, y], i) => {
      const btn = makeBtn(i === 0 ? 'quick-trace-node is-next' : 'quick-trace-node', `Point ${i + 1}`, () => hit(i))
      btn.textContent = String(i + 1)
      btn.style.left = `${x}%`
      btn.style.top = `${y}%`
      btn.setAttribute('data-quick-node', String(i))
      arena.appendChild(btn)
      return btn
    })

    function hit(i) {
      if (i !== nextIdx) return
      ctx.buzz(18)
      nodes[i].classList.remove('is-next')
      nodes[i].classList.add('is-hit')
      nextIdx += 1
      if (nextIdx >= nodes.length) finish(true, 'Traced!')
      else nodes[nextIdx].classList.add('is-next')
    }

    const activePointers = new Set()
    const checkPoint = (cx, cy) => {
      if (nextIdx >= nodes.length) return
      const rect = nodes[nextIdx].getBoundingClientRect()
      if (cx >= rect.left - 14 && cx <= rect.right + 14 && cy >= rect.top - 14 && cy <= rect.bottom + 14) {
        hit(nextIdx)
      }
    }
    arena.addEventListener('pointerdown', e => {
      activePointers.add(e.pointerId ?? 1)
      checkPoint(e.clientX, e.clientY)
    })
    arena.addEventListener('pointermove', e => {
      if (activePointers.has(e.pointerId ?? 1)) checkPoint(e.clientX, e.clientY)
    })
    const clearP = e => { activePointers.delete(e.pointerId ?? 1) }
    arena.addEventListener('pointerup', clearP)
    arena.addEventListener('pointercancel', clearP)

    board.appendChild(arena)
  },

  // 13. Tap in order of size (smallest -> largest)
  'size-order'(board, ch, finish) {
    const wrap = ctx.el('div', 'quick-split')
    const cue = ctx.el('div', 'quick-size-cue')
    cue.setAttribute('aria-hidden', 'true')
    add(cue, ctx.el('span', 'quick-bar s1'), ctx.el('span', 'quick-bar s2'), ctx.el('span', 'quick-bar s3'), ctx.el('span', 'quick-arrow-inline', '→'))

    const grid = ctx.el('div', ch.order.length === 4 ? 'quick-grid cols-2 quick-size-grid' : 'quick-size-row')
    let expected = 0
    const scales = ch.order.length === 4 ? [0.50, 0.68, 0.86, 1.04] : [0.56, 0.80, 1.04]

    ch.order.forEach(rank => {
      const btn = makeBtn('quick-size-btn', `Size ${rank + 1}`, () => {
        if (btn.classList.contains('is-hit')) return
        if (rank === expected) {
          ctx.buzz(18)
          btn.classList.add('is-hit')
          btn.disabled = true
          expected += 1
          if (expected >= ch.order.length) finish(true, 'In order!')
        } else {
          wrongShake(btn)
        }
      })
      btn.setAttribute('data-quick-rank', String(rank))
      const pic = makeArt(ch.art, ch.art, 'quick-size-art')
      pic.style.transform = `scale(${scales[rank]})`
      btn.appendChild(pic)
      grid.appendChild(btn)
    })

    add(wrap, cue, grid)
    board.appendChild(wrap)
  },

  // 14. Which one is missing?
  'spot-missing'(board, ch, finish) {
    const wrap = ctx.el('div', 'quick-split')
    const showcase = ctx.el('div', 'quick-missing-row')
    const slots = ch.items.map((artKey, i) => {
      const box = ctx.el('div', 'quick-missing-slot')
      box.appendChild(makeArt(artKey, artKey, 'quick-missing-art'))
      showcase.appendChild(box)
      return { box, i }
    })

    const choices = ctx.el('div', 'quick-choice-row')
    const goneArt = ch.items[ch.gone]
    const btns = ch.choices.map(artKey => {
      const isRight = artKey === goneArt
      const btn = makeBtn('quick-tile', artKey, () => {
        if (btn.disabled) return
        if (isRight) { btn.classList.add('is-hit'); finish(true, 'Spotted!') }
        else wrongShake(btn)
      })
      btn.disabled = true
      if (isRight) btn.setAttribute('data-quick-right', '1')
      btn.appendChild(makeArt(artKey, artKey, 'quick-tile-art'))
      choices.appendChild(btn)
      return btn
    })

    trackTimer(setTimeout(() => {
      const target = slots[ch.gone].box
      target.replaceChildren(ctx.el('span', 'quick-missing-q', '?'))
      target.classList.add('is-gone')
      btns.forEach(b => { b.disabled = false })
    }, ch.peekMs))

    add(wrap, showcase, choices)
    board.appendChild(wrap)
  },

  // 15. Copy three taps of a visual rhythm (distinct shapes ● ▲ ■)
  'rhythm-copy'(board, ch, finish) {
    const wrap = ctx.el('div', 'quick-split')
    const status = ctx.el('div', 'quick-rhythm-dots')
    const dots = ch.seq.map(() => {
      const d = ctx.el('span', 'quick-rhythm-dot')
      status.appendChild(d)
      return d
    })

    const row = ctx.el('div', 'quick-pad-row')
    const shapes = ['●', '▲', '■']
    let step = 0
    let ready = false

    const pads = Array.from({ length: ch.pads }, (_, i) => {
      const btn = makeBtn(`quick-pad is-pad-${i}`, `Drum ${i + 1}`, () => {
        if (!ready) return
        btn.classList.add('is-flash')
        trackTimer(setTimeout(() => btn.classList.remove('is-flash'), 150))
        if (i === ch.seq[step]) {
          ctx.buzz(20)
          dots[step].classList.add('is-done')
          step += 1
          if (step >= ch.seq.length) finish(true, 'On beat!')
        } else {
          wrongShake(btn)
          step = 0
          dots.forEach(d => d.classList.remove('is-done'))
        }
      })
      btn.disabled = true
      btn.setAttribute('data-quick-pad', String(i))
      add(btn, ctx.el('span', 'quick-pad-shape', shapes[i]), ctx.el('span', 'quick-pad-num', String(i + 1)))
      row.appendChild(btn)
      return btn
    })

    ch.seq.forEach((padIdx, idx) => {
      trackTimer(setTimeout(() => {
        pads[padIdx].classList.add('is-flash')
        dots[idx].classList.add('is-lit')
      }, 120 + idx * 320))
      trackTimer(setTimeout(() => {
        pads[padIdx].classList.remove('is-flash')
      }, 330 + idx * 320))
    })
    trackTimer(setTimeout(() => {
      ready = true
      dots.forEach(d => d.classList.remove('is-lit'))
      pads.forEach(p => { p.disabled = false })
    }, 150 + ch.seq.length * 320))

    add(wrap, status, row)
    board.appendChild(wrap)
  },

  // 16. Tap fast to crack the coconut open (counts every independent finger tap!)
  'crack-coconut'(board, ch, finish) {
    const wrap = ctx.el('div', 'quick-crack-wrap')
    let hits = 0
    const count = ctx.el('span', 'quick-count-pill', `${ch.taps} taps`)
    const btn = makeBtn('quick-crack-btn', `Tap ${ch.taps} times`, () => {
      hits += 1
      ctx.buzz(18)
      const left = Math.max(0, ch.taps - hits)
      count.textContent = left > 0 ? `${left} left` : 'Cracked!'
      const pct = Math.min(1, hits / ch.taps)
      barFill.style.transform = `scaleX(${pct.toFixed(3)})`
      if (!ctx.reducedMotion) {
        btn.style.transform = `scale(${1 + pct * 0.08}) rotate(${hits % 2 ? -5 : 5}deg)`
      }
      if (hits >= ch.taps) finish(true, 'Cracked!')
    })
    btn.appendChild(makeArt(ch.art, ch.art, 'quick-crack-art'))
    const bar = ctx.el('div', 'quick-mini-bar')
    const barFill = ctx.el('div', 'quick-mini-fill')
    barFill.style.transform = 'scaleX(0)'
    bar.appendChild(barFill)
    add(wrap, count, btn, bar)
    board.appendChild(wrap)
  },

  // 17. Rotate the tilted picture upright (always 2 or 3 taps)
  'turn-upright'(board, ch, finish) {
    const wrap = ctx.el('div', 'quick-crack-wrap')
    let angle = ch.startAngle
    const marker = ctx.el('span', 'quick-up-cue', '▲ UP')
    const btn = makeBtn('quick-turn-btn', 'Tap to turn upright', () => {
      angle = (angle + 90) % 360
      ctx.buzz(18)
      pic.style.transform = `rotate(${angle}deg)`
      if (angle === 0) finish(true, 'Upright!')
    })
    const pic = makeArt(ch.art, ch.art, 'quick-turn-art')
    pic.style.transform = `rotate(${angle}deg)`
    const badge = ctx.el('span', 'quick-turn-badge', '↻')
    add(btn, pic, badge)
    add(wrap, marker, btn)
    board.appendChild(wrap)
  },

  // 18. Swipe the direction the giant arrow points
  'swipe-direction'(board, ch, finish) {
    const arena = ctx.el('div', 'quick-arena quick-dir-arena')
    let idx = 0
    const arrow = ctx.el('div', 'quick-dir-arrow', ARROWS[ch.dirs[0]])
    const art = makeArt(ch.art, ch.art, 'quick-dir-art')
    const progress = ctx.el('div', 'quick-count-pill', ch.dirs.length > 1 ? `1 / ${ch.dirs.length}` : 'Swipe!')

    bindSwipe(arena, (dx, dy) => {
      if (idx >= ch.dirs.length) return
      const dir = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up')
      if (dir === ch.dirs[idx]) {
        ctx.buzz(22)
        idx += 1
        if (idx >= ch.dirs.length) {
          finish(true, 'Swiped!')
        } else {
          arrow.textContent = ARROWS[ch.dirs[idx]]
          progress.textContent = `${idx + 1} / ${ch.dirs.length}`
        }
      } else {
        wrongShake(arrow, { lock: false })
      }
    })

    add(arena, art, arrow, progress)
    board.appendChild(arena)
  },

  // 19. Uncover the hidden treasure (dense overlapping blanket completely hides prize in both orientations!)
  'clear-sand'(board, ch, finish) {
    const arena = ctx.el('div', 'quick-arena quick-sand-arena')
    const prize = makeArt(ch.prize, ch.prize, 'quick-sand-prize')
    arena.appendChild(prize)

    // Tightly overlapping puffs anchored in px around center (center puff LAST so it sits on top)
    // so the prize is 100% covered on every screen size and orientation (portrait, landscape, tablet).
    const offsets = ch.puffs === 5
      ? [[-24, -18], [24, -18], [-24, 18], [24, 18], [0, 0]]
      : [[-22, -16], [22, -16], [0, 20], [0, 0]]
    let left = offsets.length
    const puffs = offsets.map(([dx, dy], i) => {
      const btn = makeBtn(`quick-puff is-${ch.cover}`, `Clear ${ch.cover} ${i + 1}`, e => {
        if (e && e.stopPropagation) e.stopPropagation()
        clearOne(btn)
      })
      btn.style.left = dx === 0 ? '50%' : `calc(50% + ${dx}px)`
      btn.style.top = dy === 0 ? '50%' : `calc(50% + ${dy}px)`
      arena.appendChild(btn)
      return btn
    })

    function clearOne(btn) {
      if (btn.classList.contains('is-gone')) return
      btn.classList.add('is-gone')
      btn.disabled = true
      ctx.buzz(15)
      left -= 1
      if (left <= 0) {
        prize.classList.add('is-revealed')
        finish(true, 'Found it!')
      }
    }

    // Each cover needs its own tap or wipe stroke (never clearing all 5 with one tap in the middle!).
    // During a drag/wipe, clear at most ONE topmost puff after the finger travels >= 28 px.
    const wiping = new Map()
    arena.addEventListener('pointerdown', e => {
      wiping.set(e.pointerId ?? 1, { lastX: e.clientX, lastY: e.clientY })
    })
    arena.addEventListener('pointermove', e => {
      const w = wiping.get(e.pointerId ?? 1)
      if (!w) return
      if (Math.hypot(e.clientX - w.lastX, e.clientY - w.lastY) < 28) return
      // Inspect from top of stack down so only ONE puff clears per wipe step.
      for (let i = puffs.length - 1; i >= 0; i--) {
        const p = puffs[i]
        if (p.classList.contains('is-gone')) continue
        const r = p.getBoundingClientRect()
        if (e.clientX >= r.left - 4 && e.clientX <= r.right + 4 && e.clientY >= r.top - 4 && e.clientY <= r.bottom + 4) {
          w.lastX = e.clientX
          w.lastY = e.clientY
          clearOne(p)
          break
        }
      }
    })
    const stopWipe = e => { wiping.delete(e.pointerId ?? 1) }
    arena.addEventListener('pointerup', stopWipe)
    arena.addEventListener('pointercancel', stopWipe)

    board.appendChild(arena)
  },

  // 20. Match the dark silhouette
  'match-shadow'(board, ch, finish) {
    const wrap = ctx.el('div', 'quick-split')
    const shadowBox = ctx.el('div', 'quick-shadow-box')
    const shadowImg = makeArt(ch.choices[ch.answer], 'Mystery shadow', 'quick-shadow-img', '?')
    shadowBox.appendChild(shadowImg)

    const grid = ctx.el('div', ch.choices.length === 4 ? 'quick-grid cols-2' : 'quick-choice-row')
    ch.choices.forEach((artKey, i) => {
      const isRight = i === ch.answer
      const btn = makeBtn('quick-tile', artKey, () => {
        if (isRight) { btn.classList.add('is-hit'); finish(true) }
        else wrongShake(btn)
      })
      if (isRight) btn.setAttribute('data-quick-right', '1')
      btn.appendChild(makeArt(artKey, artKey, 'quick-tile-art'))
      grid.appendChild(btn)
    })

    add(wrap, shadowBox, grid)
    board.appendChild(wrap)
  },

  // 21. Boop the peeking critter as it pops up from 4 sand holes!
  'whack-crab'(board, ch, finish) {
    const wrap = ctx.el('div', 'quick-split')
    let hits = 0
    const badge = ctx.el('span', 'quick-whack-badge', ch.hits > 1 ? `0 / ${ch.hits}` : 'Boop!')
    const grid = ctx.el('div', 'quick-grid cols-2 quick-hole-grid')

    let activeHole = ch.holes[0]
    let stepIdx = 0

    const holes = [0, 1, 2, 3].map(i => {
      const btn = makeBtn('quick-hole', `Hole ${i + 1}`, () => {
        if (i !== activeHole) {
          wrongShake(btn)
          return
        }
        ctx.buzz(22)
        hits += 1
        badge.textContent = ch.hits > 1 ? `${hits} / ${ch.hits}` : 'Booped!'
        btn.classList.add('is-hit')
        if (hits >= ch.hits) {
          finish(true, 'Booped!')
        } else {
          // Immediately hop to a fresh hole for the next boop!
          stepIdx = (stepIdx + 1) % ch.holes.length
          setHole(ch.holes[stepIdx])
        }
      })
      const critter = ctx.el('div', 'quick-hole-critter')
      critter.appendChild(makeArt(ch.art, ch.art, 'quick-hole-art'))
      const rim = ctx.el('span', 'quick-hole-rim')
      rim.setAttribute('aria-hidden', 'true')
      add(btn, critter, rim)
      grid.appendChild(btn)
      return btn
    })

    function setHole(idx) {
      activeHole = idx
      holes.forEach((h, i) => {
        const up = i === idx
        h.classList.toggle('is-up', up)
        h.classList.remove('is-hit')
        h.setAttribute('data-quick-right', up ? '1' : '0')
      })
    }
    setHole(ch.holes[0])

    trackInterval(setInterval(() => {
      stepIdx = (stepIdx + 1) % ch.holes.length
      setHole(ch.holes[stepIdx])
    }, ch.stepMs))

    add(wrap, badge, grid)
    board.appendChild(wrap)
  },

  // 22. Flip all dark lanterns ON (don't turn off the ones already lit!)
  'switch-all'(board, ch, finish) {
    const state = [...ch.start]
    const grid = ctx.el('div', state.length === 4 ? 'quick-grid cols-2 quick-switch-grid' : 'quick-choice-row')

    const btns = state.map((on, i) => {
      const btn = makeBtn(on ? 'quick-switch is-on' : 'quick-switch', `Light ${i + 1}`, () => {
        state[i] = state[i] ? 0 : 1
        ctx.buzz(18)
        sync(i)
        if (state.every(v => v === 1)) finish(true, 'All lit!')
      })
      const art = makeArt(ch.art, ch.art, 'quick-switch-art')
      const tag = ctx.el('span', 'quick-switch-tag', on ? 'ON' : 'OFF')
      add(btn, art, tag)
      grid.appendChild(btn)
      return { btn, tag }
    })

    function sync(i) {
      const on = state[i] === 1
      btns[i].btn.classList.toggle('is-on', on)
      btns[i].btn.setAttribute('aria-pressed', String(on))
      btns[i].btn.setAttribute('data-quick-right', on ? '0' : '1')
      btns[i].tag.textContent = on ? 'ON' : 'OFF'
    }
    state.forEach((_, i) => sync(i))

    board.appendChild(grid)
  },
}

// ---- Reveal phase (2.4s between challenges)

function drawReveal(view) {
  clearOldStageKeys()
  if (Array.isArray(view.preload)) void preloadKeys(view.preload)
  const mine = view.mine || { ok: false, ms: null, pts: 0, speed: 0, streakBonus: 0, streak: 0 }
  const card = ctx.el('div', mine.ok ? 'quick-reveal is-good' : 'quick-reveal is-miss')
  const badge = ctx.el('div', 'quick-reveal-badge', mine.ok ? `+${mine.pts}` : '0')
  const title = ctx.el('h1', 'quick-reveal-title', mine.ok ? 'Nice hands!' : 'Next one!')

  const details = []
  if (mine.ok && view.challenge?.id !== 'dont-touch') details.push(fmtSec(mine.ms))
  if (mine.speed > 0) details.push(`Speed +${mine.speed}`)
  if (mine.streakBonus > 0) details.push(`${mine.streak} in a row! +${mine.streakBonus}`)
  else if (mine.streak >= 2) details.push(`${mine.streak} in a row`)

  const fastest = view.fastest
  let fastLine = null
  if (fastest && view.challenge?.id !== 'dont-touch') {
    const who = fastest.rival
      ? `${fastest.name} (Computer)`
      : fastest.id === view.you?.id ? 'You were fastest!' : `${ctx.name(findPlayer(view, fastest.id) || { name: 'Player' })} was fastest`
    fastLine = ctx.el('p', 'quick-reveal-fast', fastest.id === view.you?.id ? `Fastest: ${fmtSec(fastest.ms)}!` : `${who}: ${fmtSec(fastest.ms)}`)
  }

  add(card,
    badge,
    title,
    details.length > 0 ? ctx.el('p', 'quick-reveal-detail', details.join(' · ')) : null,
    fastLine,
    view.nextDouble ? ctx.el('p', 'quick-reveal-double', 'Next: last job — DOUBLE points!') : null,
  )
  root.replaceChildren(card)
}

// ---- Panel contract

export default {
  mount(el, tools) {
    root = el
    ctx = tools
    drawnStage = null
    drawnPhase = null
  },

  update(view) {
    if (!view || !root) return
    if (Array.isArray(view.players)) {
      for (const p of view.players) if (p?.avatar) void loadArtKey(p.avatar)
    }
    if (view.stageNumber !== drawnStage || view.phase !== drawnPhase) {
      cleanup()
      drawnStage = view.stageNumber
      drawnPhase = view.phase
      if (view.phase === 'ready') drawReady(view)
      else if (view.phase === 'play') drawPlay(view)
      else if (view.phase === 'reveal') drawReveal(view)
    } else if (view.phase === 'play') {
      if (waitingRowRef) waitingRowRef.update(view)
      if (view.mine && activeDoneFn) {
        activeDoneFn(view.mine.ok, view.mine.ok ? 'Done!' : 'Missed')
      }
    }
  },

  unmount() {
    cleanup()
    waitingImgCache.clear()
    root = null
  },
}
