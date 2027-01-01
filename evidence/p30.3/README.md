# p30.3: how Lantern Run looks, after round 3

The whole run, from the title and the first step to the result card, drawn in real time by `games/modules/lantern/look/`. Every picture comes straight from the painter, and nothing was retouched. The runs went through the game's own rules, camera code and `world.js`. Only the players are bots.

## Films

All are 1080p at 60 pictures a second and real speed, with the game's own sound. The sound was worked out offline, and the browser was muted throughout.

| File | What it shows |
| --- | --- |
| `whole.mp4` | The whole run in one piece, 68 s. Fixed Regular, the same bot and the same run as [`../p30.1/lantern-run.mp4`](../p30.1/lantern-run.mp4): 7,020 points |
| `start.mp4` | The start, from three seconds before "Go!" to two seconds after it: the count, the crouch and the jump-off |
| `pier.mp4` | Market Pier, seconds 0 to 15 of that run |
| `mangrove.mp4` | Mangrove Cut, seconds 17 to 27. 4.4 s into the film Pip runs into a stack. The game's word comes 4.7 s in, and the stack bursts |
| `storm.mp4` | Storm Wall, seconds 34.5 to 49.5. Nobody raises the light, and this runner stays on the right, so the water costs a lantern |
| `finish.mp4` | The Lantern Tower and the delivery, seconds 57 to 68. It starts with the hit that the shield takes |
| `lost.mp4` | The other ending: a clumsy bot loses its last lantern 34 m before the tower |
| `two.mp4` | Two runners at the wave. Nobody raises the light. The first one stays dry on the left, and the second one stays on the right and loses a lantern |
| `spots.mp4` | 12 seconds of "Step into your spot" for two. Both wait, look round, and wave when somebody steps into their ring |

`whole.mp4` is AV1, because H.264 under 15 MB turned the wood to blocks. Fast moments are still softer there than in the other films, so look at the hits in those. It plays in Chrome. QuickTime on an M1 may not open it. The other films are H.264.

`start.mp4`, `lost.mp4` and `finish.mp4` were made at `96cc092`, `spots.mp4` at `523b924`, the others at `0190231`. So `whole.mp4`, `storm.mp4` and `two.mp4` still show the harder bend of the water on the lens, and `whole.mp4` still shows for a moment the hole in the wall that is described below. In these the high roads also end a little later: 1.8 m in the wood and 24 m before the tower.

## Strips

Pictures taken from the films in order, for the places the review named. "Every 2nd" means 33 ms from one to the next.

| File | From | What to look for |
| --- | --- | --- |
| `strip-two.jpg` | `two.mp4`, 6.50 to 7.43 s, every 4th | One fox and one ribbon in each half, both whole, no hole in the sky |
| `strip-crate.jpg` | `mangrove.mp4`, 4.40 to 4.90 s, every 2nd (21.4 to 21.9 s of the run) | The stack stays in front of Pip until it breaks |
| `strip-shield.jpg` | `finish.mp4`, 0.80 to 1.30 s, every 2nd (57.8 to 58.3 s) | The same with the shield |
| `strip-last.jpg` | `lost.mp4`, 1.00 to 1.50 s, every 2nd | The same with the last lantern |
| `strip-close.jpg` | `pier.mp4`, 3.85 to 4.10 s, every picture | No "Move aside" before "Close!" |
| `strip-name.jpg` | `whole.mp4`, 16.0 to 16.5 s, every 2nd | The name of the place waits for the hint |
| `strip-storm.jpg` | `storm.mp4`, 4.5 to 6.2 s, every 9th | Streaks and a broken edge of foam |

## Stills

| File | What it shows |
| --- | --- |
| `title.jpg`, `spot-two.jpg` | The title. "Step into your spot" for two, while the second one is greeted |
| `pier-1.jpg`, `pier-2.jpg` | Market Pier |
| `mangrove-1.jpg` to `-3.jpg` | Mangrove Cut, its high road, and the hit |
| `storm-1.jpg` to `-3.jpg` | Storm Wall: the wave comes, stands over the lanes, and has gone |
| `finish-1.jpg` to `-3.jpg` | The climb, the delivery and the dance, without words |
| `card-one.jpg`, `card-two.jpg`, `card-lost.jpg` | The result for one, for two, and for a lantern that went out |
| `card-so-close.jpg` | The card of an easy runner who arrived with every lantern, but moved too little |
| `finish-easy.jpg` | The end of an easy run, at the lit tower |
| `left-alone.jpg` | One of two walks out of view: the sign, then the other one alone in the whole picture, and a card for each |
| `far-30m.jpg` | Rail, beam, stack and barrel 30 m ahead in every lane and all four places, in colour and in grey |
| `pip-sheet.jpg` | Pip from all sides, the second runner, faces and moves |

## What round 3 changed

- **Two players.** Each half has its own runner, ribbon, sparks and light. The camera stands on the road behind its runner and turns into the bends. The wave's lip closes above both halves. Each seat is taught its own moves.
- **Hits.** What Pip touches is pushed along in front until the game has its answer, about a quarter of a second later. Then it bursts there, into boards, staves, hoops and fish, or it is tossed aside when it was only a touch. That also goes for the last lantern. Over 108 runs by bots with 369,242 pictures and 425 hits, nothing whole was run through, and nothing broke behind Pip.
- **30 m.** Far away, pale stripes get brighter and dark wood darker. The name of a place stands at the side and waits until nothing else has to be read.
- **Water.** Foam, water on the stones and drops on the lens run in streaks with torn edges. The cells, dots and rings are gone.
- **Cards.** Medals are medals on ribbons, in bronze, silver and gold. The lost card says "So close! Once more?" in the first place and "What a run!" further on. The cards for one leave the tower and the boots free. With two, it stands beside the tower.
- **People.** The pier has bears, rabbits, cats, otters and tanukis, in the same soft shapes as Pip.
- **The first and last seconds.** Pip looks round and waits, crouches on the count and jumps off at "Go!", and the lamps light up along the pier ahead. At the end the tower lights up, and the bay answers with lanterns and fireworks.
- **Hints.** A hint no longer flashes up for two pictures before "Close!", and "Step back in" waits until somebody has been out of view for 0.4 s. Before, every gap in the camera's sight showed it.

## After judge 5

- **The hole in the town wall is gone.** One could see the sea through the wall beside Pip for half a second. What came near the eye used to dissolve, and a lamp on the rail and the wall far behind it were one piece. Now only what hangs over the way dissolves: arches, lanterns on strings, flags. Walls, houses, rails and posts are always solid.
- **The last eye stays on the way.** The new test found two more places: where the way steps down out of the mangroves, and beside the high road, the eye that comes to a lost lantern dipped into the boards. It now stays above them and looks round the high road. `eye.test.mjs` walks both last eyes along the whole course, at all three paces, in every lane, for one and for two: nothing beside the way comes nearer than half a metre.
- **Water on the lens** bends the picture half as much, its streaks are soft above and below, and the straight cuts between them are gone. Lampposts stay whole (`storm-2.jpg`).
- **Cards.** The silver medal hangs clear of the headline. With two, the card stands clear of the tower's foot.
- **"So close!"** An easy runner who arrives with every lantern but moved too little used to read "1 m to the tower". Now the card says "Step, jump and duck to light the tower". The grey card and the phone say the same. Points are as before.

## Every pace has its four places

The scenery used to stand at the metres of the normal run. An easy run is shorter: its wave came in the mangroves, and it ended in the storm. A fast one ran past the tower and into a house. Now the places are built where the course reaches them at that pace. `look.test.mjs` runs all three and looks at the ground, the sky and the tower, and `presentation.test.mjs` holds the metres against the course.

## Numbers

M1 Max, Chrome with Metal, headless, 1920x1080, **two runners**, words on. "Busy" is the cost of a picture while the chip has no pause. Round 2 was measured again right next to it, on the same machine and with the same settings.

| Place | Round 3, ms | Round 2, ms |
| --- | ---: | ---: |
| Market Pier | 3.7 to 3.8 | 3.8 |
| Mangrove Cut | 3.8 | 3.9 |
| The wave | 2.7 | 2.9 |
| The climb | 3.5 | 3.7 |
| The finish | 2.5 | 2.6 |

The other two paces, measured later on a busier machine with the normal one next to them: easy 2.5 to 3.9 ms, fast 2.6 to 4.2, normal 2.7 to 4.3.

What each new effect costs, measured by leaving it out:

| Effect | ms a picture |
| --- | ---: |
| The whole wave with its foam | 0.10 to 0.17 |
| What breaks | 0.06 |
| The light that runs down the pier | 0.02 |
| Water on the lens | too little to measure |

- **At most 5 ms with the chip kept busy: met** everywhere. With more other work on the machine the same places took 3.3 to 4.5 ms.
- **No picture over 12 ms: not met here, and not measured on a quiet machine.** Waited for one at a time, the worst picture took 8.4 to 14.6 ms, depending on the place. From one place to the next the middle was 8 to 10 ms, 95 % were within 11 to 13 ms, and the worst were 13.9 to 19.2 ms.
- **First picture within 3 s: met**, 1.7 to 2.1 s. The very first picture takes 233 to 336 ms and belongs to the loading.
- All 39 shaders are built before the run, and none on the way.

**Not measured:** the M4 mini, the TV, and how all of this reads from the sofa.

The films (`.mp4`) named here are too big for main. They are in the same folder at commit `085e2c9`, on the branch `feature/p30.4c-demo-films`.
