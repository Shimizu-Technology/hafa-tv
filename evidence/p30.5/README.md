# p30.5: how Lantern Run sounds

Worked out offline from the game's own rules, `world.js`, `audio.js` and sound files, in a muted Chrome. The numbers are from `12eebfd`. Since then the recordings and their loudness are the same, and what changed is when they play: `games/modules/lantern/sound/README.md`, "How it plays". This is the second version. A listening model heard every file of the first one and found that the effects buried the tune. **Nobody has heard this version yet**: what is said here was measured.

**The music is another one now.** What follows is about a tune made for this game, which the game had at `090229b`. Then four short films were compared by ear ([`choices/`](choices/README.md)), and the game has the music of film D: `games/modules/lantern/sound/README.md`, "The piece". The effects are still the ones measured here.

The films, recordings and spectrograms (`.mp4`, `.m4a`, `.png`) named here are too big for main. They are in the same folder at commit `5f1c90e`, on the branch `feature/p30.5-sound-films`.

## To listen to

| File | What it is |
| --- | --- |
| `whole.mp4` | The film `whole.mp4` of [`../p30.3`](../p30.3/README.md) with this sound, 68 s. The pictures weren't touched |
| `lost.mp4` | `lost.mp4` of `../p30.3` with this sound: the last lantern goes out |
| `title-to-card.m4a` | The same whole run with 9 s of title and the count-in before it, and 16 s of card: 88 s |
| `lost.m4a` | The lost run from second 50 to 14 s into the card |
| `title-to-card-spectrum.png`, `lost-spectrum.png` | Their spectrograms. The place names are in the table below; the picture begins 12 s before the run |

The runs are those of the films, found again by their points: good bot, seed 2, 7,020 points, and clumsy bot, seed 5, 6,540. In the cues the touch is at 21.467 s and the hit at 21.667 s, as in the film. The start of `lost.mp4` (56.8 s) was read off the moment its card appears, so it may be a picture or two off.

`node games/modules/lantern/sound/mix.mjs <folder>` makes their sound again, as WAV files with the lists of cues. ffmpeg made the films, the `.m4a` and the spectrograms from those.

## The music leads

Before (`297a06e`) → **now**, in LUFS, over the whole run. "Routine" is what comes all the time: feet, moves, warnings, touches, cleared rows and the weather. A big cue counts with its loudest 0.4 s, against the music of its place as it is without the duck.

| Place | All | Music | Routine effects | Music over routine | Big cues over the music |
| --- | --- | --- | --- | --- | --- |
| Market Pier | -17.7 → **-17.1** | -22.4 → **-18.6** | -20.2 → **-24.8** | -2.2 → **+6.1** | spark +3.3, streak +6.7 → **spark +3.8, streak +3.8** |
| First breath | -18.3 → **-17.7** | -25.0 → **-20.1** | -19.7 → **-24.1** | -5.3 → **+4.0** | none here |
| Mangrove Cut | -16.6 → **-16.9** | -22.7 → **-19.3** | -18.7 → **-23.2** | -4.0 → **+3.9** | streak +7.0, hit +7.3 → **streak +4.4, hit +4.8** |
| Second breath | -17.4 → **-18.0** | -26.1 → **-19.5** | -18.2 → **-23.3** | -7.8 → **+3.8** | none here |
| Storm Wall | -14.6 → **-16.3** | -20.3 → **-18.8** | -16.4 → **-21.6** | -3.9 → **+2.9** | flare +5.8, streak +4.6 → **flare +5.1, streak +3.9** |
| Third breath | -17.4 → **-17.7** | -25.3 → **-19.9** | -18.6 → **-22.0** | -6.7 → **+2.0** | none here |
| The climb | -15.7 → **-16.8** | -19.3 → **-18.1** | -18.3 → **-22.8** | -1.0 → **+4.8** | none here |
| Lantern Tower | -15.1 → **-16.2** | -19.3 → **-18.9** | -17.7 → **-22.3** | -1.6 → **+3.4** | spark +0.2, shield +1.0, finish +2.3 → **spark +4.2, shield +4.5, finish +2.7** |

- The music leads everywhere, by 2.0 to 6.1 dB. Before, the routine effects led everywhere, by 1.0 to 7.8.
- Every place is within 0.9 LU of the pier. Before, the storm was 3.1 over it.
- The title and both endings are the same files as before. All of the game is 0.8 dB louder, to stay between -18 and -16 LUFS with the softer effects.

Turned down, in dB: steps 7, warnings 6.5, touches 7.5, air close by 6, waves 8 (the great one 9), water 4, thunder 4, barrel 5.5, jumps 4, landings 5.5, ducking 4.5, cleared rows 2, crackle 5. Turned up: a spark 3.6, a shield 3. The music of the run is 3 dB up, and the storm and the tower are brought back by 2.3 to 4.1.

## Softer and warmer

| | Before | Now |
| --- | ---: | ---: |
| Air close by: power above 3 kHz | 18 % | 6 % |
| The two groans: power above 1.5 kHz | 8 and 35 % | 1 and 10 % |
| The tune at the tower: power above 1.3 kHz (the pier has 15 %) | 42 % | 22 % |
| The same in the storm | 21 % | 14 % |
| Bells and harp of the streak: how far from the beat they spread, pier / storm / tower | 11 / 9 / 8 ms | 15 / 14 / 14 ms |

Horns, violins and trumpet in the storm and at the tower begin more gently, swell a little in each note and let go later. At the tower the guitar leads with a marimba beside it.

## Loudness by place

LUFS over the place, both speakers. "Quietest" is the quietest half second.

| Place | All | Music | Effects | Quietest 0.5 s | Peak | 200 Hz-6 kHz |
| --- | --- | --- | --- | --- | --- | --- |
| Title | -18.8 | -18.8 | none | -26.0 | -4.7 | 80 % |
| Count-in | -20.7 | -24.0 | -22.2 | -25.2 | -3.7 | 88 % |
| Market Pier | -16.9 | -18.6 | -21.5 | -22.1 | -2.8 | 82 % |
| First breath | -17.7 | -20.1 | -20.9 | -21.1 | -2.8 | 89 % |
| Mangrove Cut | -16.9 | -19.3 | -20.5 | -19.8 | -2.7 | 78 % |
| Second breath | -18.0 | -19.5 | -23.2 | -19.2 | -5.0 | 86 % |
| Storm Wall | -16.3 | -18.8 | -19.9 | -18.4 | -2.8 | 80 % |
| Third breath | -17.8 | -19.9 | -22.0 | -18.9 | -6.5 | 74 % |
| The climb | -16.8 | -18.1 | -23.0 | -18.5 | -3.3 | 81 % |
| Lantern Tower | -16.3 | -18.9 | -19.7 | -18.6 | -2.7 | 84 % |
| Delivered: flame, fireworks, card | -17.3 | -20.1 | -20.0 | -24.4 | -3.2 | 86 % |
| Card that stays | -18.6 | -18.6 | none | -22.2 | -4.7 | 80 % |
| Lost: the fall and the card | -18.9 | -20.2 | -20.2 | -24.7 | -4.5 | 84 % |
| Lost: card that stays | -18.7 | -18.7 | none | -20.4 | -5.0 | 81 % |

- The whole run with title and card: **-17.2 LUFS, peak -2.6 dBFS**. The lost one: **-18.0, peak -2.5**. Both by ffmpeg's own meter.
- Longest stretch under -45 LUFS: 0.05 s, at the very start.
- The Storm Wall and the tower are the loudest places, 0.8 and 0.9 LU over the pier in the table above.
- 74 to 89 % of the power lies between 200 Hz and 6 kHz.

## Cues

"In the run" is the loudest 0.4 s of all effects within 0.2 s of the cue, so it has the others that sound with it. "Alone" is the cue by itself, its first 0.45 s. The two waves swell for longer than that.

| Cue | What is heard | Times | Alone, LUFS | In the run, effects | Music then | Above it |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `ready` | Marimba and woodblock, each second of the count-in | 3 | -19.2 | -19.2 | -22.1 | +2.8 |
| `go` | A strummed chord and a high marimba note | 1 | -16.4 | -16.4 | -16.3 | -0.1 |
| `step` | A foot on boards, on wet boards (mangrove) or on stone (from the storm on). Six recordings of each, the right foot softer. A step aside, which has the same name, is a swish of cloth and air | 343 | -33.0 | -22.0 | -19.5 | -2.5 |
| `rise` | Push, air and cloth | 8 | -22.4 | -18.1 | -20.1 | +2.0 |
| `land` | A thud on wood or stone, with both feet after each other | 8 | -23.7 | -20.0 | -19.6 | -0.3 |
| `duck` | A slide, cloth and air | 8 | -24.7 | -17.8 | -18.6 | +0.8 |
| `warnRail` | Wood that groans | 10 | -26.4 | -18.5 | -20.6 | +2.1 |
| `warnBoom` | A lower groan, and air | 8 | -25.6 | -17.6 | -19.5 | +1.9 |
| `warnBlock` | A knock on wood | 3 | -25.7 | -19.6 | -19.1 | -0.5 |
| `scrape` | Wood along wood, at the touch | 10 | -25.4 | -16.6 | -19.6 | +3.0 |
| `hit` | What it was: a crate breaks, a rail cracks or a beam thuds. The lantern gutters, two notes go down, and the music ducks 9 dB | 2 | -14.6 | -13.3 | -24.4 | +11.1 |
| `shield` | The same, softer, with the flame and a high bell | 1 | -13.8 | -13.2 | -23.4 | +10.2 |
| `brush` | Air close by | 6 | -24.1 | -20.6 | -18.5 | -2.1 |
| `clear` | Marimba, a step higher with each one in a row | 20 | -22.7 | -19.0 | -19.0 | +0.0 |
| `spark` | Bell and harp | 4 | -14.8 | -14.2 | -18.5 | +4.3 |
| `streak` | Three harp notes up and a bell. The second time higher | 4 | -14.9 | -14.0 | -17.8 | +3.8 |
| `flare` | The flame, four harp notes up, a bell | 1 | -14.0 | -13.0 | -23.9 | +10.9 |
| `wave` | A wave comes in | 1 | -27.4 | -19.1 | -19.5 | +0.4 |
| `surge` | The great wave breaks | 1 | -34.5 | -20.0 | -21.4 | +1.4 |
| `wash` | Water over the lanes | 0 | -23.8 | not in these runs |  |  |
| `out` | As a hit, then the flame dies and the ending begins | 1 | -14.0 | -13.2 | -27.5 | +14.4 |
| `finish` | Harp up into the great chord at 0.8 s with the tower light, fireworks at the times of the picture, points in quick marimba, a bell and a harp note for each medal, the last chord at 4.8 s, and the title again | 1 | see the table above | | | |

**A single footstep is 14 dB softer than the music, on purpose.** There are up to six a second.

From the clock and not from a cue: a second wave at 38.9 s, the barrel that rolls at 40.2 s, and thunder:

| Lightning in the picture, standard pace (also measured in the film) | 34.57 | 38.62 | 40.66 | 43.27 | 45.95 | 48.69 | 51.39 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Thunder | 35.0 | 39.1 | the barrel | 43.8 | 46.5 | 49.4 | none, it's far away |

## The tune in the file is the tune on paper

Measured in the finished `lead.m4a`: 89 of its 91 notes are the strongest pitch when the score says so. The other two are in the horns: the storm's first E has an overtone that is stronger than it, and at 48.75 s the note before still rings.

## Weight and work

| | Asked | Is |
| --- | ---: | ---: |
| Files | 3 MB | 2.82 MB |
| Decoded | 40 MB | 38.3 MB |
| Voices at once | about 20 | 15 in the whole run, 20 at most by the rules |
| Work for a cue, M1 Max | 1 ms a picture | 0.02 ms, a flare 0.18 |

The ending needs about 40 recordings at once. Made in one go that took 1.0 ms here, so on the TV it is spread over the next second, each part well before it sounds.

**Not measured:** the TV. Neither its AAC, nor how long it takes to open the files, nor its work per picture. If it can't open them the game goes on in silence.
