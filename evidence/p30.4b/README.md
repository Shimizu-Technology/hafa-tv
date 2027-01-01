# The TV shows the picture of Lantern Run that the Mac draws

`tv-page.mp4` (47 s, no sound) is the whole page of the TV, as Chrome shows it, in a demo with two made-up people. `moments.jpg` has moments of it.

1. The title is the Mac's picture from the start: a still of it until the video comes, then the video. So is the hello, with a small camera picture in the corner.
2. The run begins in the same video.
3. 18 s into it the Mac's Chrome is killed. About a second later the grey scene is there, in the same place of the run, with all lanterns, and the run goes on.
4. After 30 s they run into things on purpose, and the card with the result comes after the fall.

`node games/test-show.mjs --out folder --watch --demo '[{"show":"lantern","seconds":30,"people":2,"kill":18}]'` makes it, and then `--cut`.

## The demo on the real TV

The installed version must have this change. An older one doesn't know the plan, logs `gamesStage:plan:invalid` and runs its measuring. The demo doesn't need `GAMES_STAGE`, but it needs Google Chrome in `/Applications`, and the same firewall rule as the measuring of the Stage.

Write the marker on the Mac that runs the games, one of these plans at a time:

```sh
sudo -u _hafagames /bin/sh -c 'umask 077; set -C; cat > /private/var/db/hafa-games-state/tv-stage.once' <<'EOF_PLAN'
[{"show":"lantern","seconds":60,"people":1,"pace":"standard"}]
EOF_PLAN
```

| For | The line between the two `EOF_PLAN` |
|---|---|
| One person, a whole run | `[{"show":"lantern","seconds":60,"people":1,"pace":"standard"}]` |
| Two people | `[{"show":"lantern","seconds":60,"people":2,"pace":"standard"}]` |
| The stage is killed at 18 s | `[{"show":"lantern","seconds":30,"people":1,"pace":"standard","kill":18}]` |
| 720p, to compare | `[{"show":"lantern","seconds":60,"people":1,"pace":"standard","height":720}]` |
| Short, with a fall | `[{"show":"lantern","seconds":15,"people":1,"pace":"standard"}]` |
| With sound, by day | `[{"show":"lantern","seconds":60,"people":1,"pace":"standard","sound":true}]` |

Then open **Games** on the TV. If the games are still open there, close them first: the demo never takes their place. Don't touch the remote while it runs, because any key opens the games instead. The same goes for the games on the family's page, from the moment you write the marker. In each of these cases the marker is used up.

The photos come back by themselves. The demo asks for them about 80 s after the video was there, and 105 s after the start at the latest. Normally they're there right away. The TV service stops trying after 9 s, so 114 s after the start at the latest. If the photos aren't there by then, press Home. To end it early, press Back, and Back again in the games.

`gamesDemo:busy`, `gamesDemo:cancelled` or `tvFinishSent:demo-broken` in the log say why there was none: the games were open, somebody used the family's page, or something failed before the TV showed the video, or there was none within 20 s. A Mac that hasn't started Chrome for hours needs up to ten of them.

`set -C` refuses to write over a marker that's still there. To take one back: `sudo -u _hafagames rm /private/var/db/hafa-games-state/tv-stage.once`.

### What to read in the log

A whole run with one person in Chrome on this Mac, both browsers at 1080p and the Mac busy (load 40):

```
gamesDemo:start
gamesShow:lantern:start
gamesShow:lantern:ready:painter=2497:ms=5710
gamesShow:lantern:tv:shown
gamesShow:lantern:run:pictures=3513:fps10=600:gap=17:gapMost=17:late=0:draw=1:draw95=2:drawMost=7:feed=17:feed95=30:feedMost=69:cues=23:cue=11:cueMost=18:behind=175:encode=58:encode95=164:encodeMost=327:filled=1443:left=1455
gamesShow:lantern:tv:run:from=0:pictures=2215:fps10=360:gap=19:gap95=63:gapMost=283:delay=347:delay95=483:delayMost=597:dry=12:drops=48:jumps=4:faster=27:turn=17:turn95=17:turnMost=19
gamesDemo:lantern:done:ms=74870:people=1:height=1080:painter=5730:video=7777:told=335:toldMost=400:lost=no:score=4780
tvFinishSent:demo-done
gamesShow:lantern:end:ms=458
```

| Question | Where |
|---|---|
| First picture, and the video on the screen | `painter` and `video` in the last line, ms since the demo began |
| Pictures a second that the TV noticed | `tv:run`, `fps10`: 360 is 36 |
| From the server to the glass, half / 95 of 100 / longest | `tv:run`, `delay`, `delay95`, `delayMost`. What the screen itself adds isn't in it |
| Waits, drops, catching up | `tv:run`, `dry`, `drops` and `jumps`, `faster` |
| Encoding and drawing, half / 95 of 100 | `run`, `encode`, `encode95` and `draw`, `draw95` |
| Encoder too slow | `run`, `filled` and `left` go up. On a Mac with nothing else to do they should be near 0. `full` is the line to the TV, not the encoder: [evidence/p30.6](../p30.6/README.md) |
| Did it really stutter | `tv:run`, `played10`, `stops` and `stopMost`. See below |
| Where the time until the video goes | `tv:start` |
| From a frame until it's drawn | `run`, `feed` |
| Delay told to the rules | `told`, `toldMost` in the last line |
| Is the page of the TV itself slow | `tv:run`, `turn95` and `turnMost`. 17 is every turn of the screen |
| Did the canvas take over, and why | `lost` and `lostAt` in the last line: `still` (the video stood), `gone` (its line ended), `none` (it didn't come evenly in time). `backAt` is when the video was there again, or `never`. `tv:lost` has the reason |

**Stutter, or only a page that doesn't notice?** `pictures`, `fps10` and `gap` are what the TV's page notices. It looks where the video's clock stands, once in each of its own turns. This TV makes 30 turns a second, so it can't notice more than about that, and if its player moves the clock in steps, it notices fewer still. So a low `fps10` alone says nothing. The video is smooth when

- `played10` is close to what was sent: (`pictures` - `left` - `full`) of the Mac's `run` line, over the seconds of the run, times 10
- `stops` is 0, and so are `dry`, `drops` and `jumps`

The player may count in steps of a second, which is nothing over a whole run. If `played10` is 0, this TV doesn't count at all, and then only `stops` is left.

Good on the TV is `lost=no`, `delay95` below 400 and `dry` near 0. The rules are never told more than 400 ms, so from there on people are judged by what they haven't seen yet.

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

The encoder is the slow part here: it runs on the processor, which others were using. On the TV itself, with the Mac that will really draw, the stream alone was measured before at 212 to 250 ms (720p) and 290 ms (1080p), without a stop.

## Why it ran dry after "go"

These runs ran dry once or twice in the first seconds after "go". The drawing wasn't the reason: it stayed at 60 a second. When everything starts to move, a picture costs the encoder about twice as much, and then it was behind. Each hole was filled by encoding the same picture two or three times more, which put it further behind. Now one picture simply stays longer, and no more than three are on their way through the encoder. And because the video runs from the title on, the TV's player and the encoder are long at work when "go" comes.

At 1080p on the busy Mac (load 90 to 130), before and after:

| | Before | After |
|---|---|---|
| Server to TV, half / 95 of 100 | 535 / 988 ms | 374 / 421 ms |
| Ran dry in a run | 14 times | 4 or 5 times |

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

Since p30.6 the video also comes back in the middle of a run, once it has been coming evenly for a second.

The films (`.mp4`) named here are too big for main. They are in the same folder at commit `085e2c9`, on the branch `feature/p30.4c-demo-films`.
