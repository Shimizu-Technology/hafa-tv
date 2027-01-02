# After a hole in the Wi-Fi the video goes on

On the real TV the video was given up after a second without a new picture, just as it was about to go on. Packets were coming, nothing was missing, and 1.35 to 1.45 s of video lay in the player. Then it was away for 7 s, or for the rest of the run.

## Why

1. **The TV's player needs a second of video before it goes on.** In the measuring runs of p30.2 it was told to begin with 2, 5, 9, 15 or 30 pictures, and it began with about 1,000 ms each time. Whenever it ran dry (`waiting`), `canplay` came 1.08 to 1.25 s later, in five runs of five, while video came all the time. So running dry for a moment costs more than a second, and the limit was 1.0 s. A jump costs the same.
2. **The browser waits longer and longer before it sends again.** After a hole of 1.3 s the next data came 2.9 s after the beginning of the hole: it tries after about 0.4, 1.2 and 2.8 s.
3. **Coming back took a second of even video, then 2, 4 and 8 s** each time it was lost in the same run, however long ago the last time was.
4. **In a hole nobody told the game.** The TV says that its picture stands, but that has to go through the same hole.

## What's different

- After it ran dry, the first picture that comes stands for the second that the player needs, in place of a second of others. It catches up at double speed, so people see that one for about half a second. Nothing is jumped over.
- There's a second line that is ready. The first answer after a hole comes there, and the pictures go on over it, from a whole one.
- The canvas comes after 1.8 s and not after 1.0. The video is back after 0.6 s of even pictures. That only doubles when it's lost again within 10 s.
- The Mac itself notices when it hears nothing from the TV (0.25 s), and tells the rules for as long as it lasts, 10 s at most.
- A hole doesn't make the pictures smaller any more. Only a narrow line does.

## On the real TV

Nine runs of Lantern Run, level 9, at 1080p, some with holes of 300, 700, 1,000 and 1,500 ms. The video was never lost. There were three ways for the player: `brake` told it to wait when it had 50 ms left, so that it never ran dry. `wait` left it alone. `hold` is the one picture for its second. Ms from the server to the screen in each run (half, and 95 of 100):

| | With holes | Without |
|---|---|---|
| `brake` | 300 (584) | 324 (458), 343 (464) |
| `wait` | 178 (328), 183 (326) | 161 (292), 154 (274) |
| `hold` | 169 (303), 174 (310) | 173 (277) |

| | From the first packet after a hole to the next picture | Ran dry with nothing missing |
|---|---|---|
| `brake` | 65, 192, 195, 204 | |
| `wait` | 5 to 74 | 1,398, and twice in that run |
| `hold` | 26 to 51 | 614 |

So it's `hold`. The brake was on 5 to 8 times in every run, also without holes, and cost 120 to 190 ms all the time. It's gone, and so is the choice.

## Before and after

Two Chromes on a Mac, Lantern Run at 1080p, over a made-up Wi-Fi, to a page with every other turn of the screen and a player that needs a second, like the TV's. The load was 20 to 60 before, and 7 to 20 after. Times in ms from the beginning of the hole.

| Hole | Before: next picture | Before: canvas, video back | After: next picture | After: canvas, video back |
|---:|---|---|---|---|
| 300 | 965 | none | 498 | none |
| 700 | 2,839 | 1,129, 2,832 | 900 | none |
| 1,000 | 3,890 | 1,113, 3,862 | 1,155 | none |
| 1,300 | 7,526 | 1,166, 7,516 | 1,515 | none |
| 1,500 | 5,412 | 941, 5,386 | 1,709 | none |
| 2,500 | the run ended first | 1,138, never | on the canvas | 1,944, 3,894 |
| 3,000 | not run | | on the canvas | 1,943, 4,939 |

The next picture stands for another 0.53 to 0.57 s each time. After the hole of 3 s it took longer, because the video had been lost 9 s before as well. Two more runs with the first five holes left the video where it was too.

Without long holes, from the server to the TV's screen, and the longest time without a new picture, both from 4 s after the count-in began:

| Line | Before: half, 95 of 100, most | Longest gap | After: half, 95 of 100, most | Longest gap |
|---|---|---:|---|---:|
| clean | 270, 755, 1,124 | 900 | 236, 238, 239 and 242, 243, 244 | 68 and 67 |
| clean at 720p | 228, 244, 263 and 233, 602, 1,217 | 66 and 1,017 | 219, 220, 231 | 34 |
| `hops` (90 ms, every 2 s) | 300, 917, 1,116 | 900 | 237, 287, 436 | 67 |
| `holes` (90 and 200 ms, every 0.5 s) | 360, 1,077, 1,176 | 1,000 | 283, 650, 952 and 290, 640, 839 | 567 and 567 |

Less load makes some of that difference. When the Mac was busier (load 20) and the encoder was held up, a clean run ran dry four times here too, and had 286, 569, 920.

**No shorter pictures.** What came too late was shown for half its time at first, and a picture that stands for missing ones for less than that. With `hold` this takes away what the player has while it catches up, and it ran dry again. Dry with nothing missing, with that and without: 10 times and once in two runs each with five holes, 12 and 4 times in three clean runs each, 15 and 11 times in two runs each over `holes`. So that's gone as well. The runs on the real TV still had it.

`node games/test-show.mjs --out folder --holes 4:300,8:700,13:1000,18:1300,23:1500 --for 28` makes the numbers above. On the real TV a demo's plan can have holes too: `[{"show":"lantern","seconds":40,"level":9,"holes":[300,700,1000,1500]}]`, and [this is how to arm one](../p30.4b/README.md#the-demo-on-the-real-tv). What counts is `after` in the lines `gamesShow:lantern:tv:stood:…` with a `silent` above 250, and that there's no `tv:lost`.
