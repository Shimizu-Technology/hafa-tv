# Coconut Bowling

The TV captures are 1280×720. After ten seconds without a roll the [seated swing coach](v3-swing-coach.png) shows the motion beside the lane. The earlier browser runs captured the [pin close-up and running points](v2-pins.png), [full-size camera warning](v2-camera-slow.png) and [three-frame bench scorecard](v2-final-rest.png). A two-bowler browser fixture captured [the seated handoff](v2-ready-stool.png), [the three-second stillness prompt](v2-still-handoff.png), [the saved scorecard after Skip](v2-stopped-card.png) and [named results that include Player 2](v2-named-results.png).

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
| Five-year-old | 0, 0, 0, 3, 4, 4, 46, 43, 53, 65, 22 | 0 | 240/240 | 22 | 7.71 |
| Careful | 0, 0, 0, 0, 0, 0, 17, 40, 24, 64, 95 | 0 | 240/240 | 95 | 8.75 |
| Random aim and swing | 72, 23, 9, 27, 16, 12, 21, 21, 8, 15, 16 | 0 | 168/240 | 16 | 3.66 |

A lift from the hip to the head counts as a throw. Motions that start low and travel up far enough can also release during everyday gestures.

The projected-bowler test uses 3D shoulder and elbow motion, camera perspective, 250 or 500 ms of delay, a dropped picture in ten and recorded tremble. Each cell is the lowest release rate across the two hands, applicable postures and three sets of randomized people and camera positions. The last seed set was held back until the detector passed the first two.

| Motion | 6 fps | 10 fps | 15 fps | 30 fps |
| --- | --- | --- | --- | --- |
| Lunge | 94% | 94% | 100% | 94% |
| Overhead finish | 100% | 100% | 100% | 100% |
| Upright pendulum | 94% | 100% | 100% | 100% |
| Wild child swing | 100% | 100% | 100% | 100% |
| Across the body | 94% | 94% | 100% | 94% |
| Seated, arm hanging | 94% | 100% | 94% | 100% |
| From the thigh | 100% | 100% | 100% | 100% |
| From an armrest | 100% | 100% | 100% | 100% |
| Bent arm | 94% | 94% | 94% | 100% |
| Short arms | 88% | 94% | 94% | 94% |

Per capture rate, none of 160 projected trials with stillness, a hand held up, walking in or out, or a passer-by released a coconut. A separate test at 1.5 times recorded tremble produced zero releases in 80 held-arm trials and 12 minutes of stillness at each rate. At 6 pictures per second and 500 ms late with one picture in ten dropped, 100/100 scripted clear swings released.

Two scripted seated bowlers completed five frames each in 203 seconds with 500 ms late pictures. Six bowlers completed ten frames each on one camera, reaching 817 bytes and 796 drawing calls in the largest sampled frames. Camera tracking in a real room, aiming and pacing with real players, and readability on a physical TV still need a room trial.

## Verification

- All 163 tests passed across Bowling, shared Body and the full browser camera flows, the one-how-to flow, the game shelf and module loading.
- Twenty recorded rounds across Fruit Bat, Bubble Pop, Crab Freeze and Shape Up produced identical frames and outcomes before and after the Body changes.
- All 160 simulated matches finished across rooms with 1, 2, 5 and 8 seats. The two-seat median was 176 seconds.
- The previous three-frame browser bench went from the ready screen to the final scorecard in 51 seconds.
