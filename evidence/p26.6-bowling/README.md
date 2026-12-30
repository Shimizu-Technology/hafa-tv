# Coconut Bowling

The TV captures are 1280×720. The latest build shows the [pin close-up and running points](v2-pins.png), [full-size camera warning](v2-camera-slow.png) and [three-frame bench scorecard](v2-final-rest.png). A two-bowler browser fixture captured [the seated handoff](v2-ready-stool.png), [the three-second stillness prompt](v2-still-handoff.png), [the saved scorecard after Skip](v2-stopped-card.png) and [named results that include Player 2](v2-named-results.png).

The earlier match sequences show the full five-frame flow. The longest supported name length is shown by Alexandria W. Player 2 has no room seat. Names, room codes and camera joints came from a local fixture. Browser captures covered complete five-frame solo and two-bowler matches, including a bowler leaving the frame, recovery and the next handoff.

| What happens | Two bowlers | Solo bowler |
| --- | --- | --- |
| Learn the swing | [Ready](01-ready.png) | [Ready](solo-01-ready.png) |
| Place the camera | [Camera](02-camera.png) | [Camera](solo-02-camera.png) |
| Find the lane and count down | [Meet](03-meet.png), [countdown](04-count.png) | [Meet](solo-03-meet.png), [countdown](solo-04-count.png) |
| Step up, hold still and swing | [First turn](05-next.png), [hold still](05b-settle.png), [coconut in hand](06-swing.png), [handoff](11-handoff.png) | [Hold still](solo-05b-settle.png), [coconut in hand](solo-06-swing.png) |
| Watch the coconut and the pins | [Release](07-roll.png), [pin close-up](08-tumble.png), [strike](09-strike.png), [spare](10-spare.png) | [Release](solo-07-roll.png), [pin close-up](solo-08-tumble.png), [strike](solo-09-strike.png), [spare](solo-10-spare.png) |
| Recover and finish | [Camera gap](14-paused.png), [final rest](15-rest.png), [scorecard](13-card.png), [results](16-results.png) | [Scorecard](solo-13-card.png), [final rest](solo-15-rest.png), [results](solo-16-results.png) |

Phone camera setup [320×568](phone-320x568-camera.png), [390×844](phone-390x844-camera.png), [844×390](phone-844x390-camera.png). Horizontal overflow was 0 px at all three sizes. The camera button heights were 116, 150 and 104 px. [Phone results at 390×844](phone-390x844-results.png). The camera pipeline test used a synthetic camera image and model on the [camera page](bowling-phone.png) and drew its moving outline on the [TV](bowling-tv.png).

## Swing measurements

Each profile used 240 scripted first rolls on a full rack. Capture rates were 6, 15 and 30 pictures per second with 100, 250 or 500 ms of delay. The synthetic five-year-old profile used short, seated poses with small camera-scale joints and tremble. The pin counts cover released rolls.

| Profile | Counts for 0 through 10 pins | Attempts without release | Hits | Strikes | Mean pins per attempt |
| --- | --- | --- | --- | --- | --- |
| Five-year-old | 0, 0, 0, 5, 9, 6, 45, 35, 53, 67, 10 | 10 | 230/240 | 10 | 7.18 |
| Careful | 0, 0, 0, 0, 0, 0, 14, 39, 22, 62, 103 | 0 | 240/240 | 103 | 8.84 |
| Random aim and swing | 39, 23, 8, 16, 11, 7, 20, 16, 12, 9, 7 | 72 | 129/240 | 7 | 2.69 |

The 39 random zero-pin releases and 72 attempts without release are both included in the mean.

The clear-swing test used recorded camera tremble. The accidental-release test used 1.5 times that tremble with scratching, pointing, waving, reaching with the other hand and clapping. The separate stillness test lasted 12 simulated minutes at each capture rate.

| Pictures per second | Clear releases | Accidental releases | Releases while still |
| --- | --- | --- | --- |
| 6 | 100/100 | 0/200 | 0 |
| 10 | 99/100 | 0/200 | 0 |
| 15 | 100/100 | 0/200 | 0 |
| 30 | 100/100 | 0/200 | 0 |

At 6 pictures per second and 500 ms late with one picture in ten dropped, 100/100 clear swings released the coconut. Two scripted seated bowlers completed five frames each in 225 seconds with 500 ms late pictures. Six bowlers completed ten frames each on one camera, reaching 811 bytes and 747 drawing calls in the largest sampled frames. Real camera tracking, room lighting, aiming in person and readability at a distance still need a room trial.

## Verification

- 17 bowling rules tests and 63 Body and one-how-to tests passed, including the browser camera flows for Bowling and Splat!
- Twenty recorded rounds across Fruit Bat, Bubble Pop, Crab Freeze and Shape Up produced identical frames and outcomes before and after the Body changes.
- All 160 simulated matches finished across rooms with 1, 2, 5 and 8 seats. The two-seat median was 191 seconds.
- The three-frame browser bench went from the ready screen to the final scorecard in 51 seconds.
