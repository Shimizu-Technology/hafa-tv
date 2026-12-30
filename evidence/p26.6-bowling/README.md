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
| Five-year-old | 0, 0, 0, 2, 5, 7, 41, 37, 47, 71, 30 | 0 | 240/240 | 30 | 7.84 |
| Careful | 0, 0, 0, 0, 0, 0, 17, 31, 25, 63, 104 | 0 | 240/240 | 104 | 8.86 |
| Random aim and swing | 77, 31, 5, 24, 6, 8, 31, 15, 14, 17, 12 | 0 | 163/240 | 12 | 3.55 |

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

Two scripted seated bowlers completed five frames each in 247 seconds with 500 ms late pictures. Six bowlers completed ten frames each on one camera, reaching 815 bytes and 737 drawing calls in the largest sampled frames. Camera tracking in a real room, aiming and pacing with real players, and readability on a physical TV still need a room trial.

## Wind-up measurements

The test covers backswings of 30°, 45°, 60° and 75° over 400, 700 and 1,000 ms. Each combination has 48 attempts per frame rate and hold condition, split equally between hands and postures. The held cases pause for a randomized 300–800 ms before moving forward. Each row summarizes the 12 angle and duration combinations. Delay is measured in capture time from the start of forward motion, among releases that occurred after it.

| Pictures per second | Unheld releases per 48 | Most early unheld per 48 | Unheld median delay | Held releases per 48 | Most early held per 48 | Held median delay |
| --- | --- | --- | --- | --- | --- | --- |
| 6 | 41–48 | 1 | 522–643 ms | 43–48 | 5 | 523–644 ms |
| 10 | 44–48 | 0 | 489–578 ms | 45–48 | 8 | 488–586 ms |
| 15 | 47–48 | 4 | 468–551 ms | 48 | 10 | 447–565 ms |
| 30 | 48 | 3 | 465–539 ms | 48 | 9 | 415–544 ms |

A low rise can wait for a dip and a second rise. The second rise supplies the release speed and direction. A high follow-through can release immediately. If the arm lowers and there is no second rise, the first motion can still release after about half a second. A slow, deep wind-up held behind the body can still trigger a roll. The front-facing camera sometimes sees the same silhouette as a completed short swing, so holding a wind-up for a second is unreliable.

## Verification

- All 83 Bowling and shared Body tests passed, including the browser camera flows. The projected rates above matched the previous head when both detectors ran with the same camera fixture.
- Twenty recorded rounds across Fruit Bat, Bubble Pop, Crab Freeze and Shape Up produced identical frames and outcomes before and after the Body changes.
- In the previous full-match simulator run, all 160 matches finished across rooms with 1, 2, 5 and 8 seats. The two-seat median was 176 seconds.
- The previous three-frame browser bench went from the ready screen to the final scorecard in 51 seconds.
