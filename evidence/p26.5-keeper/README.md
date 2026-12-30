# Goalkeeper

Chromium on the local workstation, using synthetic joints and round data. The pictures contain no camera footage. Game revision `0ca7e2d`.

## TV · 1280 × 720

| Step | One keeper | Two keepers |
| --- | --- | --- |
| Ready and demonstration | [One](one-1-ready.png) | [Two](two-1-ready.png) |
| Pick the camera | [One](one-2-camera.png) | [Two](two-2-camera.png) |
| Find your place | [One](one-3-meet.png) | [Two](two-3-meet.png) |
| Countdown | [One](one-4-count.png) | [Two](two-4-count.png) |
| Play | [Save](one-5-play.png) · [Run-up](one-6-play.png) | [Save](two-5-play.png) · [Run-up](two-6-play.png) |
| Interrupted pictures | [One](one-7-still.png) | [Two](two-7-still.png) |
| Play resumes | [One](one-8-play.png) | [Two](two-8-play.png) |
| Round score and rest | [One](one-9-rest.png) | [Two](two-9-rest.png) |

The game canvas was also replayed from kickoff to full time. [Crab run-up](moment-crab-run-up.png), [foot save setup](moment-low-roller.png), [save](moment-save.png), [net bulge](moment-net-goal.png), [bird curve](moment-bird-curve.png), [double shot](moment-double-shot.png), [balloon](moment-balloon.png), [catch](moment-catch.png), [ball out after missing pictures](moment-ball-out.png), [pig's gold ball](moment-pig-gold.png), [gold penalty](moment-gold-penalty.png), and [full time](moment-full-time.png).

Reviewed alongside Crab Freeze and Pier Run. On the two-keeper view, the score board covered a high target and part of the low-roller label. Both now have reserved space. The replay also prompted a chair for upper-body outlines and a change in draw order so the incoming ball sits behind a keeper until it reaches the goal.

## Phone · camera chooser

[320 × 568](phone-choose-320x568.png) · [390 × 844](phone-choose-390x844.png) · [844 × 390](phone-choose-844x390.png)

| Viewport | Overflow | This phone top | Camera button heights |
| --- | ---: | ---: | --- |
| 320 × 568 | 0 px | 277 px | 116 px and 78 px |
| 390 × 844 | 0 px | 401 px | 150 px and 78 px |
| 844 × 390 | 0 px | 204 px | 104 px and 104 px |

The first click on **This phone** opened the camera page. The shared browser journey also went from that page into an active TV round with synthetic landmarks.

## Timing and reach bench

Averages from 30 seeded rounds per pose. The seated child used short arms, a 740 ms reaction, 6 pictures per second, 500 ms picture age, and up to 10 stage pixels of synthetic joint jitter.

| Pose | Points | Saves |
| --- | ---: | ---: |
| Standing still | 0 | 0 |
| Both arms held up | 5 | 3 |
| Continuous two-arm waving | 8.63 | 6.43 |
| Aiming for each target | 21 | 16 |
| Seated child, aiming for each target | 21 | 16 |

The real-table bench peaked at 315 bytes per frame and 1,277 Canvas calls. The synthetic replay had 12 saves, including one catch, three goals, and one neutral ball out. Physical camera accuracy, tracking near the limits of a frame, and TV playback and sound remain field checks.

```sh
nice -n 5 node --test games/modules/keeper/rules.test.mjs
nice -n 5 node --test --test-name-pattern='keeper:' games/body/whole.test.mjs
nice -n 5 node games/test-body.mjs keeper --out evidence/p26.5-keeper
nice -n 5 node games/test-body.mjs keeper --two --out evidence/p26.5-keeper
nice -n 5 node games/try/simulate.mjs keeper --games 20 --players 1,2,5,8
nice -n 5 node games/try/simulate.mjs keeper --games 20 --players 1,2,5,8 --set people=two
```
