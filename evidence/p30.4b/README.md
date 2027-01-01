# The TV shows the picture of Lantern Run that the Mac draws

`tv-page.mp4` (61 s, no sound) is the whole page of the TV, as Chrome shows it: the real server, the signed TV page, a pretend camera and a made-up person. `moments.jpg` has twelve moments of it.

1. Under the title the video already runs, hidden. The camera and the hello look as before.
2. At the first step of 3-2-1 the video takes the place of the grey scene.
3. The first run is lost by standing still. The card with the result comes after the fall has been seen. Arms up, and the next run is in the same video.
4. 18 s into that run the Mac's Chrome is killed. 1.1 s later the grey scene is there, in the same place of the run, and the run goes on with all three lanterns.

`node games/test-show.mjs --out folder --journey --kill 18 --for 28 --watch` makes it, and then `--cut`.

## How long a picture takes

Both browsers were on one Mac that was busy with a lot of other work (load 100 to 250), for 40 s of a run each. Measured by the clock of that one Mac: from the server making a frame until the picture with that moment is the video's current one. What a screen adds after that isn't in it.

| | 1080p | 720p |
|---|---|---|
| Server to TV, half / 95 of 100 / longest | 281 / 582 / 922 ms | 264 / 394 / 568 ms |
| Of that, from the finished picture on, half / 95 of 100 | 246 / 546 ms | 227 / 344 ms |
| Encoding one picture, half / 95 of 100 | 23 / 200 ms | 15 / 104 ms |
| New pictures a second on the TV | 42 | 55 |
| Longest time without a new picture | 617 ms | 284 ms |

The encoder is the slow part here: it runs on the processor, which others were using. On the TV itself, with the Mac that will really draw, the stream alone was measured before at 212 to 250 ms (720p) and 290 ms (1080p), without a stop.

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
