// What you read: who has how many, which wall it is, and one word when a wall has gone. Large, and never over a face.
import { OrthographicCamera, PlaneGeometry, Scene } from '../../../painting/three.js'
import { Sign, letters, plate, star } from '../../../painting/letters.js'
import { clamp, smooth } from '../../../painting/mold.js'

const TONES = ['#ffc24b', '#46d6c3'], WORDS = [null, null, ['Bonk!', '#fff0e2', '#ff7a5c'], ['Through!', '#fffaf0', '#9be8c8'], ['Perfect!', '#fffdf2', '#ffc24b']]

export class Board {
  constructor() {
    this.scene = new Scene(); this.camera = new OrthographicCamera(0, 1920, 1080, 0, 0, 2); this.plane = new PlaneGeometry(1, 1)
    this.sides = [0, 1].map(() => ({ score: new Sign(this, 330, 230), word: new Sign(this, 900, 260), was: null, at: -9 }))
    this.wall = new Sign(this, 300, 110); this.big = new Sign(this, 600, 420)
  }
  show({ lanes, walls, clock, count }) {
    this.sides.forEach((side, i) => {
      const lane = lanes[i]
      if (!lane) { side.score.hide(); side.word.hide(); side.was = null; return }
      const { score, outcome, since, middle, two } = lane
      if (side.was !== null && score > side.was) side.at = clock
      side.was = score
      side.score.paint(`${score}/${i}/${two}`, (g, w, h) => {
        plate(g, 14, 26, w - 28, h - 48, 58)
        g.strokeStyle = TONES[i]; g.lineWidth = 7; g.beginPath(); g.roundRect(18, 30, w - 36, h - 56, 54); g.stroke()
        star(g, 92, h / 2 + 2, 52, true, TONES[i]); letters(g, String(score), 226, h / 2 + 58, 156, { align: 'center', low: TONES[i], edge: 0.15 })
      })
      const hop = clock - side.at, jump = hop < 0.6 ? 1 + 0.34 * Math.exp(-hop * 8) * Math.cos(hop * 15) : 1
      side.score.put(two ? (i ? 1920 - 190 : 190) : 190, 140, { size: jump, bright: 0.5 * Math.exp(-hop * 5) })
      const word = WORDS[outcome]
      if (!word || since < 0 || since > 1.25) side.word.hide()
      else {
        side.word.paint(word[0], (g, w, h) => letters(g, word[0], w / 2, h * 0.72, 190, { align: 'center', top: word[1], low: word[2], edge: 0.22, most: 820 }))
        const pop = 1 - Math.exp(-9 * since) * Math.cos(13 * since)
        side.word.put(middle, 935, { size: (two ? 0.80 : 1) * Math.max(0.05, pop), turn: 0.05 * (i ? -1 : 1), alpha: 1 - smooth(1.0, 1.25, since) })
      }
    })
    if (walls && !count) { this.wall.paint(walls.join('/'), (g, w, h) => { plate(g, 8, 8, w - 16, h - 16); letters(g, `${walls[0]} of ${walls[1]}`, w / 2, 75, 58, { align: 'center', edge: 0.16 }) }); this.wall.put(lanes[1] ? 960 : 1920 - 180, lanes[1] ? 62 : 86) } else this.wall.hide()
    if (count) {
      this.big.paint(count[0], (g, w, h) => letters(g, count[0], w / 2, h * 0.78, count[0].length > 1 ? 220 : 330, { align: 'center', edge: 0.16 }))
      const t = count[1]; this.big.put(960, 850, { size: 0.55 + 0.45 * (1 - Math.exp(-9 * t) * Math.cos(12 * t)), alpha: clamp((1 - t) * 5) })
    } else this.big.hide()
  }
  draw(gl) { gl.setRenderTarget(null); gl.render(this.scene, this.camera) }
  close() { for (const one of [...this.sides.flatMap(side => [side.score, side.word]), this.wall, this.big]) one.close(); this.plane.dispose() }
}
