// What can be read in a painted picture: fat letters, plates, small signs, and a place on the screen for each. A sign is a small picture of its own
// that is painted again only when its words change; the graphics chip puts it in place, lets it jump and fade. So it's part of the video too.
import { CanvasTexture, LinearFilter, Mesh, ShaderMaterial, Vector4 } from './three.js'

export const INK = '#25163a', CREAM = '#fff3d2', GOLD = '#ffc24b', AMBER = '#ff9a2e', TEAL = '#46d6c3', CORAL = '#ff7a5c', PLATE = 'rgba(37,22,58,.86)', DIM = '#5a4a72'
export const FONT = '"Arial Rounded MT Bold", "SF Pro Rounded", ui-rounded, "Nunito", system-ui, sans-serif'
export const spring = t => t <= 0 ? 0 : t >= 1 ? 1 : 1 - Math.exp(-6.5 * t) * Math.cos(9.5 * t) // Comes in a little too far and settles.

// Fat round letters with a dark edge, lit from above like everything else.
export function letters(g, text, x, y, size, { align = 'left', top = '#fffaf0', low = '#ffd98c', edge = 0.20, most = 0 } = {}) {
  g.font = `900 ${size}px ${FONT}`; g.textAlign = align; g.textBaseline = 'alphabetic'; g.lineJoin = 'round'
  if (most) { const wide = g.measureText(text).width; if (wide > most) { size *= most / wide; g.font = `900 ${size}px ${FONT}` } }
  g.strokeStyle = INK; g.lineWidth = size * edge; g.strokeText(text, x, y + size * 0.05); g.strokeText(text, x, y)
  const fill = g.createLinearGradient(0, y - size * 0.74, 0, y); fill.addColorStop(0.25, top); fill.addColorStop(1, low)
  g.fillStyle = fill; g.fillText(text, x, y)
  return g.measureText(text).width
}
export function plate(g, x, y, w, h, r = h / 2, fill = PLATE) { g.fillStyle = fill; g.beginPath(); g.roundRect(x, y, w, h, r); g.fill() }
export function lamp(g, x, y, s, lit, tone = GOLD) { // Pip's lantern, as a sign. x is its middle, y its top, s its height.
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
export function star(g, x, y, r, full, tone = GOLD) {
  g.beginPath(); for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2 - Math.PI / 2, d = i % 2 ? r * 0.40 : r; g[i ? 'lineTo' : 'moveTo'](x + Math.cos(a) * d, y + Math.sin(a) * d) } g.closePath()
  g.lineJoin = 'round'; g.strokeStyle = INK; g.lineWidth = r * 0.42; g.stroke(); g.fillStyle = full ? tone : DIM; g.fill(); if (full) { g.strokeStyle = CREAM; g.lineWidth = r * 0.09; g.stroke() }
}
export const METAL = [['#ffd2a0', '#c9703a', '#8a4424'], ['#ffffff', '#b9c4d6', '#76829c'], ['#fff3b8', '#ffbe3a', '#d98314']]
export function medal(g, x, y, s, which, won) { // A coin with a star on a ribbon: bronze, silver, gold. Not won yet: only the place where it will hang. x is its middle, y its top, s its height.
  const r = s * 0.31, cy = y + s * 0.66, [light1, middle, low] = METAL[which]; g.save(); g.lineJoin = g.lineCap = 'round'
  if (!won) { g.globalAlpha = 0.85; g.setLineDash([s * 0.085, s * 0.085]); g.strokeStyle = '#8d78ae'; g.lineWidth = s * 0.032; g.beginPath(); g.arc(x, cy, r, 0, 7); g.stroke(); g.restore(); return }
  for (const k of [-1, 1]) { const band = () => { g.beginPath(); g.moveTo(x + k * s * 0.33, y + s * 0.04); g.lineTo(x + k * s * 0.13, y + s * 0.04); g.lineTo(x - k * s * 0.07, y + s * 0.42); g.lineTo(x + k * s * 0.12, y + s * 0.48); g.closePath() }; band(); g.strokeStyle = INK; g.lineWidth = s * 0.07; g.stroke(); g.fillStyle = k < 0 ? '#c8402f' : '#f2604a'; g.fill() }
  g.fillStyle = INK; g.beginPath(); g.arc(x, cy, r + s * 0.045, 0, 7); g.fill()
  const fill = g.createLinearGradient(x - r, cy - r, x + r, cy + r); fill.addColorStop(0, light1); fill.addColorStop(0.5, middle); fill.addColorStop(1, low); g.fillStyle = fill; g.beginPath(); g.arc(x, cy, r, 0, 7); g.fill()
  g.strokeStyle = low; g.lineWidth = s * 0.022; g.beginPath(); g.arc(x, cy, r * 0.80, 0, 7); g.stroke()
  const points = k => { g.beginPath(); for (let i = 0; i < 10; i++) { const a = i / 10 * Math.PI * 2 - Math.PI / 2, d = (i % 2 ? 0.27 : 0.60) * r; g[i ? 'lineTo' : 'moveTo'](x + Math.cos(a) * d, cy + k + Math.sin(a) * d) } g.closePath(); g.fill() }
  g.fillStyle = low; points(s * 0.018); g.fillStyle = light1; points(0); g.restore()
}
export function flame(g, x, y, s) { g.beginPath(); g.moveTo(x, y - s); g.bezierCurveTo(x + s * 0.9, y - s * 0.15, x + s * 0.72, y + s * 0.72, x, y + s * 0.72); g.bezierCurveTo(x - s * 0.72, y + s * 0.72, x - s * 0.85, y, x - s * 0.30, y - s * 0.42); g.bezierCurveTo(x - s * 0.22, y - s * 0.12, x, y - s * 0.3, x, y - s); g.lineJoin = 'round'; g.strokeStyle = INK; g.lineWidth = s * 0.40; g.stroke(); g.fillStyle = AMBER; g.fill(); g.fillStyle = '#ffe08a'; g.beginPath(); g.ellipse(x, y + s * 0.34, s * 0.27, s * 0.34, 0, 0, 7); g.fill() }
export function wave(g, x, y, s) { g.beginPath(); g.moveTo(x - s, y + s * 0.6); g.bezierCurveTo(x - s * 0.5, y + s * 0.5, x - s * 0.5, y - s * 0.8, x + s * 0.25, y - s * 0.8); g.bezierCurveTo(x + s * 0.95, y - s * 0.8, x + s * 0.95, y, x + s * 0.45, y); g.bezierCurveTo(x + s * 0.5, y - s * 0.3, x + s * 0.1, y - s * 0.35, x + s * 0.05, y); g.bezierCurveTo(x, y + s * 0.4, x + s * 0.5, y + s * 0.6, x + s, y + s * 0.6); g.closePath(); g.lineJoin = 'round'; g.strokeStyle = INK; g.lineWidth = s * 0.34; g.stroke(); g.fillStyle = TEAL; g.fill(); g.strokeStyle = CREAM; g.lineWidth = s * 0.10; g.stroke() }
export function armsUp(g, x, y, s) { // Somebody with both hands up, holding a light.
  for (const [w, tone] of [[s * 0.38, INK], [s * 0.19, CREAM]]) { g.strokeStyle = tone; g.fillStyle = tone; g.lineWidth = w; g.lineCap = g.lineJoin = 'round'; g.beginPath(); g.moveTo(x - s * 0.5, y - s * 0.62); g.lineTo(x - s * 0.40, y); g.lineTo(x, y + s * 0.20); g.lineTo(x + s * 0.40, y); g.lineTo(x + s * 0.5, y - s * 0.62); g.moveTo(x, y + s * 0.2); g.lineTo(x, y + s * 0.8); g.stroke(); g.beginPath(); g.arc(x, y - s * 0.26, s * 0.13 + w / 2, 0, 7); g.fill() }
  for (const k of [-1, 1]) star(g, x + k * s * 0.56, y - s * 0.95, s * 0.20, true)
}

export const GLSL = 'varying vec2 vUv; uniform vec4 uAt; uniform vec4 uLook; void main() { vUv = uv; vec2 p = position.xy * uAt.zw * uLook.x; float c = cos( uLook.y ), s = sin( uLook.y ); gl_Position = projectionMatrix * vec4( uAt.xy + mat2( c, s, -s, c ) * p, -1.0, 1.0 ); }'
export class Sign {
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
