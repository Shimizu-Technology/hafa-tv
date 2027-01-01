// The character sheet: front, side, back and both runners; the faces; every move at its strongest moment.
const row = (y, h, width, cells, gap = 4) => cells.map((cell, i) => { const w = Math.floor(width / cells.length); return { ...cell, box: [i * w + gap / 2, y + gap / 2, w - gap, h - gap] } })
const body = { fov: 26, aim: 0.80 }, face = { act: 'ready', at: 2.0, fov: 17, aim: 1.20 }, move = { fov: 30, aim: 0.80 }
export const SHEET = { width: 2400, height: 2260, cells: [
  ...row(0, 820, 2400, [
    { act: 'ready', at: 2.0, from: [-20, 1.05, 4.6], ...body }, { act: 'ready', at: 1.6, from: [-90, 1.05, 4.6], ...body }, { act: 'ready', at: 2.3, from: [160, 1.3, 4.6], ...body }, { act: 'ready', at: 2.6, which: 1, from: [22, 1.05, 4.6], ...body },
  ]),
  ...row(820, 480, 2400, ['grin', 'keen', 'effort', 'ouch', 'sad', 'joy'].map((name, i) => ({ ...face, face: name, which: i % 2, from: [i % 2 ? 16 : -16, 1.28, 3.6] }))),
  ...row(1300, 480, 2400, [
    { act: 'run', at: 0.34, from: [0, 1.9, 3.3], ...move }, { act: 'fast', at: 0.30, from: [62, 1.0, 3.5], ...move }, { act: 'left', at: 0.10, from: [0, 1.7, 3.4], ...move }, { act: 'right', at: 0.10, which: 1, from: [0, 1.7, 3.4], ...move }, { act: 'jump', at: 0.16, from: [55, 0.9, 3.6], ...move, aim: 1.05 }, { act: 'jump', at: 0.53, from: [60, 1.0, 3.5], ...move },
  ]),
  ...row(1780, 480, 2400, [
    { act: 'duck', at: 0.42, from: [62, 0.9, 3.3], ...move, aim: 0.62 }, { act: 'flare', at: 0.34, from: [0, 1.5, 3.6], ...move, aim: 0.98 }, { act: 'hit', at: 0.14, from: [68, 1.1, 3.5], ...move }, { act: 'hit', at: 0.46, from: [68, 1.1, 3.5], ...move }, { act: 'lost', at: 1.6, from: [-14, 1.2, 3.1], ...move, aim: 0.55 }, { act: 'dance', at: 2.12, from: [10, 1.1, 3.9], ...move, aim: 0.95 },
  ]),
] }
