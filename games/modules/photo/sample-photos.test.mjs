// Drawn test photo list for Photo Reveal tests and harness runs.
// Named *.test.mjs so the module loader never serves or installs it, and rules.mjs never reads it
// unless a test explicitly passes it to start({ ..., photos }). Does nothing on import.

export const SAMPLE_PHOTOS = Object.freeze([
  { id: 'c4m9x2', kind: 'person', name: 'Captain Koa', year: 2019 },
  { id: 'h7p2v5', kind: 'person', name: 'Chef Nani', year: 2021 },
  { id: 'r3w8k1', kind: 'person', name: 'Auntie Tala', year: 2018 },
  { id: 'b6n4q9', kind: 'person', name: 'Uncle Bo', year: 2020 },
  { id: 'm2f7j4', kind: 'person', name: 'Scout Pip', year: 2023 },
  { id: 't9d3z6', kind: 'person', name: 'Coach Mako', year: null },
  { id: 'k5y1g8', kind: 'place', name: 'Mango Pier', year: 2017 },
  { id: 'p8s6l2', kind: 'place', name: 'Coral Cove', year: 2022 },
  { id: 'v1c7h3', kind: 'place', name: 'Banyan Park', year: 2016 },
  { id: 'n4q2w7', kind: 'place', name: 'Starlight Lighthouse', year: 2020 },
  { id: 'g9x5b1', kind: 'place', name: 'Taro Valley', year: null },
  { id: 'z2l8r4', kind: 'event', name: 'Lantern Festival', year: 2022 },
  { id: 'w6k3t9', kind: 'event', name: 'Pancake Sunday', year: 2024 },
  { id: 'j3v9m5', kind: 'event', name: 'Kite Day', year: 2019 },
  { id: 'f7h4c2', kind: 'event', name: 'Sandcastle Contest', year: 2021 },
  { id: 'q1b6n8', kind: 'event', name: 'Bonfire Night', year: 2023 },
])
