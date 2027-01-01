# The video stays on a Wi-Fi with holes

On the real TV the video of Lantern Run was lost in the middle of a run, three times out of three, also when the Wi-Fi had plenty of room. Here is why, what changed, and how to see both without a TV.

## Why it was lost

Every picture is made from the one before it. Three things turned one short hole into many:

1. **The line said no after the encoder.** When more than 256 KB waited, an encoded picture was thrown away. Nothing can be built on a picture the TV never got, so the next one had to be a whole one, about four times as big. The line was still full, so that one was refused too, and so on, round and round.
2. **What was thrown away was missing in the video's time.** Each refused picture took 17 ms from what the TV had in hand, and that is only 150 ms. Once it's gone, the player stops until it has enough again.
3. **A lost packet was given up after two tries.** That also took a whole picture, and a jump over the hole. Chrome says when its player stands at such a hole. Whether the TV's player does isn't known: its log counted none (`dry=0`) and lost the video a second later.

Once it was lost, it stayed away until the next run.

## What changed

- **The line says no before the encoder.** When the oldest bytes have waited for more than 200 ms, a new picture isn't encoded at all. That breaks nothing, and the next one stands for its time too.
- **What was encoded arrives.** The line sends it until it's there, and the player waits up to a second for a missing piece, instead of 40 ms.
- **Whole pictures are rare.** One every 5 s instead of every second, so the line has no peak each second.
- **The pictures fit the line.** If it was busy for more than a third of a second, the next second has 30 % less, down to 4 Mbit/s at 1080p and 2.5 at 720p. After 8 good seconds it's 20 % more. This takes no whole picture.
- **After it ran dry it goes on sooner**, with 80 ms in hand.
- **It comes back in the same run** after it was lost, once it has been coming evenly for a second. Each time after that it takes twice as long, up to 8 s.
- **The first delay of a run is right.** What was held back until the picture was there counted as new when it was let go, so the TV told the rules 0 ms in the count-in.

## Before and after

Both browsers are on one Mac, with a made-up Wi-Fi between them (`games/test-line.mjs`), and a page on the TV's side that turns 30 times a second and isn't told of each picture, like the real one. Whole runs of 60 s at 1080p, one after the other, on a Mac with a load of 10 to 30. The delay is from the server to the glass.

| The line | | Delay, half / 95 of 100 / longest | Longest stop | Stops over 100 ms | Lost |
|---|---|---|---|---|---|
| `holes`: 90 ms every half second, 200 ms every 5 s, 1 % loss, 12 Mbit/s | before | 429 / 664 / 1279 ms | 806 ms | 37 | no |
| | after | 313 / 396 / 598 ms | 176 ms | 3 | no |
| | after, second run | 294 / 313 / 363 ms | 127 ms | 6 | no |
| | after, 720p | 286 / 315 / 355 ms | 127 ms | 1 | no |
| `worse`: the same at 8 Mbit/s | before | 526 / 860 / 1410 ms | 987 ms | 50 | **yes, and it stayed away** |
| | after | 303 / 368 / 453 ms | 132 ms | 4 | no |
| `hops`: 90 ms every 2 s, as measured on a real one | before | 253 / 403 / 453 ms | 141 ms | 3 | no |
| | after | 242 / 293 / 334 ms | 56 ms | 0 | no |
| `gone`: like `hops`, and all that is in a hole is lost | before | 295 / 409 / 694 ms | 406 ms | 7 | **in one of two runs** |
| | after | 285 / 351 / 587 ms | 294 ms | 13 | no |
| `clean`, 30 s | after | 233 / 236 / 237 ms | 68 ms without a new picture | | no |

`clean` before was 240 / 408 / 573 ms in 20 s of a run.

**`gone` isn't good yet.** When everything on its way is lost, the sender hears nothing and only tries again by itself after 250 to 500 ms. That's in the browser's own line, and nothing here can make it shorter.

With the Wi-Fi away for two whole seconds (`--away 5`), the canvas takes over after one, and the video is back a few seconds later. Before, it stayed away for the rest of the run.

## To see it again

```sh
node games/test-show.mjs --out folder --line holes     # or hops, worse, gone, narrow, clean
node games/test-show.mjs --out folder --away 5
```

One at a time: two at once take the processor from each other's encoder. For the numbers of the old version, copy `games/test-show.mjs` and `games/test-line.mjs` into a checkout of `c589dad` and run them there.

## What the log says next time

| Question | Where |
|---|---|
| Did the line refuse pictures, and did that go round in circles | `run`: `full`, `fullMost` in a row. `refused` and `keyWaits` should be 0 |
| How long did pictures wait for the line | `run`: `queue95`, `queueMost` in ms |
| How small did they get | `run`: `rate`, the smallest in kbit/s |
| Were pieces lost for good | `tv:run`: `givenUp`, and `missingMost` is the longest wait for one |
| Did the TV ask for whole pictures | `asked` on both sides |
| Why did it take the video away | `tv:lost:rule=`: `picture` (no new one), `moment` (new ones that all show the same) or `line` (it ended) |
| Did anything still arrive then | `tv:lost`: `packet` and `whole`, ms since the last. Small: the player stood. As big as `picture`: nothing came |
| What did the player have in hand | `tv:lost`: `reserve` in ms, and `paused=1` while it was told to fill up |
| Did it come back | `backAt` in the demo's last line |

## Not shown here

- The real TV and the Mac that draws for it. That its player stood at a hole without saying so is a guess from its log: pieces are hardly ever given up now, so there should be no holes, and if it happens all the same, `tv:lost` says so.
- `played10=1735` in that log is most likely the TV counting all pictures since the title at once, and not a player that races.
