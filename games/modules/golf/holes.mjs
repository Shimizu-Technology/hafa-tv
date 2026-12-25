// The holes of Island Mini Golf, seen from above, as data. A course is made of these: an easy one first, then harder.
//
//   floors   where a ball rolls: each a list of corners. Two floors are joined by a tunnel
//   blocks   walls that stand on it, and `rocks`, round ones: [x, y, size]
//   sand, water   { oval: [x, y, half its width, half its height] } or { box: [x, y, width, height] }
//   slopes   { box, push: [x, y] } pushes a ball that way. { hill: [x, y, flat top, foot], push } pushes it off the hill
//   jumps    { box, way }: a ball that rolls over it that way flies, and the faster it is the farther
//   movers   driftwood and crabs: moverAt in ground.mjs
//   tunnel   { from, to, way }: in at one place, out at the other, rolling that way
//   tee      the middle of where the balls start, `cup` where they should go. `way` is in degrees, 0 to the right, 90 down
//
// The picture is 960 by 540, and the players' cards are below 446. A lane is at least 90 wide. A ball is 20.

const box = (left, top, right, bottom) => [[left, top], [right, top], [right, bottom], [left, bottom]]

// Points on a part of a circle, for a round wall.
const arc = (x, y, r, from, to, parts = 24) => Array.from({ length: parts + 1 }, (_, i) => {
  const turn = (from + (to - from) * i / parts) * Math.PI / 180
  return [Math.round((x + Math.cos(turn) * r) * 10) / 10, Math.round((y + Math.sin(turn) * r) * 10) / 10]
})

export const HOLES = [
  // --- Easy ---
  {
    id: 'first', name: 'First Putt', level: 1, par: 2,
    floors: [box(120, 160, 840, 300)],
    tee: [190, 230], cup: [740, 230],
  },
  {
    id: 'corner', name: 'Round the Corner', level: 1, par: 3,
    floors: [[[90, 184], [184, 90], [850, 90], [850, 210], [210, 210], [210, 424], [90, 424]]],
    tee: [150, 370], cup: [750, 150],
  },
  {
    id: 'toes', name: 'Sandy Toes', level: 1, par: 2,
    floors: [box(110, 100, 850, 360)],
    sand: [{ oval: [480, 230, 120, 74] }],
    tee: [190, 230], cup: [770, 230],
  },
  {
    id: 'puddles', name: 'Two Puddles', level: 1, par: 2,
    floors: [box(110, 100, 850, 360)],
    water: [{ oval: [400, 128, 110, 62] }, { oval: [590, 340, 110, 56] }],
    tee: [190, 230], cup: [760, 230],
  },
  {
    id: 'rocks', name: 'Between the Rocks', level: 1, par: 2,
    floors: [box(110, 90, 850, 370)],
    rocks: [[460, 142, 36], [460, 318, 36], [640, 276, 22]],
    tee: [190, 230], cup: [760, 230],
  },
  {
    id: 'hill', name: 'Up the Hill', level: 1, par: 2,
    floors: [box(110, 150, 850, 310)],
    slopes: [{ box: [380, 150, 130, 160], push: [-0.36, 0] }],
    tee: [190, 230], cup: [720, 230],
  },
  // --- In the middle ---
  {
    id: 'zigzag', name: 'Zigzag', level: 2, par: 3,
    floors: [box(90, 50, 870, 420)],
    blocks: [box(330, 50, 360, 270), box(600, 200, 630, 420)],
    tee: [170, 130], cup: [780, 340],
  },
  {
    id: 'crossing', name: 'Crab Crossing', level: 2, par: 2,
    floors: [box(110, 140, 850, 330)],
    movers: [{ crab: [480, 172], by: [0, 126], every: 5 }],
    tee: [190, 235], cup: [750, 235],
  },
  {
    id: 'gate', name: 'Driftwood Gate', level: 2, par: 2,
    floors: [box(110, 110, 850, 350)],
    blocks: [box(500, 110, 530, 160), box(500, 300, 530, 350)],
    movers: [{ gate: [515, 122, 515, 192], by: [0, 146], every: 4 }],
    tee: [190, 230], cup: [750, 230],
  },
  {
    id: 'tunnel', name: 'The Tunnel', level: 2, par: 2,
    floors: [box(80, 130, 410, 400), box(550, 60, 880, 330)],
    rocks: [[290, 170, 26]],
    tunnel: { from: [372, 265], to: [580, 240], way: 40 },
    tee: [150, 265], cup: [810, 180],
  },
  {
    id: 'horseshoe', name: 'The Horseshoe', level: 2, par: 3,
    floors: [[[110, 45], [640, 45], ...arc(640, 235, 190, -90, 90).slice(1, -1), [640, 425], [110, 425], [110, 300], [640, 300],
      ...arc(640, 235, 65, 90, -90, 12).slice(1, -1), [640, 170], [110, 170]]],
    tee: [190, 107], cup: [210, 362],
  },
  {
    id: 'lagoon', name: 'Round the Lagoon', level: 2, par: 3,
    floors: [[[90, 130], [170, 50], [790, 50], [870, 130], [870, 340], [790, 420], [170, 420], [90, 340]]],
    water: [{ oval: [480, 262, 210, 92] }],
    tee: [170, 330], cup: [790, 330],
  },
  {
    id: 'fish', name: 'Flying Fish', level: 2, par: 2,
    floors: [box(90, 130, 870, 330)],
    water: [{ box: [430, 130, 84, 200] }],
    jumps: [{ box: [372, 160, 36, 140], way: 0 }],
    tee: [170, 230], cup: [770, 230],
  },
  // --- Hard ---
  {
    id: 'street', name: 'Crab Street', level: 3, par: 3,
    floors: [box(80, 120, 880, 350)],
    rocks: [[480, 140, 26], [480, 330, 26]],
    sand: [{ oval: [700, 312, 70, 34] }, { oval: [700, 158, 70, 34] }],
    movers: [{ crab: [340, 152], by: [0, 166], every: 4.4 }, { crab: [600, 318], by: [0, -166], every: 5 }],
    tee: [160, 235], cup: [800, 235],
  },
  {
    id: 'volcano', name: 'The Volcano', level: 3, par: 2,
    floors: [box(90, 50, 870, 420)],
    slopes: [{ hill: [640, 235, 64, 128], push: 0.36 }, { hill: [640, 235, 0, 64], push: -0.4 }], // Up there a crater rolls it in.
    rocks: [[400, 235, 32]],
    tee: [170, 235], cup: [640, 235],
  },
  {
    id: 'turnstile', name: 'The Turnstile', level: 3, par: 3,
    floors: [[[80, 170], [310, 170], ...arc(480, 235, 182, 200.9, 339.1), [650, 170], [880, 170], [880, 300], [650, 300],
      ...arc(480, 235, 182, 20.9, 159.1), [310, 300], [80, 300]]],
    movers: [{ spin: [480, 235, 118], every: 6 }],
    tee: [150, 235], cup: [810, 235],
  },
  {
    id: 'bridge', name: 'Narrow Bridge', level: 3, par: 3,
    floors: [box(90, 60, 870, 410)],
    water: [{ box: [340, 60, 100, 100] }, { box: [340, 280, 100, 130] }, { oval: [660, 116, 90, 34] }, { oval: [660, 358, 90, 34] }],
    rocks: [[640, 236, 22]],
    tee: [170, 300], cup: [790, 235],
  },
  {
    id: 'slide', name: 'Beach Slide', level: 3, par: 3,
    floors: [[[90, 60], [870, 60], [870, 420], [560, 420], [560, 300], [90, 300]]],
    slopes: [{ box: [300, 60, 180, 240], push: [0, 0.3] }],
    blocks: [box(640, 60, 668, 270)],
    water: [{ oval: [800, 232, 36, 22] }],
    tee: [170, 140], cup: [790, 130],
  },
]
