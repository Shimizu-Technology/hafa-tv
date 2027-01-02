# The music and sound of Lantern Run

| File | What it is |
| --- | --- |
| `cut.mjs` | Cuts the music out of one finished recording: title, run, both endings |
| `effects.mjs` | The effects, each as the recordings it is made of |
| `make.mjs` | Gets the recordings, makes `effects.m4a` and its table in `../audio.js`, and writes `SOURCES.md` |
| `samples.json`, `SOURCES.md` | Every recording: its address, checksum and licence. All are CC0 |
| `../music.js` | Which piece the game has, and how it lies under the course |
| `../audio.js` | Plays it all on the TV |
| `dsp.mjs` | Filters, room, loudness |
| `check.mjs` | How loud each place is |
| `mix.mjs` | What a whole run sounds like, as a file. It never plays anything |
| `piece.mjs`, `room.mjs` | For the tests: the piece that the game has, and a made-up browser where the sound is a list |

To make it again:

    node games/modules/lantern/sound/make.mjs fetch <folder>
    node games/modules/lantern/sound/make.mjs effects <folder>
    node games/modules/lantern/sound/cut.mjs <the MP3 of the music> <folder>

The packs of OpenGameArt and FreePats are unpacked by hand, and the MP3 is fetched by hand from its page: `fetch` says what goes where. It needs ffmpeg. The files here were encoded with Apple's AAC (`aac_at`), and on a Mac the same folder gives the same files, byte for byte. Elsewhere ffmpeg's own encoder is used.

## The piece

"Beatboxin' Whistlin' And Clickin'" by John Bartmann: whistling over a beatbox, in C. It was chosen by ear, out of four ([`evidence/p30.5/choices`](../../../../evidence/p30.5/choices/README.md), film D).

It runs at 120 beats a minute, as the course does, so a bar is 2 s and every place begins on one. Every level has its gates on a beat or between two (`levels.mjs`), and the breaths, the forks and the wave at the same time as all the others, so the piece fits them all. The recording is made of parts of four bars, and `cut.mjs` puts them in another order:

| Where | Bars of the recording | What is heard |
| --- | --- | --- |
| Title | 1–8, round and round | The part without a bass |
| Market Pier | 9–16 | The groove |
| Mangrove Cut | 37–44 | The other chords |
| Second breath, Storm Wall | 18–24 | The lighter part. Most of the bass is gone when the wave rises, and it's back at 38 s |
| From 46 s on, Lantern Tower | 61–69 | Its own end, in one piece |
| The light in the tower (`home`) | from 68 to its last chord | The chord comes 5 s after the finish |
| The kind ending (`lost`) | from 69 to the same chord | Softer and darker. The chord comes after 3 s |

The sea lies under the title and the first half of the run, the storm under the rest. The effects with a note take it from five notes that fit all of the piece, and each cleared row is one step higher while the streak lasts.

The run is one finished recording, so lanterns and streak can't be heard in the music. `audio.js` can do that for a piece that has more layers (`../music.js` says how), and the tests try it with a made-up one.

## The music leads

What comes all the time (feet, moves, warnings, touches, the weather) is texture: together it stays at least 2.5 dB under the music, and 1.5 in the breaths. A hit, a shield, a flare, a streak and a spark stand at least 3 dB over it. No place is more than 1.4 LU from the pier: the tower is the loudest, 1.3 over it. `music.test.mjs` measures all of that in a whole run, and `balance()` in `mix.mjs` gives the numbers.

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

Everything about the piece is in `../music.js`: its recordings, bars and places, the loop of the title, the notes that fit it, and both endings. `audio.js` plays whatever is there. Another piece is another `music.js`, its recordings here, their names in `game.json`, and where it's from in `make.mjs` (`SONG`). `music.test.mjs` then says whether it goes round, lasts long enough, and is as loud as it should be.
