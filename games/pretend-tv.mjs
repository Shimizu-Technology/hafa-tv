// A small pretend page for tests of a game's screen.js or phone.js without a browser: what it says, what it draws,
// and pictures that arrive when the test says so.

import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

export function pretendPage() {
  const page = { now: 0, texts: [], draws: 0, pictures: [], canvases: [] }
  class Element {
    constructor(tag, className = '', text = '') {
      Object.assign(this, { tag, className, own: text, children: [], attributes: {}, offsetWidth: 0, scrollWidth: 0, clientWidth: 0 })
      this.style = { setProperty() {} }
      this.marks = new Set() // What can be seen on a canvas: every word on it, and the marks of every picture painted on it.
      if (tag === 'canvas') page.canvases.push(this)
      const names = () => this.className.split(' ').filter(Boolean)
      this.classList = {
        contains: name => names().includes(name),
        add: (...more) => { this.className = [...new Set([...names(), ...more])].join(' ') },
        remove: (...gone) => { this.className = names().filter(name => !gone.includes(name)).join(' ') },
        toggle: (name, on = !names().includes(name)) => this.classList[on ? 'add' : 'remove'](name),
      }
    }
    get textContent() { return [this.own, ...this.children.map(child => child.textContent)].join(' ').replace(/ +/g, ' ').trim() }
    set textContent(text) { this.children = []; this.own = String(text) }
    // As on a real page, a canvas that gets a size is empty.
    get width() { return this.wide }
    set width(wide) { this.wide = wide; this.marks.clear() }
    get firstChild() { return this.children[0] ?? null }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child }
    append(...all) { all.forEach(child => this.appendChild(child)) }
    removeChild(child) { this.children = this.children.filter(other => other !== child) }
    replaceChildren(...all) { this.children = []; this.append(...all) }
    setAttribute(name, value) { this.attributes[name] = String(value) }
    removeAttribute(name) {
      delete this.attributes[name]
      if (name === 'src') this.src = ''
    }
    getAttribute(name) { return this.attributes[name] ?? null }
    addEventListener() {}
    removeEventListener() {}
    getBoundingClientRect() { return { left: 0, top: 0, width: 300, height: 300 } }
    querySelectorAll(selector) { return this.children.flatMap(child => [...(child.classList.contains(selector.slice(1)) ? [child] : []), ...child.querySelectorAll(selector)]) }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
    animate() { return { cancel() {} } }
    getContext() {
      return this.context ??= new Proxy({ canvas: this }, {
        get: (own, name) => own[name] ?? ((...args) => {
          page.draws += 1
          if (name === 'fillText') { page.texts.push(args[0]); this.marks.add(String(args[0])) }
          if (name === 'drawImage') args[0].marks?.forEach(mark => this.marks.add(mark))
          if (name === 'clearRect') this.marks.clear()
          return name === 'measureText' ? { width: 10 } : name.startsWith('create') ? { addColorStop() {} } : undefined
        }),
      })
    }
  }
  page.window = {
    document: { createElement: tag => new Element(tag), addEventListener() {}, removeEventListener() {} },
    performance: { now: () => page.now },
    requestAnimationFrame: () => 1, cancelAnimationFrame() {}, setTimeout: () => 1, clearTimeout() {},
    devicePixelRatio: 1, addEventListener() {}, removeEventListener() {},
  }
  page.window.window = page.window
  page.root = new Element('div')
  page.says = text => page.root.textContent.includes(text)
  page.ctx = {
    el: (tag, className, text) => new Element(tag, className, text),
    art() { const picture = { complete: false, naturalWidth: 0 }; page.pictures.push(picture); return picture },
    canvas: parent => parent.appendChild(new Element('canvas')).getContext(),
    name: player => player.name, reducedMotion: false, sound() {}, buzz() {},
    input: new Proxy({}, { get: () => () => () => {} }),
  }
  return page
}

export function pretendTv(id, folder) {
  const page = pretendPage()
  page.window.HafaGames = { add(name, panel) { if (name === id) page.panel = panel } }
  runInNewContext(readFileSync(new URL('screen.js', folder), 'utf8'), page.window)
  page.panel.mount(page.root, page.ctx)
  page.show = table => {
    const { panel, players, stageNumber } = table.view()
    page.panel.update({ ...panel, players: players.map((player, i) => ({ ...player, name: `Name ${i + 1}` })), stageNumber })
  }
  return page
}
