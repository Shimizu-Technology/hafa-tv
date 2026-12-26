// Steering without a thumb on the pad: with the arrow keys or W A S D, or right on the picture. Both become a finger on the pad,
// so that the pad, the knob and everything a game shows there go along as they would on a phone.
//
//   const hands = createHands({ over, pad, kind, onKeys })
//                                       over: the layer on the picture. pad(): the pad now, or null
//                                       kind(): 'steer' or 'slide'. The keys' finger goes back and forth in 'slide'

// By where the key is, so it's the same four on every keyboard.
const KEYS = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
  KeyA: [-1, 0], KeyD: [1, 0], KeyW: [0, -1], KeyS: [0, 1],
}
const REACH = 78 // Further than the pad's full speed.
const READY_MS = 90 // From nothing to full speed.
const SLIDES_A_SECOND = 1.15 // Pads.
const [KEY_FINGER, PICTURE_FINGER] = [9_001, 9_002]

export function createHands({ over, pad, kind, onKeys = () => {} }) {
  // ---- Whether the words are for keys or for a thumb. Not every browser on a computer says that it has a mouse, so no
  // touch screen is enough, and so is using a mouse or one of the keys. A touch on such a computer changes nothing.
  let hasKeys = matchMedia('(hover: hover) and (pointer: fine)').matches || navigator.maxTouchPoints === 0
  function foundKeys() {
    if (hasKeys) return
    hasKeys = true
    onKeys()
  }
  for (const type of ['pointermove', 'pointerdown']) {
    addEventListener(type, ev => { if (ev.isTrusted && ev.pointerType === 'mouse') foundKeys() }, { capture: true, passive: true })
  }

  function finger(type, id, x, y) {
    const to = pad()
    to?.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'mouse', isPrimary: true, bubbles: true, cancelable: true, clientX: x, clientY: y }))
  }
  const middle = box => [box.left + box.width / 2, box.top + box.height / 2]

  // ---- The keys

  const down = new Set()
  let loop = null
  let last = 0
  let push = 0
  let along = 0.5 // Where the keys' finger is on a sliding pad.

  function turn(time) {
    loop = null
    const to = pad()
    if (down.size === 0 || !to) return stop()
    const passed = Math.min(100, time - last)
    last = time
    const box = to.getBoundingClientRect()
    const [x, y] = [...down].reduce(([a, b], key) => [a + KEYS[key][0], b + KEYS[key][1]], [0, 0])
    const [midX, midY] = middle(box)
    if (kind() === 'slide') {
      along = Math.max(0.02, Math.min(0.98, along + Math.sign(x) * SLIDES_A_SECOND * passed / 1_000))
      finger('pointermove', KEY_FINGER, box.left + along * box.width, midY)
    } else {
      push = Math.min(1, push + passed / READY_MS)
      const far = Math.hypot(x, y) || 1
      finger('pointermove', KEY_FINGER, midX + x / far * REACH * push, midY + y / far * REACH * push)
    }
    loop = requestAnimationFrame(turn)
    return undefined
  }
  function stop() {
    if (loop !== null) cancelAnimationFrame(loop)
    loop = null
    down.clear()
    finger('pointerup', KEY_FINGER, 0, 0)
  }
  addEventListener('keydown', ev => {
    if (!Object.hasOwn(KEYS, ev.code) || !pad() || !kind() || ev.altKey || ev.ctrlKey || ev.metaKey) return
    ev.preventDefault()
    foundKeys()
    if (ev.repeat || down.has(ev.code)) return
    down.add(ev.code)
    if (loop !== null) return
    const box = pad().getBoundingClientRect()
    const [x, y] = middle(box)
    push = 0
    last = performance.now()
    finger('pointerdown', KEY_FINGER, kind() === 'slide' ? box.left + along * box.width : x, y)
    loop = requestAnimationFrame(turn)
  })
  addEventListener('keyup', ev => {
    if (down.delete(ev.code) && down.size === 0) stop()
  })
  addEventListener('blur', () => { if (down.size > 0) stop() })

  // ---- The picture

  let held = null // { id, x, y }

  function follow(type, ev) {
    const box = pad()?.getBoundingClientRect()
    if (!box) return
    if (kind() === 'slide') {
      const from = over.getBoundingClientRect()
      along = Math.max(0, Math.min(1, (ev.clientX - from.left) / from.width))
      finger(type, PICTURE_FINGER, box.left + along * box.width, middle(box)[1])
    } else {
      const [x, y] = middle(box)
      finger(type, PICTURE_FINGER, x + ev.clientX - held.x, y + ev.clientY - held.y)
    }
  }
  over.addEventListener('pointerdown', ev => {
    if (held || (ev.pointerType === 'mouse' && ev.button !== 0) || !pad()) return
    held = { id: ev.pointerId, x: ev.clientX, y: ev.clientY }
    try { over.setPointerCapture(ev.pointerId) } catch {}
    follow('pointerdown', ev)
  })
  over.addEventListener('pointermove', ev => { if (held?.id === ev.pointerId) follow('pointermove', ev) })
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    over.addEventListener(type, ev => {
      if (held?.id !== ev.pointerId) return
      held = null
      finger('pointerup', PICTURE_FINGER, 0, 0)
    })
  }
  // No scroll, zoom or magnifier while steering there.
  over.addEventListener('touchstart', ev => { if (ev.cancelable && pad()) ev.preventDefault() }, { passive: false })

  return { hasKeys: () => hasKeys }
}
