// What you read: who has how many, which wall it is, one word when a wall has gone, and at the end who won, with a kind word and a number for
// the other. Large, and never over a face. It knows no names: everybody stands right there.
import { Mesh, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, Vector4 } from '../../../painting/three.js'
import { FONT, GLSL, Sign, armsUp, letters, plate, spring, star } from '../../../painting/letters.js'
import { clamp, smooth } from '../../../painting/mold.js'

const TONES = ['#ffc24b', '#46d6c3'], WORDS = [null, null, ['Bonk!', '#fff0e2', '#ff7a5c'], ['Through!', '#fffaf0', '#9be8c8'], ['Perfect!', '#fffdf2', '#ffc24b']]

export class Board {
  constructor() {
    this.scene = new Scene(); this.camera = new OrthographicCamera(0, 1920, 1080, 0, 0, 2); this.plane = new PlaneGeometry(1, 1)
    this.sides = [0, 1].map(() => ({ score: new Sign(this, 330, 230), word: new Sign(this, 900, 260), says: new Sign(this, 620, 130), how: new Sign(this, 900, 300), total: new Sign(this, 520, 330), was: null, at: -9 }))
    this.wall = new Sign(this, 300, 110); this.big = new Sign(this, 600, 420); this.logo = new Sign(this, 1000, 620); this.spot = new Sign(this, 900, 150); this.best = new Sign(this, 620, 330); this.again = new Sign(this, 1000, 190); this.stop = new Sign(this, 1100, 170); this.level = new Sign(this, 900, 330); this.next = new Sign(this, 900, 170)
    const ring = this.ring = new Mesh(this.plane, new ShaderMaterial({ transparent: true, depthTest: false, depthWrite: false, premultipliedAlpha: true, uniforms: { uAt: { value: new Vector4() }, uLook: { value: new Vector4(1, 0, 1, 0) } }, vertexShader: GLSL,
      fragmentShader: 'varying vec2 vUv; uniform vec4 uLook; void main() { vec2 q = ( vUv - 0.5 ) * 2.0; float d = length( q ), a = fract( atan( q.x, q.y ) / 6.28319 + 1.0 ), w = fwidth( d ), band = smoothstep( 0.76 - w, 0.76 + w, d ) * smoothstep( 0.98 + w, 0.98 - w, d ); gl_FragColor = vec4( mix( vec3( 0.145, 0.086, 0.227 ), vec3( 0.27, 0.84, 0.76 ), step( a, uLook.w ) ) * band, band ); }' }))
    ring.frustumCulled = false; ring.visible = false; ring.renderOrder = 99; this.scene.add(ring)
  }
  plate(sign, key, text, size, low) { sign.paint(key, (g, w, h) => { g.font = `900 ${size}px ${FONT}`; const long = Math.min(w - 16, g.measureText(text).width + size * 1.5); plate(g, (w - long) / 2, 14, long, h - 30); letters(g, text, w / 2, h / 2 + size * 0.34, size, { align: 'center', edge: 0.10, low, most: w - size * 1.2 }) }) }

  // Before anybody plays. The TV writes its own line over the lower sign while it looks for them (HELLO in games/body/screen.js).
  title(text, clock, people, still) {
    if (!text) { this.logo.hide(); this.spot.hide(); return }
    const beat = still ? 0 : Math.sin(clock * 1.6), x = people > 1 ? 480 : 530
    this.logo.paint('logo', g => {
      g.save(); g.translate(500, 0); g.rotate(-0.045)
      letters(g, 'Shape', -40, 235, 250, { align: 'center', edge: 0.17, low: '#ffbf52' }); letters(g, 'Up!', 20, 455, 250, { align: 'center', edge: 0.17, low: '#46d6c3' }); star(g, 300, 375, 74, true); g.restore()
      letters(g, 'Make the shape, fit the wall', 500, 575, 58, { align: 'center', low: '#fff3d2', edge: 0.24, most: 940 })
    })
    this.logo.put(x, 372, { size: 0.92, turn: beat * 0.006 })
    this.plate(this.spot, text, text, 68, '#ffd98c'); this.spot.put(x, 800, { size: 1 + 0.018 * beat })
  }

  // How it went. One: how many of ten, and their own best. Two: how many each has, and who won.
  end(end, clock, people, still) {
    const hide = list => { for (const one of list) one.hide() }
    if (!end?.result?.level) this.next.hide(); else { // What comes now: the next level, or how far away it is.
      const { level, isDone, each } = end.result, far = end.enough - Math.max(...each), text = isDone ? `Level ${level + 1} is open!` : `${far} more for level ${level + 1}`
      this.plate(this.next, text, text, 84, isDone ? '#ffc24b' : '#ffd98c'); this.next.put(960, people > 1 ? 165 : 815, { size: (people > 1 ? 1 : 0.9) * (still ? 1 : Math.max(0.02, spring((end.since - 1.1) * 1.9))) })
    }
    if (!end?.result) hide([this.best, ...this.sides.flatMap(side => [side.how, side.total])])
    if (!end?.again) { this.again.hide(); this.ring.visible = false } else {
      const { level, isDone } = end.result ?? {}, next = end.next ?? level + Number(isDone) // Somebody else may be next, on a level of their own.
      const go = level && next !== level ? `Both arms up: level ${next}!` : 'Both arms up: again!'
      this.again.paint(go, (g, w, h) => { plate(g, 10, 12, w - 20, h - 28); armsUp(g, 130, h / 2 + 12, 62); letters(g, go, 235, h / 2 + 24, 76, { edge: 0.10, most: w - 290 }) })
      this.again.put(960, 978, { size: still ? 0.9 : 0.9 + 0.014 * Math.sin(clock * 4) })
      this.ring.visible = end.hold > 0; this.ring.material.uniforms.uAt.value.set(960 - 370 * 0.9, 1080 - 978, 190, 190); this.ring.material.uniforms.uLook.value.w = clamp(end.hold)
    }
    if (!end?.result) return
    const { result, since, best, isBest, won, middle } = end, shapes = n => `${n} ${n === 1 ? 'shape' : 'shapes'}`, jump = (from, big = 1) => (still ? big : big * Math.max(0.02, spring((since - from) * 1.7)))
    const lead = people > 1 ? Math.abs(result.each[0] - result.each[1]) : 0
    this.sides.forEach((side, i) => {
      if (i >= people) return hide([side.how, side.total])
      const n = people > 1 ? result.each[i] : result.score, mine = won(i)
      const [head, low] = people === 1 ? [isBest && best !== null ? 'Your best yet!' : n >= 9 ? 'Amazing!' : n >= 6 ? 'Great shapes!' : n >= 1 ? 'Nice shapes!' : 'One more go?', '#ffc24b']
        : lead === 0 && n > 0 ? ['You both win!', TONES[i]] : mine ? ['Winner!', '#ffc24b'] : n === 0 ? ['Good try!', '#fff3d2'] : lead <= 2 ? ['So close!', '#fff3d2'] : ['Well done!', '#fff3d2']
      const more = people === 1 ? null : lead === 0 && n > 0 ? `${shapes(n)} each` : mine ? `${shapes(n)}, ${lead} more` : n > 0 ? (lead <= 2 ? `${shapes(n)}, just ${lead} behind` : `${shapes(n)} made`) : 'Next wall is yours'
      side.how.paint(`${head}/${more}`, (g, w) => { letters(g, head, w / 2, 130, mine || people === 1 ? 138 : 112, { align: 'center', low, edge: 0.18, most: w - 40 }); if (more) { g.font = `900 54px ${FONT}`; const long = Math.min(w - 40, g.measureText(more).width + 90); plate(g, (w - long) / 2, 182, long, 88); letters(g, more, w / 2, 245, 54, { align: 'center', edge: 0.08, low: '#fff3d2', most: w - 120 }) } })
      side.how.put(people > 1 ? middle(i) : 960, people > 1 ? 800 : 170, { size: jump(mine ? 0.5 : 0.9, people > 1 ? 0.84 : 1), turn: mine && !still ? 0.018 * Math.sin(clock * 3) : 0 })
      side.total.paint(`${n}/${people}`, (g, w, h) => {
        plate(g, 14, 20, w - 28, h - 44, 70); g.strokeStyle = TONES[i]; g.lineWidth = 9; g.beginPath(); g.roundRect(20, 26, w - 40, h - 56, 64); g.stroke()
        if (people > 1) { star(g, 140, h / 2, 78, true, TONES[i]); letters(g, String(n), 340, h / 2 + 88, 240, { align: 'center', low: TONES[i], edge: 0.14 }) } else { letters(g, String(n), 165, h / 2 + 78, 210, { align: 'center', low: TONES[i], edge: 0.14, most: 220 }); letters(g, 'of 10', 370, h / 2 + 60, 84, { align: 'center', edge: 0.14, most: 210 }) }
      })
      side.total.put(people > 1 ? (i ? 1920 - 225 : 225) : 310, people > 1 ? 165 : 470, { size: jump(0.1, people > 1 ? 0.78 : 1) })
    })
    if (people === 1 && best !== null) { this.best.paint(`${best}/${isBest}`, (g, w, h) => { plate(g, 14, 20, w - 28, h - 44, 70); letters(g, isBest ? 'New best' : 'Your best', w / 2, 125, 78, { align: 'center', edge: 0.12, low: '#fff3d2' }); star(g, w / 2 - 80, 215, 50, true); letters(g, String(best), w / 2 + 50, 258, 128, { align: 'center', edge: 0.14, low: '#ffc24b' }) }); this.best.put(1920 - 330, 470, { size: jump(0.5, 0.92) }) } else this.best.hide()
  }
  // Which level it is, while it counts down and a moment after that.
  begins(level, people, still) {
    if (!level?.level) return this.level.hide()
    this.level.paint(`${level.level}`, (g, w) => { letters(g, `Level ${level.level}`, w / 2, 160, 170, { align: 'center', low: '#ffc24b', edge: 0.17, most: w - 40 }); g.font = `900 52px ${FONT}`; const text = `${level.enough} walls open the next`, long = Math.min(w - 16, g.measureText(text).width + 90); plate(g, (w - long) / 2, 208, long, 92); letters(g, text, w / 2, 272, 52, { align: 'center', edge: 0.10, low: '#fff3d2', most: w - 90 }) })
    const size = people > 1 ? 1 : 0.70 // Over the head of whoever stands in the middle.
    this.level.put(960, people > 1 ? 190 : 118, { size: size * (still ? 1 : Math.max(0.02, spring(level.since * 1.9))) })
  }
  show({ lanes, walls, level, clock, count, title, end, people, still, stop }) {
    if (stop) { this.plate(this.stop, stop, stop, 84, '#ffd98c'); this.stop.put(960, 250, { size: still ? 1 : 1 + 0.015 * Math.sin(clock * 3) }) } else this.stop.hide()
    this.begins(level, people, still); this.title(title, clock, people, still); this.end(end, clock, people, still)
    this.sides.forEach((side, i) => {
      const lane = lanes[i]
      if (!lane) { side.score.hide(); side.word.hide(); side.says.hide(); side.was = null; return }
      const { score, outcome, since, middle, missed, isLoud } = lane, says = missed && since < 2.2 ? missed : lane.says, two = people > 1
      if (side.was !== null && score > side.was) side.at = clock
      side.was = score
      side.score.paint(`${score}/${i}/${two}`, (g, w, h) => {
        plate(g, 14, 26, w - 28, h - 48, 58)
        g.strokeStyle = TONES[i]; g.lineWidth = 7; g.beginPath(); g.roundRect(18, 30, w - 36, h - 56, 54); g.stroke()
        star(g, 92, h / 2 + 2, 52, true, TONES[i]); letters(g, String(score), 226, h / 2 + 58, 156, { align: 'center', low: TONES[i], edge: 0.15 })
      })
      const hop = clock - side.at, jump = hop < 0.6 ? 1 + 0.34 * Math.exp(-hop * 8) * Math.cos(hop * 15) : 1
      side.score.put(two ? (i ? 1920 - 190 : 190) : 190, 140, { size: jump, bright: 0.5 * Math.exp(-hop * 5) })
      // In Pip's hole the shapes look more alike, so their names are there too.
      if (says) { if (side.said !== says) { side.said = says; side.saidAt = clock }
        const jump = isLoud && !still ? 0.30 * Math.exp(-(clock - side.saidAt) * 7) * Math.cos((clock - side.saidAt) * 15) : 0
        this.plate(side.says, says, says, isLoud ? 92 : 66, isLoud ? '#ffc24b' : '#fff3d2'); side.says.put(middle, isLoud ? 985 : 1000, { size: (two ? 0.84 : 0.95) * (1 + jump) }) } else { side.said = null; side.says.hide() }
      const word = WORDS[outcome]
      if (!word || since < 0 || since > (missed ? 1.9 : 1.25)) side.word.hide()
      else {
        side.word.paint(word[0], (g, w, h) => letters(g, word[0], w / 2, h * 0.72, 190, { align: 'center', top: word[1], low: word[2], edge: 0.22, most: 820 }))
        const pop = 1 - Math.exp(-9 * since) * Math.cos(13 * since)
        side.word.put(middle, missed ? 850 : 935, { size: (two ? 0.80 : 1) * Math.max(0.05, pop), turn: 0.05 * (i ? -1 : 1), alpha: 1 - smooth(missed ? 1.65 : 1.0, missed ? 1.9 : 1.25, since) })
      }
    })
    if (walls && !count) { this.wall.paint(walls.join('/'), (g, w, h) => { plate(g, 8, 8, w - 16, h - 16); letters(g, `${walls[0]} of ${walls[1]}`, w / 2, 75, 58, { align: 'center', edge: 0.16 }) }); this.wall.put(lanes[1] ? 960 : 1920 - 180, lanes[1] ? 62 : 86) } else this.wall.hide()
    if (count) {
      this.big.paint(count[0], (g, w, h) => letters(g, count[0], w / 2, h * 0.78, count[0].length > 1 ? 220 : 330, { align: 'center', edge: 0.16 }))
      const t = count[1]; this.big.put(960, 850, { size: 0.55 + 0.45 * (1 - Math.exp(-9 * t) * Math.cos(12 * t)), alpha: clamp((1 - t) * 5) })
    } else this.big.hide()
  }
  draw(gl) { gl.setRenderTarget(null); gl.render(this.scene, this.camera) }
  close() { for (const one of [...this.sides.flatMap(side => [side.score, side.word, side.says, side.how, side.total]), this.wall, this.big, this.logo, this.spot, this.best, this.again, this.stop, this.level, this.next]) one.close(); this.ring.material.dispose(); this.plane.dispose() }
}
