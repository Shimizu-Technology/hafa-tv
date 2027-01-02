# After a hole in the Wi-Fi the video goes on

On the real TV the video was given up after a second without a new picture, just as it was about to go on. Packets were coming, nothing was missing, and 1.35 to 1.45 s of video lay in the player. Then it was away for 7 s, or for the rest of the run.

## Why

1. **The TV's player needs a second of video before it goes on.** In the measuring runs of p30.2 it was told to begin with 2, 5, 9, 15 or 30 pictures, and it began with about 1,000 ms each time. Whenever it ran dry (`waiting`), `canplay` came 1.08 to 1.25 s later, in five runs of five, while video came all the time. So running dry for a moment costs more than a second, and the limit was 1.0 s. A jump costs the same.
2. **The browser waits longer and longer before it sends again.** After a hole of 1.3 s the next data came 2.9 s after the beginning of the hole: it tries after about 0.4, 1.2 and 2.8 s.
3. **Coming back took a second of even video, then 2, 4 and 8 s** each time it was lost in the same run, however long ago the last time was.
4. **In a hole nobody told the game.** The TV says that its picture stands, but that has to go through the same hole.

## What's different

- The player is told to wait when it has 50 ms left. It never runs dry, and goes on with the next picture.
- What comes too late is shown for half its time, and a picture that stands for missing ones only as long as there's nothing newer. Nothing is jumped over.
- If it runs dry all the same and is one of those that need a second, one picture, the newest, stands for that second, at double speed.
- There's a second line that is ready. The first answer after a hole comes there, and the pictures go on over it, from a whole one.
- The canvas comes after 1.8 s and not after 1.0. The video is back after 0.6 s of even pictures. That only doubles when it's lost again within 10 s.
- The Mac itself notices when it hears nothing from the TV (0.25 s), and tells the rules for as long as it lasts.
- A hole doesn't make the pictures smaller any more. Only a narrow line does.

## Before and after

Two Chromes on this Mac, Lantern Run at 1080p, over a made-up Wi-Fi, to a page with every other turn of the screen and a player that needs a second, like the TV's. The Mac was busy with other work (load 20 to 60), about the same for both. Times in ms from the beginning of the hole.

| Hole | Before: next picture | Before: canvas, video back | After: next picture | After: canvas, video back |
|---:|---|---|---|---|
| 300 | 965 | none | 934 | none |
| 700 | 2,839 | 1,129, 2,832 | 872 | none |
| 1,000 | 3,890 | 1,113, 3,862 | 1,178 | none |
| 1,300 | 7,526 | 1,166, 7,516 | 1,534 | none |
| 1,500 | 5,412 | 941, 5,386 | 1,764 | none |
| 2,500 | the run ended first | 1,138, never | 3,369 | 1,912, 3,361 |
| 3,000 | not run | | 3,784 | 1,926, 3,779 |

In the "after" run with the hole of 300 ms the player had run dry after all, and one picture stood for its second. Three other holes of 200 and 300 ms had the next picture after 445, 448 and 508 ms. Three holes of 700 ms, two seconds apart, and then one of 1,500 left the video where it was.

Without long holes, from the server to the TV's screen, and the longest time without a new picture:

| Line | Before: half, 95 of 100, most | Longest gap | After: half, 95 of 100, most | Longest gap |
|---|---|---:|---|---:|
| clean, load 60 | 270, 755, 1,124 | 900 | 255, 286, 374 | 133 |
| clean at 720p, load 18 to 35 | 228, 244, 263 and 233, 602, 1,217 | 66 and 1,017 | 232, 336, 652 and 246, 312, 492 | 367 and 300 |
| `hops` (90 ms, every 2 s) | 300, 917, 1,116 | 900 | 273, 307, 624 | 500 |
| `holes` (90 and 200 ms, every 0.5 s) | 360, 1,077, 1,176 | 1,000 | 298, 442, 766 | 533 |
| none, a player that needs nothing, a whole run | 232, 283, 482 | 234 | 249, 252, 289 | 100 |

The half is within 20 ms of what it was. In one of the two clean pairs at 720p the old one was more even: the encoder had been held up more in the new one's run (95 of 100 pictures took up to 67 ms and not 30).

## What only the TV can say

Whether its player goes on at once after it was told to wait. It should, because it only looks for its second when it ran dry, but nobody has seen it. So there are three ways, and a demo can choose. Each run takes about 65 s, and [this is how to arm one](../p30.4b/README.md#the-demo-on-the-real-tv).

| | The line between the two `EOF_PLAN` |
|---|---|
| A, as the TV does it by itself | `[{"show":"lantern","seconds":40,"level":9,"holes":[300,700,1000,1500],"player":"wait"}]` |
| B, what the games have now | `[{"show":"lantern","seconds":40,"level":9,"holes":[300,700,1000,1500]}]` |
| C, only if B is no better than A | `[{"show":"lantern","seconds":40,"level":9,"holes":[300,700,1000,1500],"player":"hold"}]` |

The holes come 8, 16, 24 and 32 s into the run. Nothing gets to the TV for so long, then the other line answers first, as after a real hole. What decides is `after` in the lines `gamesShow:lantern:tv:stood:…:silent=…:after=…` with a `silent` above 250 (the hole of 300 ms is mostly too short for such a line): ms from the first packet after the hole to the next picture.

| Here, with the made-up player | `after` | |
|---|---|---|
| A | 675 to 873 | The 1.3 s hole lost the video |
| B | 62 to 72 | |
| C | 68 to 89 | And each time another `tv:stood` of about 530 with `silent=0` |

- **B below about 250 in all of them, and no `tv:lost`:** nothing to do.
- **B like A (`braked=1`, and `after` above 600):** its player wants the second all the same. Run C. If that one is below 250, `way: 'brake'` becomes `way: 'hold'` in `SETTINGS` of `games/stage/show-tv.js`.
- **`dry=1` in most lines of B:** its clock is further ahead than the page sees, and `brake: 50` there has to be more.

`node games/test-show.mjs --out folder --holes 4:300,8:700,13:1500,19:2500 --for 24` makes the numbers above, with `--player wait` or `hold` for the other ways.
