import { bodyPhone } from './body.js'

function controls(surface, ctx, { controls: motion }) {
  const { input } = ctx
  let lane = 0, pose = 0, timer = null, finger = null
  surface.tabIndex = 0
  const instructions = ctx.el('span', 'lantern-swipe', 'Arrow keys also work')
  const buttons = ctx.el('div', 'lantern-actions')
  const send = () => input.steer(lane, pose, true)
  const forget = input.onRelease(() => {
    clearTimeout(timer)
    timer = null
    lane = pose = 0
    finger = null
  })

  function move(direction) {
    if (direction === 'left') lane = Math.max(-1, lane - 1)
    if (direction === 'right') lane = Math.min(1, lane + 1)
    if (direction === 'jump') {
      clearTimeout(timer)
      pose = 0
      send()
      input.fire()
      return
    }
    if (direction === 'duck' || direction === 'flare') {
      clearTimeout(timer)
      pose = direction === 'duck' ? 0.8 : -0.8
      timer = setTimeout(() => { pose = 0; send() }, motion[direction])
    }
    send()
  }

  for (const [name, label] of [['left', 'Left'], ['right', 'Right'], ['jump', 'Jump'], ['duck', 'Duck'], ['flare', 'Flare']]) {
    const button = ctx.el('button', 'btn btn-secondary', label)
    button.type = 'button'
    button.addEventListener('click', () => move(name))
    buttons.appendChild(button)
  }
  surface.append(instructions, buttons)

  function start(event) {
    if (finger || event.target.closest('button') || event.button !== 0) return
    finger = { id: event.pointerId, x: event.clientX, y: event.clientY, used: false }
    surface.setPointerCapture(event.pointerId)
  }

  function drag(event) {
    if (!finger || finger.id !== event.pointerId || finger.used) return
    const x = event.clientX - finger.x, y = event.clientY - finger.y
    if (Math.max(Math.abs(x), Math.abs(y)) < motion.distance) return
    finger.used = true
    move(Math.abs(x) >= Math.abs(y) ? (x < 0 ? 'left' : 'right') : (y < 0 ? 'jump' : 'duck'))
  }

  function stop(event) {
    if (finger?.id === event.pointerId) finger = null
  }

  function key(event) {
    const direction = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'jump', ArrowDown: 'duck', f: 'flare' }[event.key]
    if (!direction || event.metaKey || event.ctrlKey || event.altKey ||
        event.target.closest('input, textarea, select, [contenteditable]')) return
    event.preventDefault()
    if (!event.repeat) move(direction)
  }

  surface.addEventListener('pointerdown', start)
  surface.addEventListener('pointermove', drag)
  surface.addEventListener('pointerup', stop)
  surface.addEventListener('pointercancel', stop)
  surface.addEventListener('lostpointercapture', stop)
  document.addEventListener('keydown', key)
  send()
  return () => {
    document.removeEventListener('keydown', key)
    clearTimeout(timer)
    forget()
    input.lift()
  }
}

export default bodyPhone({
  hello: 'Carry the lantern',
  cheer: 'Watch for the next opening.',
  thumb: { words: 'Swipe left, right, up or down', mount: controls },
})
