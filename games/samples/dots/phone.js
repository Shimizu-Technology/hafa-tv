// The phone's part of Dots: one big pad for the thumb, and a button.

let root, ctx, drawn, parts, timer

const COLOURS = ['#ff6b6b', '#4fc3ff', '#ffd13b', '#b79bff', '#4be0c0', '#ff8ac6', '#7be07b', '#ffa552']

function draw(view) {
  clearInterval(timer)
  root.replaceChildren()
  ctx.input.stop()
  const words = ctx.el('p', 'dots-words')
  const pad = ctx.el('div', 'dots-pad')
  const share = ctx.el('p', 'dots-share')
  const button = ctx.el('button', 'dots-splash', 'Splash')
  button.type = 'button'
  pad.style.setProperty('--live-knob', COLOURS[view.me])
  pad.append(share)
  root.append(words, pad, button)
  ctx.input.pad(pad, { button })
  parts = { words, share }
  if (view.numbers) {
    timer = setInterval(() => {
      const ms = ctx.input.reply()
      if (ms !== null) words.textContent = `Answer in ${ms} ms`
    }, 500)
  }
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    drawn = null
  },
  update(view) {
    // The pad stays while the rounds change, so a thumb that's down keeps steering.
    if (drawn !== view.me) draw(view)
    drawn = view.me
    parts.words.textContent = view.step === 'ready' ? 'Get ready!' : 'Slide your thumb to paint'
  },
  // From note() in rules.mjs, a moment after it changed. null: there's none.
  note(numbers) {
    parts.share.textContent = numbers ? `${numbers[0]}% is yours` : ''
  },
  unmount() {
    clearInterval(timer)
  },
}
