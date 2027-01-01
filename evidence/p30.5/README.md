# p30.5: how Lantern Run sounds

Worked out offline from the game's own rules, `world.js`, `audio.js` and sound files, in a muted Chrome. **Nobody has listened to it yet.** What is said here was measured, and how good it is has to be heard.

## To listen to

| File | What it is |
| --- | --- |
| `whole.mp4` | The film of [`../p30.3/whole.mp4`](../p30.3/whole.mp4) with this sound, 68 s. The pictures weren't touched |
| `lost.mp4` | [`../p30.3/lost.mp4`](../p30.3/lost.mp4) with this sound: the last lantern goes out |
| `title-to-card.m4a` | The same whole run with 9 s of title and the count-in before it, and 16 s of card: 88 s |
| `lost.m4a` | The lost run from second 50 to 14 s into the card |
| `title-to-card-spectrum.png`, `lost-spectrum.png` | Their spectrograms. The place names are in the table below; the picture begins 12 s before the run |

The runs are those of the films, found again by their points: good bot, seed 2, 7,020 points, and clumsy bot, seed 5, 6,540. In the cues the touch is at 21.467 s and the hit at 21.667 s, as in the film. The start of `lost.mp4` (56.8 s) was read off the moment its card appears, so it may be a picture or two off.

To make them again: `node games/modules/lantern/sound/mix.mjs <folder>`.

## Loudness by place

LUFS over the place, both speakers. "Quietest" is the quietest half second.

| Place | All | Music | Effects | Quietest 0.5 s | Peak | 200 Hz-6 kHz |
| --- | --- | --- | --- | --- | --- | --- |
| Title | -19.7 | -19.7 | none | -26.8 | -5.5 | 80 % |
| Count-in | -21.5 | -24.8 | -23.0 | -26.0 | -4.6 | 88 % |
| Market Pier | -17.6 | -22.4 | -19.4 | -22.6 | -3.5 | 84 % |
| First breath | -18.2 | -25.0 | -19.1 | -18.9 | -3.4 | 88 % |
| Mangrove Cut | -16.5 | -22.7 | -17.7 | -18.7 | -3.6 | 83 % |
| Second breath | -17.6 | -26.1 | -18.3 | -19.4 | -3.4 | 87 % |
| Storm Wall | -14.6 | -20.3 | -16.0 | -16.7 | -3.3 | 80 % |
| Third breath | -17.7 | -25.3 | -18.6 | -18.3 | -4.0 | 80 % |
| The climb | -15.8 | -19.3 | -18.5 | -17.7 | -3.7 | 83 % |
| Lantern Tower | -15.1 | -19.3 | -17.1 | -16.6 | -3.6 | 84 % |
| Delivered: flame, fireworks, card | -18.1 | -20.9 | -20.7 | -24.3 | -4.0 | 86 % |
| Card that stays | -19.4 | -19.4 | none | -23.0 | -5.5 | 80 % |
| Lost: the fall and the card | -19.7 | -21.0 | -21.6 | -25.5 | -5.1 | 84 % |
| Lost: card that stays | -19.5 | -19.5 | none | -21.2 | -5.8 | 81 % |

- The whole run with title and card: **-16.8 LUFS, peak -3.2 dBFS**. The lost one: **-18.1, peak -3.5**. Both by ffmpeg's own meter.
- Longest stretch under -45 LUFS: 0.05 s, at the very start.
- The Storm Wall (-14.6) and the tower (-15.1) are the loudest places, 3 dB over the pier. That is meant, and it is the first thing to turn down if it is too much in a living room.
- The music thins out by 3 to 5 dB in each breath. The whole changes by 1 to 3, because the steps and what stands in the way go on.
- 78 to 88 % of the power lies between 200 Hz and 6 kHz.

## Cues

"In the run" is the loudest 0.4 s of all effects within 0.2 s of the cue, so it has the others that sound with it. "Alone" is the cue by itself, its first 0.45 s. The two waves swell for longer than that: at their loudest they are at -19.1 and -17.0. The music is at about -22 in the pier and the mangrove and -19 to -20 in the storm and the tower.

| Cue | What is heard | Times | Alone, LUFS | In the run, effects | Music then | Above it |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `ready` | Marimba and woodblock, each second of the count-in | 3 | -20.0 | -20.1 | -22.9 | +2.8 |
| `go` | A strummed chord and a high marimba note | 1 | -17.2 | -16.9 | -19.9 | +3.0 |
| `step` | A foot on boards, on wet boards (mangrove) or on stone (from the storm on). Six recordings of each, the right foot softer. A step aside, which has the same name, is a swish of cloth and air | 343 | -26.9 | -18.0 | -22.1 | +4.1 |
| `rise` | Push, air and cloth | 8 | -19.2 | -15.7 | -22.3 | +6.6 |
| `land` | A thud on wood or stone, with both feet after each other | 8 | -19.6 | -16.9 | -22.0 | +5.1 |
| `duck` | A slide, cloth and air | 8 | -21.1 | -15.2 | -21.6 | +6.3 |
| `warnRail` | Wood that groans | 10 | -20.7 | -15.3 | -22.6 | +7.3 |
| `warnBoom` | A lower groan, and air | 8 | -20.0 | -14.8 | -22.1 | +7.3 |
| `warnBlock` | A knock on wood | 3 | -21.9 | -16.0 | -20.2 | +4.3 |
| `scrape` | Wood along wood, at the touch | 10 | -18.8 | -14.2 | -21.5 | +7.3 |
| `hit` | What it was: a crate breaks, a rail cracks or a beam thuds. The lantern gutters, two notes go down, and the music ducks 9 dB | 2 | -15.4 | -13.2 | -26.9 | +13.7 |
| `shield` | The same, softer, with the flame and a high bell | 1 | -17.7 | -14.4 | -23.3 | +9.0 |
| `brush` | Air close by | 6 | -19.2 | -15.9 | -21.5 | +5.6 |
| `clear` | Marimba, a step higher with each one in a row | 20 | -21.5 | -16.5 | -21.8 | +5.2 |
| `spark` | Bell and harp | 4 | -19.2 | -15.8 | -20.8 | +5.0 |
| `streak` | Three harp notes up and a bell. The second time higher | 4 | -15.7 | -13.5 | -21.0 | +7.4 |
| `flare` | The flame, four harp notes up, a bell | 1 | -14.9 | -11.9 | -24.8 | +12.9 |
| `wave` | A wave comes in | 1 | -20.3 | -14.6 | -22.1 | +7.5 |
| `surge` | The great wave breaks | 1 | -26.2 | -14.8 | -22.9 | +8.1 |
| `wash` | Water over the lanes | 0 | -20.9 | not in these runs |  |  |
| `out` | As a hit, then the flame dies and the ending begins | 1 | -14.8 | -13.9 | -28.0 | +14.1 |
| `finish` | Harp up into the great chord at 0.8 s with the tower light, fireworks at the times of the picture, points in quick marimba, a bell and a harp note for each medal, the last chord at 4.8 s, and the title again | 1 | see the table above | | | |

**A single footstep is softer than the music, on purpose**: -27 alone. There are up to six a second, and louder ones would be a wall.

From the clock and not from a cue: thunder at 35.3, 39.7, 43.9 and 47.1 s, a second wave at 38.9 s, and the barrel that rolls at 40.2 s.

## The tune in the file is the tune on paper

Measured in the finished `lead.m4a`: 90 of its 91 notes are the strongest pitch when the score says so. The other one, the storm's first E in the horns, has an overtone that is stronger than it.

## Weight and work

| | Asked | Is |
| --- | ---: | ---: |
| Files | 3 MB | 2.82 MB |
| Decoded | 40 MB | 38.3 MB |
| Voices at once | about 20 | 15 in the whole run, 20 at most by the rules |
| Work for a cue, M1 Max | 1 ms a picture | 0.02 ms, a flare 0.18 |

The ending needs about 40 recordings at once. Made in one go that took 1.0 ms here, so on the TV it is spread over the next second, each part well before it sounds.

**Not measured:** the TV. Neither its AAC, nor how long it takes to open the files, nor its work per picture. If it can't open them the game goes on in silence.
