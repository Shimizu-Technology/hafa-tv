// What you read on the screen: few things, large, and never over the lanes. Each sign is a small picture of its own that is painted
// again only when its words change; the graphics chip puts it in place, lets it jump and fade. So it's part of the picture, and of the video.
import { CanvasTexture, LinearFilter, Mesh, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, Vector4 } from './three.js'
import { clamp, smooth } from './mold.js'

const INK = '#25163a', CREAM = '#fff3d2', GOLD = '#ffc24b', AMBER = '#ff9a2e', TEAL = '#46d6c3', CORAL = '#ff7a5c', PLATE = 'rgba(37,22,58,.86)', DIM = '#5a4a72'
const FONT = '"Arial Rounded MT Bold", "SF Pro Rounded", ui-rounded, "Nunito", system-ui, sans-serif'
const PLACES = ['Market Pier', 'Mangrove Cut', 'Storm Wall', 'Lantern Tower'], STARTS = [0, 16000, 34000, 52000]
const count = value => Math.round(value).toLocaleString('en-US')
const spring = t => t <= 0 ? 0 : t >= 1 ? 1 : 1 - Math.exp(-6.5 * t) * Math.cos(9.5 * t) // Comes in a little too far and settles.

// Fat round letters with a dark edge, lit from above like everything else.
function letters(g, text, x, y, size, { align = 'left', top = '#fffaf0', low = '#ffd98c', edge = 0.20, most = 0 } = {}) {
  g.font = `900 ${size}px ${FONT}`; g.textAlign = align; g.textBaseline = 'alphabetic'; g.lineJoin = 'round'
  if (most) { const wide = g.measureText(text).width; if (wide > most) { size *= most / wide; g.font = `900 ${size}px ${FONT}` } }
  g.strokeStyle = INK; g.lineWidth = size * edge; g.strokeText(text, x, y + size * 0.05); g.strokeText(text, x, y)
  const fill = g.createLinearGradient(0, y - size * 0.74, 0, y); fill.addColorStop(0.25, top); fill.addColorStop(1, low)
  g.fillStyle = fill; g.fillText(text, x, y)
  return g.measureText(text).width
}
function plate(g, x, y, w, h, r = h / 2, fill = PLATE) { g.fillStyle = fill; g.beginPath(); g.roundRect(x, y, w, h, r); g.fill() }
function lamp(g, x, y, s, lit, tone = GOLD) { // Pip's lantern, as a sign. x is its middle, y its top, s its height.
  g.save(); g.translate(x, y); g.scale(s / 100, s / 100); g.lineJoin = 'round'; g.lineCap = 'round'
  if (lit) { const glow = g.createRadialGradient(0, 58, 8, 0, 58, 54); glow.addColorStop(0, tone); glow.addColorStop(1, 'rgba(255,170,60,0)'); g.globalAlpha = 0.55; g.fillStyle = glow; g.fillRect(-60, 0, 120, 116); g.globalAlpha = 1 }
  g.strokeStyle = INK; g.lineWidth = 15; g.beginPath(); g.arc(0, 15, 9, Math.PI, 0); g.stroke(); g.strokeStyle = lit ? CREAM : DIM; g.lineWidth = 6; g.beginPath(); g.arc(0, 15, 9, Math.PI, 0); g.stroke()
  g.fillStyle = INK; g.beginPath(); g.roundRect(-33, 16, 66, 80, 14); g.fill()
  g.fillStyle = lit ? CREAM : DIM; g.beginPath(); g.moveTo(-27, 33); g.quadraticCurveTo(0, 12, 27, 33); g.closePath(); g.fill(); g.beginPath(); g.roundRect(-25, 82, 50, 9, 4); g.fill()
  if (lit) { const fire = g.createLinearGradient(0, 38, 0, 80); fire.addColorStop(0, '#ffe59a'); fire.addColorStop(0.55, tone); fire.addColorStop(1, tone === TEAL ? '#1f9f96' : AMBER); g.fillStyle = fire } else g.fillStyle = '#3a2b52'
  g.beginPath(); g.roundRect(-22, 38, 44, 41, 6); g.fill()
  if (lit) { g.fillStyle = '#fffdf2'; g.beginPath(); g.moveTo(0, 46); g.bezierCurveTo(11, 58, 8, 74, 0, 74); g.bezierCurveTo(-8, 74, -11, 58, 0, 46); g.fill() }
  g.restore()
}
function star(g, x, y, r, full, tone = GOLD) {
  g.beginPath(); for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2 - Math.PI / 2, d = i % 2 ? r * 0.40 : r; g[i ? 'lineTo' : 'moveTo'](x + Math.cos(a) * d, y + Math.sin(a) * d) } g.closePath()
  g.lineJoin = 'round'; g.strokeStyle = INK; g.lineWidth = r * 0.42; g.stroke(); g.fillStyle = full ? tone : DIM; g.fill(); if (full) { g.strokeStyle = CREAM; g.lineWidth = r * 0.09; g.stroke() }
}
const METAL = [['#ffd2a0', '#c9703a', '#8a4424'], ['#ffffff', '#b9c4d6', '#76829c'], ['#fff3b8', '#ffbe3a', '#d98314']]
function medal(g, x, y, s, which, won) { // A coin with a star on a ribbon: bronze, silver, gold. Not won yet: only the place where it will hang. x is its middle, y its top, s its height.
  const r = s * 0.31, cy = y + s * 0.66, [light1, middle, low] = METAL[which]; g.save(); g.lineJoin = g.lineCap = 'round'
  if (!won) { g.globalAlpha = 0.85; g.setLineDash([s * 0.085, s * 0.085]); g.strokeStyle = '#8d78ae'; g.lineWidth = s * 0.032; g.beginPath(); g.arc(x, cy, r, 0, 7); g.stroke(); g.restore(); return }
  for (const k of [-1, 1]) { const band = () => { g.beginPath(); g.moveTo(x + k * s * 0.33, y + s * 0.04); g.lineTo(x + k * s * 0.13, y + s * 0.04); g.lineTo(x - k * s * 0.07, y + s * 0.42); g.lineTo(x + k * s * 0.12, y + s * 0.48); g.closePath() }; band(); g.strokeStyle = INK; g.lineWidth = s * 0.07; g.stroke(); g.fillStyle = k < 0 ? '#c8402f' : '#f2604a'; g.fill() }
  g.fillStyle = INK; g.beginPath(); g.arc(x, cy, r + s * 0.045, 0, 7); g.fill()
  const fill = g.createLinearGradient(x - r, cy - r, x + r, cy + r); fill.addColorStop(0, light1); fill.addColorStop(0.5, middle); fill.addColorStop(1, low); g.fillStyle = fill; g.beginPath(); g.arc(x, cy, r, 0, 7); g.fill()
  g.strokeStyle = low; g.lineWidth = s * 0.022; g.beginPath(); g.arc(x, cy, r * 0.80, 0, 7); g.stroke()
  const points = k => { g.beginPath(); for (let i = 0; i < 10; i++) { const a = i / 10 * Math.PI * 2 - Math.PI / 2, d = (i % 2 ? 0.27 : 0.60) * r; g[i ? 'lineTo' : 'moveTo'](x + Math.cos(a) * d, cy + k + Math.sin(a) * d) } g.closePath(); g.fill() }
  g.fillStyle = low; points(s * 0.018); g.fillStyle = light1; points(0); g.restore()
}
function flame(g, x, y, s) { g.beginPath(); g.moveTo(x, y - s); g.bezierCurveTo(x + s * 0.9, y - s * 0.15, x + s * 0.72, y + s * 0.72, x, y + s * 0.72); g.bezierCurveTo(x - s * 0.72, y + s * 0.72, x - s * 0.85, y, x - s * 0.30, y - s * 0.42); g.bezierCurveTo(x - s * 0.22, y - s * 0.12, x, y - s * 0.3, x, y - s); g.lineJoin = 'round'; g.strokeStyle = INK; g.lineWidth = s * 0.40; g.stroke(); g.fillStyle = AMBER; g.fill(); g.fillStyle = '#ffe08a'; g.beginPath(); g.ellipse(x, y + s * 0.34, s * 0.27, s * 0.34, 0, 0, 7); g.fill() }
function wave(g, x, y, s) { g.beginPath(); g.moveTo(x - s, y + s * 0.6); g.bezierCurveTo(x - s * 0.5, y + s * 0.5, x - s * 0.5, y - s * 0.8, x + s * 0.25, y - s * 0.8); g.bezierCurveTo(x + s * 0.95, y - s * 0.8, x + s * 0.95, y, x + s * 0.45, y); g.bezierCurveTo(x + s * 0.5, y - s * 0.3, x + s * 0.1, y - s * 0.35, x + s * 0.05, y); g.bezierCurveTo(x, y + s * 0.4, x + s * 0.5, y + s * 0.6, x + s, y + s * 0.6); g.closePath(); g.lineJoin = 'round'; g.strokeStyle = INK; g.lineWidth = s * 0.34; g.stroke(); g.fillStyle = TEAL; g.fill(); g.strokeStyle = CREAM; g.lineWidth = s * 0.10; g.stroke() }
function armsUp(g, x, y, s) { // Somebody with both hands up, holding a light.
  for (const [w, tone] of [[s * 0.38, INK], [s * 0.19, CREAM]]) { g.strokeStyle = tone; g.fillStyle = tone; g.lineWidth = w; g.lineCap = g.lineJoin = 'round'; g.beginPath(); g.moveTo(x - s * 0.5, y - s * 0.62); g.lineTo(x - s * 0.40, y); g.lineTo(x, y + s * 0.20); g.lineTo(x + s * 0.40, y); g.lineTo(x + s * 0.5, y - s * 0.62); g.moveTo(x, y + s * 0.2); g.lineTo(x, y + s * 0.8); g.stroke(); g.beginPath(); g.arc(x, y - s * 0.26, s * 0.13 + w / 2, 0, 7); g.fill() }
  for (const k of [-1, 1]) star(g, x + k * s * 0.56, y - s * 0.95, s * 0.20, true)
}

const GLSL = 'varying vec2 vUv; uniform vec4 uAt; uniform vec4 uLook; void main() { vUv = uv; vec2 p = position.xy * uAt.zw * uLook.x; float c = cos( uLook.y ), s = sin( uLook.y ); gl_Position = projectionMatrix * vec4( uAt.xy + mat2( c, s, -s, c ) * p, -1.0, 1.0 ); }'
class Sign {
  constructor(signs, w, h) {
    this.signs = signs; this.w = w; this.h = h; this.key = null
    const canvas = this.canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h; this.g = canvas.getContext('2d')
    this.texture = new CanvasTexture(canvas); this.texture.minFilter = this.texture.magFilter = LinearFilter; this.texture.generateMipmaps = false; this.texture.premultiplyAlpha = true
    this.material = new ShaderMaterial({ transparent: true, depthTest: false, depthWrite: false, premultipliedAlpha: true, uniforms: { uMap: { value: this.texture }, uAt: { value: new Vector4() }, uLook: { value: new Vector4(1, 0, 1, 0) } }, vertexShader: GLSL,
      fragmentShader: 'varying vec2 vUv; uniform sampler2D uMap; uniform vec4 uLook; void main() { vec4 c = texture2D( uMap, vUv ) * uLook.z; gl_FragColor = vec4( c.rgb * ( 1.0 + uLook.w ), c.a ); }' })
    this.mesh = new Mesh(signs.plane, this.material); this.mesh.frustumCulled = false; this.mesh.visible = false; this.mesh.renderOrder = signs.scene.children.length; signs.scene.add(this.mesh)
  }
  // Paints only when `key` is a new one. Says so, for the little jump.
  paint(key, job) { if (key === this.key) return false; this.key = key; this.g.clearRect(0, 0, this.w, this.h); job(this.g, this.w, this.h); this.texture.needsUpdate = true; return true }
  // x and y are where its middle stands on a picture of 1920 by 1080.
  put(x, y, { size = 1, alpha = 1, turn = 0, bright = 0 } = {}) { this.mesh.visible = alpha > 0.004; this.material.uniforms.uAt.value.set(x, 1080 - y, this.w, this.h); this.material.uniforms.uLook.value.set(size, turn, alpha, bright) }
  hide() { this.mesh.visible = false }
  close() { this.texture.dispose(); this.material.dispose() }
}

class Panel { // Everything one runner reads.
  constructor(signs) {
    const sign = (w, h) => new Sign(signs, w, h)
    this.edge = signs.edge()
    Object.assign(this, { lamps: sign(330, 120), sparks: sign(330, 110), score: sign(560, 140), streak: sign(330, 130), ring: signs.ring(), lesson: sign(1000, 120), word: sign(1180, 190), place: sign(760, 150), big: sign(700, 420), level: sign(1180, 260), arms: sign(900, 210), card: sign(760, 830), medals: [0, 1, 2].map(() => sign(190, 190)), points: sign(700, 190), again: sign(900, 130), turn: signs.ring() })
    this.again.mesh.renderOrder = 900; this.turn.mesh.renderOrder = 901 // In front of the line between two runners.
    this.all = [this.lamps, this.sparks, this.score, this.streak, this.lesson, this.word, this.place, this.big, this.level, this.arms, this.card, ...this.medals, this.points, this.again]
    this.reset()
  }
  reset() { Object.assign(this, { was: null, popped: {}, said: null, named: null }) }
  hide() { for (const one of [...this.all, this.edge, this.ring, this.turn]) one.hide() }
}

export class Signs {
  constructor({ steady = false } = {}) {
    this.steady = steady; this.scene = new Scene(); this.camera = new OrthographicCamera(0, 1920, 1080, 0, 0, 2); this.plane = new PlaneGeometry(1, 1)
    this.extra = []; this.panels = [new Panel(this), new Panel(this)]
    this.bar = this.flat('void main() { float x = abs( vUv.x - 0.5 ) * 2.0; gl_FragColor = vec4( mix( vec3( 1.0, 0.76, 0.32 ), vec3( 0.085, 0.045, 0.14 ), smoothstep( 0.16, 0.34, x ) ), 1.0 ); }')
    this.logo = new Sign(this, 1000, 560); this.spot = new Sign(this, 900, 150)
  }
  flat(fragment) {
    const material = new ShaderMaterial({ transparent: true, depthTest: false, depthWrite: false, premultipliedAlpha: true, uniforms: { uAt: { value: new Vector4() }, uLook: { value: new Vector4(1, 0, 1, 0) } }, vertexShader: GLSL, fragmentShader: 'varying vec2 vUv; uniform vec4 uLook;\n' + fragment }), mesh = new Mesh(this.plane, material)
    mesh.frustumCulled = false; mesh.visible = false; mesh.renderOrder = this.scene.children.length; this.scene.add(mesh)
    const one = { mesh, put(x, y, w, h, alpha = 1, more = 0) { mesh.visible = alpha > 0.004; material.uniforms.uAt.value.set(x, 1080 - y, w, h); material.uniforms.uLook.value.set(1, 0, alpha, more) }, hide() { mesh.visible = false }, close() { material.dispose() } }
    this.extra.push(one); return one
  }
  edge() { return this.flat('void main() { vec2 q = abs( vUv - 0.5 ) * 2.0; float a = smoothstep( 0.72, 1.35, length( q * q ) ) * uLook.z; gl_FragColor = vec4( vec3( 0.78, 0.10, 0.06 ) * a, a ); }') }
  ring() { return this.flat('void main() { vec2 q = ( vUv - 0.5 ) * 2.0; float d = length( q ), a = fract( atan( q.x, q.y ) / 6.28319 + 1.0 ), w = fwidth( d ); float band = smoothstep( 0.72 - w, 0.72 + w, d ) * smoothstep( 0.98 + w, 0.98 - w, d ), on = step( a, uLook.w ); vec3 c = mix( vec3( 0.145, 0.086, 0.227 ), vec3( 1.0, 0.76, 0.29 ), on ); gl_FragColor = vec4( c * band, band ) * uLook.z; }') }

  // How much something jumps, `since` seconds after it changed.
  jump(since, much = 0.28) { return this.steady || since > 0.5 ? 1 : 1 + much * Math.exp(-since * 11) * Math.cos(since * 16) }

  show({ frame, people, still, panel, runners, clock, finding, lostAt }) {
    const wide = 1920 / people
    if (people > 1) this.bar.put(960, 540, 10, 1080); else this.bar.hide()
    this.title(frame.title, finding, Math.max(people, frame.title ? panel.people ?? 1 : 1), clock)
    this.panels.forEach((one, seat) => { // Each keeps the colour and the memory of its seat, and stands where its runner is drawn.
      const i = frame.views.findIndex((view, index) => (view.seat ?? index) === seat)
      if (i < 0 || frame.title) { one.hide(); one.reset() } else this.panel(one, seat, frame.views[i], { frame, people, still, panel, clock, left: i * wide, wide, sad: lostAt(seat), runner: runners[seat], lead: i === 0 })
    })
  }

  title(on, finding, people, clock) {
    if (!on) { this.logo.hide(); this.spot.hide(); return }
    this.logo.paint('logo', g => {
      g.save(); g.translate(500, 0); g.rotate(-0.035)
      letters(g, 'Lantern', 0, 250, 232, { align: 'center', edge: 0.17, low: '#ffbf52', most: 900 }); letters(g, 'Run', -60, 455, 232, { align: 'center', edge: 0.17, low: '#ff9a3c' })
      lamp(g, 245, 262, 215, true, AMBER); g.restore()
      letters(g, 'Carry the light through the storm', 500, 532, 54, { align: 'center', low: '#fff3d2', edge: 0.24 })
    })
    const beat = this.steady ? 0 : Math.sin(clock * 1.6)
    if (people > 1) this.logo.put(500, 380, { size: 0.90, turn: beat * 0.006 }); else this.logo.put(540, 380, { size: 0.98, turn: beat * 0.006 })
    this.spot.paint(finding ? 'find' : 'ok', (g, w) => { const text = finding ? 'Step into your spot' : 'OK to play'; g.font = `900 68px ${FONT}`; const long = g.measureText(text).width + 120; plate(g, (w - long) / 2, 18, long, 112); letters(g, text, w / 2, 98, 68, { align: 'center', edge: 0.1 }) })
    this.spot.put(people > 1 ? 500 : 540, 800, { size: 1 + 0.018 * beat })
  }

  panel(one, index, view, { frame, people, still, panel, clock, left, wide, sad, runner, lead }) {
    const { hud, actor } = view, at = frame.at, time = frame.clock, mid = left + wide / 2, k = people > 1 ? 0.84 : 1, tone = index ? TEAL : GOLD, out = frame.ended || sad !== null, popped = one.popped
    const was = one.was ?? { pips: hud.pips, streak: hud.streak, charge: hud.charge, armed: hud.armed, score: hud.score }, mark = name => { popped[name] = clock }, since = name => clock - (popped[name] ?? -9)
    if (hud.score > was.score) mark('score'); if (hud.pips < was.pips) mark('pips'); if (hud.charge !== was.charge || hud.armed !== was.armed) mark('charge')
    if (hud.streak > was.streak) { mark('streak'); if (hud.streak === 3) one.said = ['Double points!', clock]; else if (hud.streak === 6) one.said = ['Triple points!', clock]; else if (hud.streak % 10 === 0) one.said = [`${hud.streak} in a row!`, clock] }
    one.was = { pips: hud.pips, streak: hud.streak, charge: hud.charge, armed: hud.armed, score: hud.score }

    const hurt = clamp(1 - (at - actor.verdictAt) / 520); if (hurt > 0 && !out && actor.effect === 2) one.edge.put(mid, 540, wide, 1080, hurt * 0.85); else one.edge.hide()
    const fade = out ? 1 - smooth(0, 0.35, sad ?? (at - frame.endAt) / 1000) : 1
    // Top left: the three lamps, and under them the sparks. Top right: the points, and under them the streak with the time it still has.
    one.lamps.paint(`${hud.pips}`, g => { for (let i = 0; i < 3; i++) lamp(g, 58 + i * 104, 8, 104, i < hud.pips, tone) })
    const shake = this.steady ? 0 : Math.sin(since('pips') * 46) * 11 * Math.exp(-since('pips') * 6)
    one.lamps.put(left + 46 * k + 165 * k + shake, 92 * k + 6, { size: k * this.jump(since('pips'), 0.2), alpha: fade })
    const has = hud.charge > 0 || hud.armed
    if (has) one.sparks.paint(hud.armed ? 'armed' : `${hud.charge}`, g => { if (hud.armed) { plate(g, 8, 14, 300, 82); star(g, 58, 55, 32, true); letters(g, 'Shield', 104, 76, 58, { edge: 0.10 }) } else for (let i = 0; i < 2; i++) star(g, 54 + i * 88, 56, 40, i < hud.charge) })
    if (has) one.sparks.put(left + 46 * k + 165 * k, 205 * k, { size: k * this.jump(since('charge')) * (hud.charge >= 2 && !this.steady ? 1 + 0.045 * Math.sin(clock * 9) : 1), alpha: fade }); else one.sparks.hide()
    one.score.paint(count(hud.score), (g, w) => letters(g, count(hud.score), w - 24, 112, 116, { align: 'right', edge: 0.17 }))
    one.score.put(left + wide - 40 * k - 280 * k, 86 * k + 8, { size: k * this.jump(since('score'), 0.10), alpha: fade })
    if (hud.streak > 1 && !out) {
      const times = hud.streak >= 6 ? 3 : hud.streak >= 3 ? 2 : 1, x = left + wide - 40 * k - 165 * k, y = 212 * k
      one.streak.paint(`${hud.streak}`, (g, w) => { letters(g, String(hud.streak), 188, 90, 76, { align: 'right', edge: 0.18 }); flame(g, 188 - g.measureText(String(hud.streak)).width - 44, 66, 34); if (times > 1) { g.fillStyle = times === 3 ? '#c2410c' : times === 2 ? '#7a3fa0' : INK; g.beginPath(); g.arc(w - 66, 65, 44, 0, 7); g.fill(); letters(g, `×${times}`, w - 67, 85, 56, { align: 'center', edge: 0.08 }) } })
      one.streak.put(times > 1 ? x : x + 118 * k, y, { size: k * this.jump(since('streak'), 0.16) }); if (times === 1) one.ring.hide(); else one.ring.put(x + 99 * k, y, 120 * k, 120 * k, 1, clamp((hud.streakRemainingMs ?? 0) / 3600))
    } else { one.streak.hide(); one.ring.hide() }

    // In the middle, over the far end of the road: one word at a time, the most urgent first.
    const arch = !out && !still && view.runnerData?.[9].some(row => row[7] && row[7] - time <= 1500 && row[7] - time > -240) && hud.charge >= 2 && !hud.armed
    const back = !out && still && frame.waitCount > 0 ? frame.waitCount : 0 // The camera has them again: three, two, one, and the run goes on.
    if (back !== one.back) { one.back = back; mark('back') }
    const counting = !out && (back || time < 420), hit = at - actor.verdictAt, brush = at - actor.brush, stage = frame.place
    let tip = !out && !still && !counting && !arch ? hud.lesson : ''
    let word = null, age = 0
    const near = view.runnerData?.[9].some(row => !row[8] && (row[2] || row[3] || row[4]) && row[1] - time > -120 && row[1] - time < 850)
    if (one.said && !one.said[2]) { if (!near || clock - one.said[1] > 1.5) one.said = [one.said[0], clock, true] } // Praise waits too, until the next thing is behind.
    if (out) word = null
    else if (still) word = back ? null : [frame.waitCount < 0 ? 'Step back in' : 'Hold your spot', 'plain']
    else if (arch || counting) word = null
    else if (hit < 700 && actor.effect === 4) { word = ['Shield!', 'gold']; age = hit / 1000 }
    else if (hit < 700 && actor.effect === 2) { word = ['Ouch!', 'coral']; age = hit / 1000 }
    else if (frame.waveWord && time >= 34000 && time < 35300) { word = ['Wave!', 'wave']; age = (time - 34000) / 1000 }
    else if (brush < 800) { word = ['Close!  +60', 'teal']; age = brush / 1000 }
    else if (one.said?.[2] && clock - one.said[1] < 1.0) { word = [one.said[0], 'gold']; age = clock - one.said[1] }
    if (word && word[1] !== 'plain') tip = null // One thing to read at a time.
    // The name of a place stands at the side, never over the way, and it waits until nothing else has to be read: no word, no lesson, nothing right before the runner.
    if (one.named?.stage !== stage) one.named = { stage, from: null }
    if (one.named.from === null && time > 420 && time - STARTS[stage] >= 0 && time - STARTS[stage] < 6000 && !out && !still && !word && !tip && !arch && !counting && !near) one.named.from = clock
    const known = one.named.from === null ? 99 : clock - one.named.from
    if (known < 2.0 && !out && !still) {
      one.place.paint(PLACES[stage], (g, w) => { const text = PLACES[stage]; letters(g, text, 18, 88, 78, { edge: 0.15, low: '#ffd98c', most: w - 40 }); g.fillStyle = index ? TEAL : GOLD; g.beginPath(); g.roundRect(20, 112, Math.min(w - 60, g.measureText(text).width), 9, 5); g.fill() })
      const inward = this.steady ? 0 : 60 * (1 - smooth(0, 0.28, known)); one.place.put(left + (46 + 380) * k - inward, 322 * k, { size: k, alpha: smooth(0, 0.16, known) * (1 - smooth(1.75, 2.0, known)) })
    } else one.place.hide()
    if (word) {
      const [text, kind] = word, long = { wave: 1.3, plain: 99, teal: 0.8, gold: kind === 'gold' && text === 'Shield!' ? 0.7 : 1.0, coral: 0.7 }[kind]
      one.word.paint(text + kind, (g, w) => {
        const look = { gold: { low: '#ffb02e' }, coral: { top: '#ffe2d4', low: CORAL }, teal: { top: '#f0fffa', low: TEAL }, wave: { top: '#f0fffa', low: '#7fe3d4' }, plain: {} }[kind]
        if (kind === 'plain') { g.font = `900 92px ${FONT}`; const wide2 = g.measureText(text).width + 130; plate(g, (w - wide2) / 2, 20, wide2, 150) }
        letters(g, text, w / 2 + (kind === 'wave' ? 70 : 0), 130, kind === 'wave' ? 132 : 108, { align: 'center', edge: 0.17, most: 1040, ...look })
        if (kind === 'wave') wave(g, w / 2 - 210, 92, 74)
      })
      const fit = Math.min(1, (wide - 60) / 1180 * (people > 1 ? 1.25 : 1)), go = kind === 'plain' ? 1 : smooth(0, 0.06, age) * (1 - smooth(long - 0.22, long, age))
      one.word.put(mid, tip ? (people > 1 ? 392 : 322) : people > 1 ? 318 : kind === 'plain' ? 300 : 204, { size: fit * (tip ? 0.8 : 1) * (this.steady || kind === 'plain' ? 1 : 0.72 + 0.28 * spring(age * 2.2)), alpha: go, turn: kind === 'teal' || kind === 'gold' ? -0.03 : 0 })
    } else one.word.hide()
    if (arch) { one.arms.paint('arms', (g, w) => { plate(g, 10, 12, w - 20, 186, 60); armsUp(g, 130, 122, 78); letters(g, 'Both hands up!', 250, 132, 78, { edge: 0.10, most: 600 }) }); one.arms.put(mid, people > 1 ? 330 : 250, { size: Math.min(1, (wide - 60) / 900) * (this.steady ? 1 : 1 + 0.03 * Math.sin(clock * 11)) }) } else one.arms.hide()
    if (counting) {
      const down = back || time < 0, text = down ? String(back || Math.ceil(-time / 1000)) : 'Go!', t = back ? Math.min(since('back'), 0.8) : time < 0 ? 1 - (-time / 1000 % 1 || 1) : time / 1000
      one.big.paint(text, (g, w) => letters(g, text, w / 2, 330, 330, { align: 'center', edge: 0.13, low: down ? '#ffc24b' : '#ff9a2e' }))
      one.big.put(mid, 330, { size: k * (this.steady ? 1 : 0.7 + 0.3 * spring(t * 2)), alpha: down ? 1 - smooth(0.82, 1, t) : 1 - smooth(0.25, 0.42, t) })
    } else one.big.hide()
    const level = counting && !back && time < 0 ? window.HafaLanternWorld.level(panel) : null // Before the first step there's nothing on the way yet to hide.
    if (level) {
      one.level.paint(level.name + level.news, (g, w) => {
        letters(g, level.name, w / 2, 118, 128, { align: 'center', edge: 0.16, low: index ? TEAL : GOLD })
        if (!level.news) return
        g.font = `900 62px ${FONT}`; const long = Math.min(w - 20, g.measureText(level.news).width + 110); plate(g, (w - long) / 2, 148, long, 98); letters(g, level.news, w / 2, 219, 62, { align: 'center', edge: 0.08, low: '#fff3d2', most: w - 120 })
      })
      one.level.put(mid, people > 1 ? 640 : 660, { size: Math.min(1, (wide - 40) / 1180) })
    } else one.level.hide()
    if (tip) { if (one.lesson.paint(tip, (g, w) => { g.font = `900 60px ${FONT}`; const long = Math.min(w - 10, g.measureText(tip).width + 100); plate(g, (w - long) / 2, 12, long, 96); letters(g, tip, w / 2, 82, 60, { align: 'center', edge: 0.08, low: '#fff3d2', most: w - 110 }) })) mark('tip'); one.lesson.put(mid, people > 1 ? 292 : 176, { size: Math.min(1, (wide - 40) / 1000) * this.jump(since('tip'), 0.1) }) } else { one.lesson.hide(); one.lesson.key = null }
    this.card(one, index, view, { frame, people, panel, clock, left, wide, sad, lead })

  }

  // What came of it: on a board beside Pip, with the medals that were earned hung up one by one (lanterns are lives, and only lives) and the points counting up.
  card(one, index, view, { frame, people, panel, clock, left, wide, sad, lead }) {
    const result = view.hud.result, all = [one.card, one.points, ...one.medals, one.again], hide = () => { for (const sign of all) sign.hide(); one.turn.hide() }
    if (!frame.ended || !result) return hide()
    const age = (frame.at - frame.endAt) / 1000, since = age - (result.delivered ? 2.2 : 1.9), t = Math.max(0, since)
    // Painting the whole card in one picture would hold that picture up. So its signs are painted one by one while nobody sees them yet.
    hide(); const due = turn => since > -0.9 + turn * 0.12 + index * 0.06, unseen = 0.005
    if (!due(0)) return
    const words = window.HafaLanternWorld.card(panel, result, Math.max(...frame.views.map(one => one.hud.result?.score ?? 0))), k = people > 1 ? 0.60 : 1 // With two, the card keeps to the left of its half: the tower and the runner have the right.
    const why = window.HafaLanternWorld.whyNot(result)
    one.card.paint(JSON.stringify([result, words, people]), (g, w) => {
      plate(g, 8, 8, w - 16, 800, 54, 'rgba(37,22,58,.90)'); g.strokeStyle = index ? TEAL : GOLD; g.lineWidth = 7; g.beginPath(); g.roundRect(20, 20, w - 40, 776, 44); g.stroke()
      letters(g, result.delivered ? words.title : result.left ? 'Run ended' : why ? 'So close!' : result.endedAt < STARTS[1] ? 'So close! Once more?' : 'What a run!', w / 2, 116, 78, { align: 'center', edge: 0.08, low: '#ffc24b', most: w - 110 })
      letters(g, 'points', w / 2, 508, 50, { align: 'center', edge: 0.06, low: '#ffe7b8' })
      flame(g, 104, 590, 34); letters(g, `${result.streak} in a row`, 152, 610, 54, { edge: 0.06, low: '#fff3d2', most: 262 }); star(g, 478, 592, 34, true); letters(g, `${result.sparks || 0} ${result.sparks === 1 ? 'spark' : 'sparks'}`, 526, 610, 54, { edge: 0.06, low: '#fff3d2', most: 180 })
      const up = why ? 20 : 0, size = up ? 46 : 52 // Three lines instead of two.
      g.fillStyle = 'rgba(255,243,210,.22)'; g.fillRect(90, 650 - up, w - 180, 4)
      letters(g, words.best, w / 2, 712 - up * 1.35, size, { align: 'center', edge: 0.06, low: words.isBest ? GOLD : '#fff3d2', most: w - 120 }); (why ?? [words.line]).forEach((words, i, all) => letters(g, words, w / 2, 772 + (i - all.length + 1) * 46 + up * 0.2, size, { align: 'center', edge: 0.06, low: '#ffd98c', most: w - 120 }))
    })
    const come = this.steady ? smooth(0, 0.3, t) : spring(t * 1.7), x = left + (people > 1 ? 12 + 380 * k : 84 + 380), y = (people > 1 ? 590 : 478) + 46 * (1 - come), alpha = Math.max(unseen, smooth(0, 0.18, t))
    one.card.put(x, y, { size: k, alpha })
    one.medals.forEach((sign, i) => { if (!due(1 + i)) return; const on = i < result.medal, late = t - 0.55 - i * 0.32, lit = on && late > 0; sign.paint(lit ? 'lit' : 'out', g => medal(g, 95, 14, 164, i, lit)); sign.put(x + (i - 1) * 178 * k, y - 190 * k - (i === 1 ? 5 : 0) * k, { size: k * (lit ? this.jump(late, 0.5) : 0.94), alpha, bright: lit && !this.steady ? 0.7 * Math.exp(-late * 7) : 0 }) })
    const shown = Math.round(result.score * smooth(0.25, 1.35, t) / 10) * 10, now = t > 1.35 ? result.score : Math.min(shown, result.score)
    if (due(4)) { one.points.paint(count(now), (g, w) => letters(g, count(now), w / 2, 152, 168, { align: 'center', edge: 0.10, low: '#ffb83c' })); one.points.put(x, y - 24 * k, { size: k * this.jump(t - 1.35 > 0 ? t - 1.35 : 9, 0.14), alpha }) }
    if (lead && due(5)) { one.again.paint(words.again + people, (g, w) => { plate(g, 8, 10, w - 16, 110, 55, people > 1 ? '#25163a' : PLATE); armsUp(g, 72, 70, 30); letters(g, words.again, 138, 84, 54, { edge: 0.06, low: '#fff3d2', most: w - 180 }) }); const a = Math.max(unseen, smooth(1.6, 1.9, t)), ax = people > 1 ? 960 : x, size = people > 1 ? 0.88 : 0.9; const ay = people > 1 ? 74 : 980; one.again.put(ax, ay, { size, alpha: a }); if (t > 1.6) one.turn.put(ax - 378 * size, ay, 84 * size, 84 * size, a, clamp(frame.retryProgress || 0)) }
  }

  warm(gl) { const all = this.scene.children, was = all.map(one => one.visible); for (const one of all) one.visible = true; this.draw(gl); all.forEach((one, i) => { one.visible = was[i] }) } // Every kind of sign once, before the run.
  draw(gl) { gl.setRenderTarget(null); gl.render(this.scene, this.camera) }
  close() { for (const one of this.panels) for (const sign of one.all) sign.close(); this.logo.close(); this.spot.close(); for (const one of this.extra) one.close(); this.plane.dispose() }
}
