# p30.3: how Lantern Run looks

The whole run, from the title and the first step to the result card, drawn in real time by `games/modules/lantern/look/`. Every picture comes straight from the painter, and nothing was retouched. The runs went through the game's own rules, camera code and `world.js`. Only the players are bots.

## Films

All are 1080p at 60 pictures a second and real speed, with the game's own sound. The sound was worked out offline, and the browser was muted throughout.

| File | What it shows |
| --- | --- |
| `whole.mp4` | The whole run in one piece, 68 s. Fixed Regular, the same bot and the same run as [`../p30.1/lantern-run.mp4`](../p30.1/lantern-run.mp4): 7,020 points |
| `pier.mp4` | Market Pier, seconds 0 to 15 of that run |
| `mangrove.mp4` | Mangrove Cut, seconds 17 to 27, with the contact at 21.467 s and the hit at 21.667 s |
| `storm.mp4` | Storm Wall, seconds 34.5 to 49.5. Nobody raises the light, so the wave washes over the lanes |
| `finish.mp4` | The Lantern Tower and the delivery, seconds 58 to 68 |
| `lost.mp4` | The other ending: a clumsy bot loses its last lantern 34 m before the tower |
| `two.mp4` | Two runners at the wave. The first one raises the light and drives the water back, the second one gets wet |

`whole.mp4` is AV1, because H.264 under 15 MB turned the wood to blocks. It plays in Chrome. QuickTime on an M1 may not open it. The other films are H.264. After `whole.mp4` was made, the "Both hands up" sign got its little figure. `finish.mp4` shows it.

The films were made from the grey box at `aa4854e`. Since then a step to the side begins a little earlier (`4039b95`). The four runs still end with the same points, streaks, sparks and lamps, but the films don't show that change, and neither do they show "Step back in" and the count that comes after it.

## Stills

| File | What it shows |
| --- | --- |
| `title.jpg`, `spot-two.jpg` | The title. "Step into your spot" for two |
| `pier-1.jpg`, `pier-2.jpg` | Market Pier |
| `mangrove-1.jpg` to `-3.jpg` | Mangrove Cut and its high road |
| `storm-1.jpg` to `-3.jpg` | Storm Wall: the wave comes, stands over the lanes, and has gone |
| `finish-1.jpg` to `-3.jpg` | The climb, the delivery and the dance, without words |
| `card-one.jpg`, `card-two.jpg`, `card-lost.jpg` | The result for one, for two, and for a lantern that went out |
| `left-alone.jpg` | One of two walks out of view: the sign, then the other one alone in the whole picture, in their own colours to the card |
| `far-30m.jpg` | Rail, beam, stack and barrel 30 m ahead in every lane and all four places, in colour and in grey |
| `pip-sheet.jpg` | Pip from all sides, the second runner, faces and moves |

## Numbers

M1 Max, Chrome with Metal, headless, 1920x1080, **two runners**, words on. "Busy" is the cost of a picture while the chip has no pause. "Waited for" is one picture drawn and waited for on its own, and includes the wait.

| Place | Busy, ms | Waited for: median | 95 % | Worst |
| --- | ---: | ---: | ---: | ---: |
| Market Pier | 3.8 | 7.7 | 10.5 | 13.8 |
| Mangrove Cut | 3.9 | 7.9 | 10.2 | 14.2 |
| Storm Wall | 3.2 | 6.0 | 10.5 | 10.9 |
| The wave | 3.0 | 6.6 | 11.5 | 12.7 |
| The wave over two lanes | 3.0 | 6.3 | 9.4 | 11.2 |
| After the wave | 2.7 | 6.0 | 9.0 | 9.9 |
| The climb | 3.7 | 7.7 | 10.6 | 13.2 |
| The gate | 3.2 | 6.3 | 8.6 | 8.7 |
| The finish | 2.6 | 5.6 | 7.3 | 8.0 |

- **At most 4 ms with the chip kept busy: met** everywhere, 3.9 at worst.
- **No picture over 12 ms: not met.** Waited for one at a time, the worst pictures in the pier, the wood, the wave and the climb took 12.7 to 14.2 ms, and up to 19 ms in earlier rounds. With the chip kept busy, tenths of a second in the same places cost an even 4.0 to 4.8 ms a picture. The slow ones come three or four in a row at places that change from run to run. That fits a chip that lowers its clock while it waits, on a machine with a load of 120 to 190 from other work. It wasn't measured on a quiet machine.
- **First picture within 3 s: met in the timing runs**, 1.7 to 2.2 s. Runs for stills and films, on the same busy machine, took 2.7 to 34 s.
- **Passages:** each on a fresh page, no shader and no model is made on the way. The page's very first picture takes 230 to 340 ms and belongs to the loading. After it the worst in each was 13.1 to 18.3 ms.
- The result card used to be painted in one picture, which then took 24.6 ms. Its signs are now painted one by one before they show. In three runs the worst pictures there took 16.7, 20.9 and 18.3 ms, so one picture can still come late.
- At most 311 draw calls and 8.7 million triangles over all passes, for two.

**Not measured:** the M4 mini, the TV, and how all of this reads from the sofa.

## What changed on the way

- **Storm Wall:** the wave became one body with a crest, foam and a lit edge. Water on the stones ends where the game says it ends. Lamps and strings of lights moved up and out when the camera went higher.
- **Lantern Tower:** Pip's arms hid the face and the pose stood still. Now there is a dance with jumps, side steps, a spin and a point at the tower, and the face stays in view. The finish brings Pip to the middle of the way, in front of the tower.
- **Mangrove Cut:** the runner sank into the shade. Pip and the obstacles now get fill and a rim of light of their own there.
- **Obstacles:** the barrel vanished in grey at 30 m until it got pale bands. A stack straight ahead gets a red lane in front of it, so it isn't hidden behind the runner. What passes the lens dissolves.
- **Lost card:** a half-dissolved wall stood beside Pip. The camera now stays on its side of it.
- **Two runners:** lamps stay out of the line of sight. Each runner keeps colour, lantern and points by seat, also when the other one leaves.
