# The music and sound of Lantern Run

| File | What it is |
| --- | --- |
| `score.mjs` | The music, as notes: who plays what, when, and how loud |
| `play.mjs` | The band: plays those notes on recordings of real instruments |
| `effects.mjs` | The effects, each as the recordings it is made of |
| `make.mjs` | Makes the `.m4a` files here, and the table of effects in `../audio.js` |
| `dsp.mjs` | Filters, room, loudness |
| `check.mjs` | How loud each place is, in which layers |
| `mix.mjs` | What a whole run sounds like, as a file. It never plays anything |
| `samples.json`, `SOURCES.md` | Every recording: its address, checksum and licence. All are CC0 |
| `../audio.js` | Plays it all on the TV |

To make it again: `make.mjs fetch <folder>`, then `make.mjs all <folder>`. The packs of OpenGameArt and FreePats are unpacked by hand, and `fetch` says what goes where. It needs ffmpeg. The files here were encoded with Apple's AAC (`aac_at`); elsewhere ffmpeg's own is used.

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

The run is four recordings that play together: `core` always, `lead` has the tune, `warm` (strings, horns) gets less with each lantern that is lost, and `glow` (harp, bells) comes with a streak of 3 and again with 6. The effects with a note take it from five notes that fit every chord of the place, and each cleared row is one step higher while the streak lasts.

## The music leads

What comes all the time (feet, moves, warnings, touches, the weather) is texture: together it stays at least 2.5 dB under the music, and 1.5 in the breaths. A hit, a shield, a flare, a streak and a spark stand at least 3 dB over it. No place is more than 1 LU from the pier. `sound.test.mjs` measures all of that in a whole run, and `balance()` in `mix.mjs` gives the numbers.

## How it plays

`audio.js` follows the clock of the course, four times a second, and corrects what is off by running half a percent faster or slower. A file that comes late joins in where the others are. When the pictures of the run stop for 180 ms the music stops too, and it goes on where the course is. If the last thing before that was somebody's last lantern, it was the end, and the "nearly" comes. With the sound off it still keeps count of lanterns and streak. Each file begins with a click that nobody hears, so that the silence a codec adds doesn't matter. The files are decoded at 24 kHz and 32 kHz, which keeps them under 40 MB.
