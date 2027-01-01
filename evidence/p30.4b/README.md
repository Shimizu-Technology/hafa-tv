# The TV shows the picture of Lantern Run that the Mac draws

`tv-page.mp4` (61 s, no sound) is the whole page of the TV, as Chrome shows it: the real server, the signed TV page, a pretend camera and a made-up person. `moments.jpg` has twelve moments of it.

1. Under the title the video already runs, hidden. The camera and the hello look as before.
2. At the first step of 3-2-1 the video takes the place of the grey scene.
3. The first run is lost by standing still. The card with the result comes after the fall has been seen. Arms up, and the next run is in the same video.
4. 18 s into that run the Mac's Chrome is killed. 1.1 s later the grey scene is there, in the same place of the run, and the run goes on with all three lanterns.

`node games/test-show.mjs --out folder --journey --kill 18 --for 28 --watch` makes it, and then `--cut`.

## How long a picture takes

Both browsers were on one Mac, 30 or 40 s of a run each, once while it was fairly calm (load 25) and once while it was busy with a lot of other work (load 100 to 250). Measured by the clock of that one Mac: from the server making a frame until the picture with that moment is the video's current one. What a screen adds after that isn't in it.

| | 720p, calm | 1080p, calm | 720p, busy | 1080p, busy |
|---|---|---|---|---|
| Server to TV, half of them | 228 ms | 240 ms | 264 ms | 281 ms |
| 95 of 100 | 278 ms | 441 ms | 394 ms | 582 ms |
| Longest | 335 ms | 608 ms | 568 ms | 922 ms |
| From the finished picture on, half of them | 191 ms | 203 ms | 227 ms | 246 ms |
| Encoding one picture, half / 95 of 100 | 14 / 24 ms | 21 / 89 ms | 15 / 104 ms | 23 / 200 ms |
| New pictures a second that the TV's page noticed | 57 | 41 | 55 | 42 |
| Longest time without a new one | 116 ms | 350 ms | 284 ms | 617 ms |

The encoder is the slow part here: it runs on the processor, which others were using. In each of these runs the video ran dry once or twice in the first seconds after "go", and was then 200 to 300 ms behind for some seconds instead of 150. On the TV itself, with the Mac that will really draw, the stream alone was measured before at 212 to 250 ms (720p) and 290 ms (1080p), without a stop.

## Is it fair?

The TV says how late its picture is, and the rules judge what people do by what they saw. Eighteen runs each, by made-up people who react to the delayed picture (`games/modules/lantern/video.test.mjs`):

| Delay | Gates cleared |
|---|---|
| 0 ms | 87.7 % |
| 150 ms | 88.0 % |
| 250 ms | 88.0 % |
| 300 ms | 88.0 % |
| 250 ms, and the rules aren't told | 63.8 % |

Standing still loses with every delay.

## When its Chrome is killed

| | Last picture | Grey scene | Lanterns lost for it |
|---|---|---|---|
| One person, second run | after 135 ms | after 1178 ms | none |
| Two people | after 276 ms | after 1295 ms | none |

## Not shown here

- The real TV. That nothing stutters there while the page follows the video, and how it looks when the picture changes, has to be seen on it.
- The words at the bottom ("OK Next round") come with the room's state, so they're there about a quarter of a second before the fall is seen.
- After a standstill of a second or more, the video comes back with the next run and not before.
