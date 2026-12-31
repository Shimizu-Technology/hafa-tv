import assert from 'node:assert/strict'
import test from 'node:test'
import { pretendBodyTv } from '../../test-body.mjs'

async function booth() {
  const page = await pretendBodyTv(new URL('.', import.meta.url))
  const { panel, window } = page
  const listeners = new Map()
  panel.unmount()
  window.document.addEventListener = (event, fn) => listeners.set(event, fn)
  window.document.removeEventListener = event => listeners.delete(event)
  panel.mount(page.root, page.ctx)
  const canvas = page.root.children.at(-1).children[0].getContext()
  let clears = 0
  canvas.clearRect = () => { clears++ }
  const img = []
  const created = window.document.createElement
  window.document.createElement = tag => {
    const node = created(tag)
    if (tag === 'img') img.push(Object.assign(node, { width: 640, height: 480, naturalWidth: 640 }))
    return node
  }
  const timers = new Map()
  let n = 0, id = 0
  window.setTimeout = (fn, after) => { timers.set(++id, { fn, at: page.now + after }); return id }
  window.clearTimeout = id => timers.delete(id)
  const props = { stageNumber: 4, step: 'play', slots: [0, 1], people: 2, camera: true, sit: true }
  const joints = [25, 26, 19, 36, 31, 36, 17, 46, 34, 46, 12, 55, 38, 55, 22, 60, 29, 60, 20, 71, 30, 71, 20, 91, 30, 91]
  const pair = [joints, joints.map((p, i) => i % 2 ? p : p + 50)]
  const active = () => img.filter(one => one.src)
  const move = (fx, here = 1) => {
    const frame = [2, [24, 0, 2400, 0], [[here, here ? 0 : 4, 0, 0, 0, 9, 5, 25, 44], [here, here ? 0 : 4, 0, 0, 0, 9, 5, 75, 44]], [133, ...pair],
      [0, fx, 0, [[1, 50, 1], [3, 50, 2]]]]
    page.draws = 0
    panel.frame(frame)
    panel.draw(frame, frame, 0, frame)
    assert.ok(page.draws > 0 && page.draws < 1500, `drawing calls: ${page.draws}`)
  }
  const at = ms => {
    page.now = ms
    for (const [key, timer] of timers) {
      if (timer.at > ms) continue
      timers.delete(key)
      timer.fn()
    }
  }
  const send = (round = props.stageNumber, age = 0) => {
    const src = `/mirror/synthetic/${++n}`
    panel.mirror({ n, src, round, age, wide: 133, joints: pair.flat() })
    return img.find(picture => picture.src === src)
  }
  panel.update(props)
  const hide = hidden => {
    window.document.hidden = hidden
    listeners.get('visibilitychange')?.()
  }
  return { panel, props, at, send, move, active, img, hide, clears: () => clears }
}

test('echo holds two seconds at most, with a bounded number of images', async () => {
  const { panel, at, send, move, active } = await booth()
  move(4)
  for (let i = 0; i < 35; i++) {
    at(i * 60) // Even if a sender delivered faster than it was meant to.
    send().onload()
    move(4)
    assert.ok(active().length <= 24)
  }
  assert.equal(active().length, 24)
  at(34 * 60 + 2000)
  assert.equal(active().length, 0, 'expiry holds even if the page does not draw another frame')
  send().onload()
  at(4130)
  send().onload()
  assert.equal(active().length, 2)
  move(6)
  assert.equal(active().length, 0, 'leaving the echo trick clears its whole history')
  panel.unmount()
})

test('regular tricks keep only one decoded image; late decodes cannot put it back after leaving', async () => {
  const { panel, send, move, active, props, clears } = await booth()
  move(0)
  const old = send()
  old.onload()
  send().onload()
  assert.equal(old.src, '')
  assert.equal(active().length, 1)
  const flying = send(), arrives = flying.onload
  move(3)
  assert.equal(active().length, 0, 'new trick clears both the picture and the outstanding request')
  arrives()
  assert.equal(active().length, 0)
  send().onload()
  move(3)
  const before = clears()
  panel.mirror({ n: 0 })
  assert.equal(clears(), before + 1, 'clear the already-painted JPEG before the next animation frame')
  assert.equal(active().length, 0, 'Outline only')
  send().onload()
  panel.update({ ...props, camera: false })
  assert.equal(active().length, 0, 'camera off')
  panel.update({ ...props, stageNumber: 5 })
  move(7)
  assert.equal(send(4), undefined, 'a picture from the last room stage')
  assert.equal(send(5, 2000), undefined, 'an old picture that reached the TV late')
  send(5).onload()
  panel.update({ ...props, stageNumber: 6, step: 'rest' })
  assert.equal(active().length, 0, 'only drawn figures at the end')
  assert.equal(send(6), undefined)
  panel.update({ ...props, stageNumber: 7 })
  move(4)
  send(7).onload()
  panel.unmount()
  assert.equal(active().length, 0, 'leaving the game')
})

test('a dropped look keeps the echo and a lens or step change clears it immediately', async () => {
  const { panel, props, at, send, move, active } = await booth()
  at(100)
  move(4)
  send().onload()
  at(300)
  move(4, 0)
  assert.equal(active().length, 1)
  at(460)
  move(4)
  send().onload()
  assert.equal(active().length, 2, 'the single missing look did not erase the echo')
  panel.update({ ...props, turning: true })
  assert.equal(active().length, 0, 'the lens is changing')
  move(4)
  assert.equal(send(), undefined, 'a picture cannot start loading during a turn')
  panel.update(props)
  move(4)
  send().onload()
  panel.update({ ...props, step: 'rest' })
  assert.equal(active().length, 0, 'a step change clears the film with the same stage number')
  move(4)
  assert.equal(send(), undefined, 'rest cannot open a picture even if it sees a play frame')
  panel.update(props)
  move(4)
  send().onload()
  move(4, 0)
  at(1061)
  move(4, 0)
  assert.equal(active().length, 0, 'a lost camera expires the film after the grace period')
  panel.unmount()
})


test('an expired notice cannot displace an eligible image queued behind a decode', async () => {
  const { panel, move, send, img } = await booth()
  move(0)
  const decoding = send()
  assert.ok(decoding)
  send()
  send(4, 2000)
  decoding.onload()
  assert.equal(img.at(-1).src, '/mirror/synthetic/2')
  panel.unmount()
})

test('hiding the TV clears the echo, the canvas and its outstanding decode', async () => {
  const { panel, move, send, active, hide, clears } = await booth()
  move(4)
  send().onload()
  send().onload()
  move(4)
  const arrives = send().onload
  assert.equal(active().length, 3)
  const before = clears()
  hide(true)
  assert.equal(clears(), before + 1)
  assert.equal(active().length, 0)
  arrives()
  assert.equal(send(), undefined)
  hide(false)
  assert.equal(active().length, 0)
  send().onload()
  assert.equal(active().length, 1)
  panel.unmount()
})
