# p30.5: four directions for the music of Lantern Run

Four films of 34 s with the same pictures and the same effects. Only the music differs.

**D was chosen**, and the game plays it: `games/modules/lantern/sound/README.md`, "The piece". The rest of this page is as it was written before that, when the game played A.

The films (`.mp4`) are too big for main. They are in the same folder at commit `5f1c90e`, on the branch `feature/p30.5-sound-films`.

The tracks were found and cut by measurement: beats, keys, loudness, spectrograms, and two models that describe recordings. What is said here about character is a description to check, not a verdict.

| Film | Direction | Music |
| --- | --- | --- |
| `A.mp4` | What the game played then, for comparison | The second version of our own tune |
| `B.mp4` | Warm and groovy: drums, bass, guitar, saxophone and brass | "Groovy Dadness", John Bartmann |
| `C.mp4` | Big adventure: a real symphony orchestra | Mendelssohn, *Italian* and *Scottish* Symphonies, Musopen Symphony |
| `D.mp4` | Playful and modern: whistling over a beatbox | "Beatboxin' Whistlin' And Clickin'", John Bartmann |

Each film: title 0–4 s, pier 4–12, storm 12–20, tower 20–26, and the ending from 26.

Use headphones or the TV. A phone's own speaker swallows bass, and B and D have more of it: without everything below 200 Hz, B is 3 dB and D is 4 dB quieter than A, and C is as loud.

## Which one I would choose

**D.** It has a short melody that comes back, its composer describes the album as music for children, games and the beach, and it is the easiest to build in. It runs at 120 beats a minute, as our course does, so the grove, the storm and the tower can all begin on a bar line without changing the recording. A lighter part gives the storm a shape: most of the bass leaves when the wave rises and comes back four seconds later. It also has an ending of its own, which comes five seconds after the lantern is delivered.

**B** is my second choice, if whistling gets tiresome when a family runs ten times in a row. That is the main risk of D, and only ears can tell. **C** is the grandest, and the furthest from a cosy game.

## The three new ones

Sizes are for AAC at 96 kbit/s in stereo. The seven music files of the game are 2.1 MB together today, in mono. B, C or D would replace them.

### B: warm and groovy

- **Why it fits.** The band plays a strong theme in D major for the pier, a sparser part in D minor for the storm, and has a real last chord.
- **Cutting and looping.** 96 beats a minute, steady. The theme comes twice, in bars 1–8 and 17–24, so 20 s of it can be tried as the loop for the title. A bar is 2.5 s and our places don't fall on that, so each change needs a cut on a beat. In the film the recording runs 1.6 % faster to make that work.
- **Size.** 1.3 MB for the whole track of 105 s.
- **Building it in.** Medium. Cut the 61.5 s of the run, a title loop, and an ending for a delivered and for a lost lantern.

### C: big adventure

- **Why it fits.** One composer for the whole story: the bright opening of the *Italian* in A major for the title and the pier, the storm of the *Scottish* in A minor for the wave, and its A major finale for the tower. Its last chords begin as the lantern arrives.
- **Cutting and looping.** It can be cut to the four places, as the film shows. It doesn't loop by itself, and an orchestra keeps no fixed beat, so every join is made by hand. Loud and soft lie far apart and had to be evened out.
- **Size.** About 1.1 MB for 90 s of excerpts.
- **Building it in.** The most work of the three: the run needs about six excerpts that lead into each other, and the title needs a loop that hides its seam.

### D: playful and modern

- **Why it fits.** See above.
- **Cutting and looping.** 120 beats a minute, in parts of four bars, which is 8 s each. Those parts can be put in another order on their bar lines, and the title can loop over one or two of them.
- **Size.** 1.7 MB for the whole track of 144 s, about 1.1 MB for what the run, the title and the ending need.
- **Building it in.** The least work of the three.

### What any of them costs

- **The lanterns and the streak lose their own instruments.** Today the music is four layers, and two of them come and go with lanterns and streak. A finished recording can't be taken apart like that. Instead the whole track could get duller when a lantern goes out and brighter in a streak, or a shaker could join in.
- **The notes of the effects must follow the key.** Sparks, streaks and medals play notes. In these films they already do. In `audio.js` it is one small table of notes for each track.
- **The ending for a lost lantern** must be made from the same recording. It isn't in these films.
- The rest stays: following the clock of the course, making room for big cues, pause, mute and title.

## What was measured

Loudness in LUFS, measured by ffmpeg. The music was matched place by place, both stereo channels counted. Peak and longest gap were read from the finished films.

| | A | B | C | D |
| --- | --- | --- | --- | --- |
| Music, whole film | -19.2 | -19.2 | -19.2 | -19.2 |
| Title, pier, storm, tower, ending | -19.1, -18.9, -19.0, -19.2, -20.0 | -19.3, -18.8, -19.0, -19.2, -20.0 | -19.2, -18.9, -19.1, -19.1, -20.1 | -19.2, -18.9, -19.0, -19.1, -20.0 |
| Effects | -20.0 | -20.2 | -19.8 | -19.9 |
| All together | -17.2 | -17.4 | -17.3 | -17.3 |
| Highest peak, dBFS | -2.9 | -2.2 | -1.9 | -2.2 |
| Longest gap under -50 dB | 0.02 s | none | 0.02 s | none |
| Size | 7.3 MB | 7.3 MB | 7.3 MB | 7.3 MB |

- **Clean cuts.** At the three cuts no film has a step in the wave that stands out from the music around it. The sharpest one in every film is a crackle of the fireworks at 33.1 s.
- **Same pictures.** The video in all four files is identical, bit for bit: H.264, 1280 × 720, 30 pictures a second.
- **Same effects.** The same cues at the same level. In B, C and D their notes were moved into the key of the music, which accounts for the 0.2 LU either way.
- **Music alone isn't silent, but thin in places.** C has rests of about a second between its last chords, and B and D end at about 31 s. Fireworks and bells fill those.

## How the films were made

The pictures are new, from the same run as `../whole.mp4`, filmed with `games/modules/lantern/look/shoot.mjs`: the title for 4 s, then seconds 0–8, 34–42 and 54–68 of the run. They were filmed at `22c8a91`. Later commits look the same in this run, but leave out three soft scraping sounds (at 7.8, 22.6 and 23.9 s here), which all four films still have. Sea and storm lie under the music as loud as in the game, and the music makes room for the wave, the flare and the shield as it does there.

Where the music comes from in each recording. The times are those of the original file, in seconds:

| Film | Title and pier | Storm | Tower and ending |
| --- | --- | --- | --- |
| B | 36.2–48.4, the theme begins at 40.3 with the pier | 70.3–78.4 | 90.3 to its end |
| C | *Italian* I: 0.2–4.2, then 40.4–48.4 | *Scottish* I: 735.3–743.3 | *Scottish* IV: 665.2–679.2 |
| D | 12.5–24.5, the bass comes in at 16.5 with the pier | 36.5–44.5 | 128.5 to its end |

Where it all comes from, with licences: [`SOURCES.md`](SOURCES.md).
