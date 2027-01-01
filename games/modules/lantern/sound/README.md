# The music and sound of Lantern Run

| File | What it is |
| --- | --- |
| `score.mjs` | The music, as notes: who plays what, when, and how loud |
| `play.mjs` | The band: plays those notes on recordings of real instruments |
| `effects.mjs` | The effects, each as the recordings it is made of |
| `../music.js` | Which piece it is, and how it lies under the course |
| `piece.mjs` | Puts in another piece |
| `make.mjs` | Makes the `.m4a` files here, and the table of effects in `../audio.js` |
| `dsp.mjs` | Filters, room, loudness |
| `check.mjs` | How loud each place is, in which layers |
| `mix.mjs` | What a whole run sounds like, as a file. It never plays anything |
| `samples.json`, `SOURCES.md` | Every recording: its address, checksum and licence. All are CC0 |
| `../audio.js` | Plays it all on the TV |
| `room.mjs` | A made-up browser for the tests, where the sound is a list |

To make it again: `make.mjs fetch <folder>`, then `make.mjs all <folder>`. The packs of OpenGameArt and FreePats are unpacked by hand, and `fetch` says what goes where. It needs ffmpeg. The files here were encoded with Apple's AAC (`aac_at`); elsewhere ffmpeg's own is used.

Three things in `score.mjs` and `play.mjs` aren't as they were meant. The recordings here were made and chosen with them, so they stay until the music is made again:

- `'Lo'` finds both slit drums, because their names begin with `Log`. The low strokes of the Mangrove Cut go back and forth between the two.
- A background like the sea doesn't get the `starts` of its piece. In `home` it begins 0.8 s earlier than written, already half faded in.
- `beat()` always plays its last bar to the end. The shaker of the Mangrove Cut goes on softly until 31.9 s, into the second breath.

## The tune

In C, 120 to the minute, lengths in eighths:

```
G4:3 A4:3 C5:2 | G5:3 E5:1 D5:2 C5:2 | A4:3 C5:3 D5:2 | F5:3 E5:1 D5:4
G4:3 A4:3 C5:2 | A5:3 G5:1 E5:2 C5:2 | D5:3 C5:1 D5:2 E5:2 | C5:6 -:2
```

It is the third one. Judged on paper and by measurement, because nobody could listen while it was made:

- **It has one idea.** Three notes go up (G A C), and then it leaps and walks back down. Each time the motif returns the leap is another one: a fifth, a third, and then a sixth up to A5. That is a light being lifted. The A5 comes once, in bar 6 of 8, where a tune wants its top.
- **It can be sung.** The range is a ninth, G4 to A5. Nearly everything between the leaps is a step or a third.
- **It has a rhythm of its own**, 3 + 3 + 2, which island strumming has too, and it is the same in every place.
- **It asks and answers.** Bar 4 stops on D, over G. Bar 8 comes home.

Thrown away: the first (`G4 E5 D5 C5 ...`) opens just like "My Bonnie". The second (`G4 A4 C5 | E5 D5 C5 A4 ...`) had only steps and thirds, so nothing to remember it by.

## One piece in four places

A bar is 2 s, so the places of the course begin on bars 0, 8, 17 and 26, and the gate is at bar 30.

| Place | How it goes |
| --- | --- |
| Market Pier | The tune on a nylon guitar with marimba, strummed like a ukulele, plucked bass, shaker, conga |
| Mangrove Cut | The same tune in A minor on marimba and balafon, over log drums that come off the beat, and frogs |
| Storm Wall | Horns and violins have it, over low strings in eighths, large drums, wind and rain. Then it climbs to A major |
| Lantern Tower | In D, a step higher than the pier: guitar, marimba and violins, then trumpet and bells, and everybody else |
| The three breaths | The beat stops. One voice and the place are left |

The run is four recordings that play together: `core` always, `lead` has the tune, `warm` (strings, horns) gets less with each lantern that is lost (two runners carry them together), and `glow` (harp, bells) comes with a streak of 3 and again with 6. The effects with a note take it from five notes that fit every chord of the place, and each cleared row is one step higher while the streak lasts.

## The music leads

What comes all the time (feet, moves, warnings, touches, the weather) is texture: together it stays at least 2.5 dB under the music, and 1.5 in the breaths. A hit, a shield, a flare, a streak and a spark stand at least 3 dB over it. No place is more than 1 LU from the pier. `music.test.mjs` measures all of that in a whole run, and `balance()` in `mix.mjs` gives the numbers.

## How it plays

The TV's own page plays it all, also when its picture is the Mac's video. The page follows the run anyway, because its canvas has to be able to take over at any moment, and it knows which moment is on the glass. So there's no second stream to keep in step, the sound goes on when the video is lost, and the switch for the sound is where it always was.

**It goes by what's on the glass.** The video is 140 to 320 ms behind the game. `live/tv.js` gives a frame or a cue to the game when its picture is there, and `audio.js` only ever hears of that moment, four times a second.

| The picture | The music |
| --- | --- |
| is up to 90 ms off | runs half a percent faster or slower |
| is up to 250 ms off | 2 %, which is a third of a semitone |
| is held up, and catches up | plays through it |
| jumps ahead, because the canvas takes over | goes along in a crossfade of 40 ms. The small effects of the moments that nobody saw are left out |
| goes back a little, because the video is there again | lets it catch up, by 2 % |
| stands for more than 1.2 s | fades out, and comes back with it |
| is paused | stops, and goes on where the course is |

Switched off, it still keeps count of lanterns, streak and medals. Switched on, it's right again within a quarter of a second.

**A speaker that is late.** How long the TV needs from this page to its speaker can't be measured from here. `EARLY_MS` in `games/live/sound.js` is the one setting for it, 0 until somebody has listened. With a video everything comes that much earlier, effects too. On the canvas only the music and the endings can. To try a number by ear: `"sound": true, "early": 120` in the plan of a demo. What the browser itself says is in the log, `gamesTvSound` in `games/README.md`.

**The endings** have the times of `look/finish.js` and `look/signs.js`. With the light in the tower, `finish`. For everybody else the kind one: after the last lantern, and also for "So close!", "The camera lost you" and whoever left. As many bells as the card has medals.

Each file begins with a click that nobody hears, so that the silence a codec adds doesn't matter.

## Another piece

Everything about the piece is in `../music.js`: its recordings, bars and places, the loop of the title, the notes that fit it, and both endings. `audio.js` plays whatever is there. To change it:

    node games/modules/lantern/sound/piece.mjs <folder with another music.js and its recordings>

That changes `music.js`, its recordings here and their names in `game.json`, and nothing else. `music.test.mjs` checks any piece. `score.test.mjs` is only for our own tune and goes with `score.mjs`, `play.mjs` and `make.mjs`'s part for the music.

Film D is cut and waits in [`evidence/p30.5/music-D`](../../../../evidence/p30.5/music-D/README.md), which no server loads and nothing installs. For B or C the same has to be made from its recording.
