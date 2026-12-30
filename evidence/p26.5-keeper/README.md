# Goalkeeper

Chromium on the local workstation, using synthetic joints and round data. The pictures contain no camera footage. The full round captures below use `c60421b`. The focused review captures use `63181f8`. The current regression results below are for the game at `e5c911d`.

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

The game canvas was replayed through both penalties in solo and doubles, with each 75-second simulation played at 4× speed.

- Solo [crab wind-up](moment-crab-run-up.png), [closing target and growing ball](moment-closing-target.png), [foot save setup](moment-low-roller.png), [save](moment-save.png), [net bulge](moment-net-goal.png), [bird curve](moment-bird-curve.png), [double shot](moment-double-shot.png), [balloon](moment-balloon.png), [catch](moment-catch.png), [ball out after missing pictures](moment-ball-out.png), [pig's gold ball](moment-pig-gold.png), [quick finish](moment-quick-finish.png), and [full time](moment-full-time.png).
- Doubles [staggered shots with a shooter in each goal](moment-two-staggered.png), [seated keeper](moment-two-seated.png), [gold penalty](moment-gold-penalty.png), [the other keeper's penalty](moment-two-last-penalty.png), and [full time](moment-two-full-time.png).

Compared with Crab Freeze's large character reactions and Pier Run's readable approach. Goalkeeper's ball now grows from 9 to 42 stage pixels in radius. Its sand shadow and trail chart the approach, and the warm target aperture closes around the contact spot. The keepers wear gloves throughout the round.

### Camera visibility and mixed doubles

At impact the camera loses both hands. The ball [arrives at the ring](review-ball-at-impact.png), [drifts and shrinks while the game waits](review-ball-drifts.png), and [goes out without a goal](review-occluded-out.png). The contact captions identify a [foot save](review-foot-save.png) and a [header](review-header.png). The drawing stress case has [a catch, a net hit, and two balls flying into the partner’s goal](review-mixed-doubles.png).

## Phone · camera chooser

[320 × 568](phone-choose-320x568.png) · [390 × 844](phone-choose-390x844.png) · [844 × 390](phone-choose-844x390.png)

| Viewport | Overflow | This phone top | Camera button heights |
| --- | ---: | ---: | --- |
| 320 × 568 | 0 px | 277 px | 116 px and 78 px |
| 390 × 844 | 0 px | 401 px | 150 px and 78 px |
| 844 × 390 | 0 px | 204 px | 104 px and 104 px |

The first click on **This phone** opened the camera page. The shared browser journey also went from that page into an active TV round with synthetic landmarks.

## Timing and reach bench

Routine strategy averages use 30 seeded rounds per mode. The aimed seated child had short arms, reactions from 600 to 1,100 ms, an overshooting reach, 6 pictures per second, 500 ms picture age, and up to 10 stage pixels of joint jitter. A separate 6 Hz regression stops a late reach after impact using an arriving picture and a second picture as the hand slows.

| Strategy | Solo points | Doubles points |
| --- | ---: | ---: |
| Standing still | 0 | 2.57 |
| Both arms held up | 5 | 5.03 |
| Strongest fixed reach tested | 8 | 11.57 |
| Continuous two-arm waving | 4.67 | 6.30 |
| Strongest circular or vertical flailing tested | 8.92 | 15.08 |
| Untimed dancing child with a body sway | 11.77 | 22.43 |
| Aiming for each target | 25 | 44 |
| Seated child aiming, with overshoot | 25 | 44 |

The speed sweep used four arm motions, 11 cycle lengths from 500 to 3,500 ms, and 24 seeds per combination and mode. It included 6, 12, and 30 Hz pictures at ages from 125 to 500 ms. The strongest case reached 35.7% of aimed solo play and 34.3% in doubles. Small circles at 3 s averaged at most 8.50 solo and 13.92 in doubles. At 3.5 s they averaged at most 8.46 and 13.67.

A sampled slap that overlaps the ball within 100 ms of impact goes out if the hand never settles. Across 40 phase offsets at each rate:

| Camera rate | Sampled slaps | Neutral outs among sampled slaps | Goals among sampled slaps |
| --- | ---: | ---: | ---: |
| 6 Hz | 20 | 20 | 0 |
| 12 Hz | 40 | 40 | 0 |
| 30 Hz | 40 | 40 | 0 |

At 6 Hz, the other 20 phase offsets put the wrist contact between snapshots. The trial that awarded a save after a calm wind-up was dropped because untimed dancing still averaged 47.1% of aimed solo play and 51.0% in doubles.

A miss can still count after one missing wrist or keeper picture if another clear picture was within 95 ms of impact. Two consecutive missing looks around impact, or no clear look within that window, make it an out. The real-camera replay test counts distinct packets, including those without a keeper, and the canvas test checks that the undecided ball moves and shrinks before the net reacts.

Solo has 18 turns. Doubles has 32 turns, with each keeper taking shots every 4.10–4.35 seconds during ordinary play and a penalty each at the end. A full doubles round with both outlines peaked at **415 bytes per frame**. The targeted mixed doubles regression peaked at **1,288 Canvas calls** at both 130 and 500 ms picture age. Before the fix the 130 ms reproduction reached 1,603 calls. A separate real-table exercise kept a seated keeper playing after their partner left and settled the missing player's shots as neutral outs.

Physical camera accuracy, tracking near the limits of a frame, and TV playback and sound remain field checks.

The regeneration commands write to fresh temporary folders and preserve the captured files above.

```sh
nice -n 5 node --test --test-concurrency=1 games/modules/keeper/{rules,screen}.test.mjs
nice -n 5 node --test games/body/whole.test.mjs
keeper_captures=$(mktemp -d)
nice -n 5 node games/test-body.mjs keeper --out "$keeper_captures/solo"
nice -n 5 node games/test-body.mjs keeper --two --out "$keeper_captures/doubles"
nice -n 5 node games/try/simulate.mjs keeper --games 20 --players 1,2,5,8
nice -n 5 node games/try/simulate.mjs keeper --games 20 --players 1,2,5,8 --set people=two
```
