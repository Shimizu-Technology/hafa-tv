# Film D, ready to be the music of Lantern Run

Not in the game. No server loads this folder and nothing installs it. If D is chosen:

    node games/modules/lantern/sound/piece.mjs evidence/p30.5/music-D

Then take away `sound/score.test.mjs`, which is about our own tune, and run the other tests in `sound/`.

**Nobody has heard these cuts yet**, only film D. They were made and checked by numbers.

| File | What it is | Bars of the recording |
| --- | --- | --- |
| `title.m4a` | 16 s that go round | 1–8, the part without a bass |
| `run.m4a` | The 61.6 s of a run | pier 9–16, grove 37–44, second breath and storm 18–24, from 46 s on 61–69 |
| `home.m4a` | The light in the tower | from 68 to its last chord, 5 s after the finish, as in the film |
| `lost.m4a` | The kind ending | from 69 to the same chord, softer and darker, 3 s after it begins |

- The pier, the storm up to 42 s, and everything from 54 s on are the parts of the film. Grove, breaths, climb, title loop and kind ending are new.
- Every place of the course begins on a bar. In the storm most of the bass is gone when the wave rises, and is back at 38 s.
- It weighs 1.0 MB and replaces 2.1 MB. Stereo, 32 kHz.
- In a whole run the music lies between -18.6 and -20.9 LUFS in every place, at least 2.5 dB over the small effects, as ours does. The tower is 1.3 LU louder than the pier with everything in it.
- Lanterns and streak can't be heard in it, because it's one finished recording.

`cut.mjs` makes them again from the MP3 in [`../choices/SOURCES.md`](../choices/SOURCES.md): "Beatboxin' Whistlin' And Clickin'", John Bartmann, CC0 1.0. The sea and the storm under it are our own, from the recordings in `games/modules/lantern/sound/SOURCES.md`.
