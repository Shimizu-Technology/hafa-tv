# Lantern Run · Round 4

[Whole run](lantern-run.mp4) · [Hit and recovery](hit.mp4) · [Wave and flare](wave.mp4) · [Both forks](fork.mp4) · [Finish](finish.mp4) · [Early and late gestures](duck-jump.mp4)

The whole run is a 63.2-second fixed Regular course with a route-planning bot, seed 1. The 720p60 file is 12.66 MB. The five details are 1080p60. All six files have stereo 48 kHz game audio rendered offline. The whole run measures −16.5 LUFS integrated and −1.3 dBTP. [390 px frame](tv-390.png) · [1280 px frame](tv-1280.png)

## Film review

| Moment in the full run | What to look for |
| --- | --- |
| 0:09.40 and 0:13.30 | Pip is already low as the beam passes. The beam, posts and floor keep moving together. |
| 0:21.47 | The crate breaks in the frame that shows the hit. The road and runner briefly stop together. The lantern goes out after the camera books the hit. The following rail is lowered. Pip scores on the next crate lane at 0:25.27. |
| 0:33.47 | A late jump hits as the rail reaches Pip. The camera confirms an in-time jump and the picture settles on a close call with no pip lost. |
| 0:36.60 | The flare slows the picture briefly, pushes the wave back and leaves the shield ring. The separate wave clip first shows the passage without a flare, with water on the right lane and then the middle. |
| 0:41.77 | The barrel follows the orange track into Pip's previous lane. The step clears it while it is still visible. |
| 0:16.37 and 0:48.47 | The approach names the high route's rewards. The fork clip shows both routes on the first fork and the approach to the second. The upper-route take uses a camera step to steer onto the raised boards and collects both sparks. |
| 1:00.05 | Pip turns toward the camera as the chase view glides forward. The verdict card eases in as the lantern rises to the tower. |

The gesture montage supplies early and late camera samples through the same rules. The early duck releases before the beam reaches Pip and the avatar stays down through the crossing. The early jump stretches its hang by 250 ms in one arc. Both late motions show contact and then a close call without a lost pip. The repeat ring uses the actual hold duration from the room, so the film of the end card shows an empty ring until a player raises both hands.

## Motion replay

The 60 fps regression ran on Round 3 before the fixes. Counts are failing frame observations or events, depending on the row.

| Check | Round 3 failures | Round 4 failures |
| --- | ---: | ---: |
| Vertical movement faster than the animation allows | 1,829 | 0 |
| Lateral movement faster than the animation allows | 781 | 0 |
| Obstacle drifts against the pier | 237,960 | 0 |
| Solid overlap without an impact within 50 ms | 397 | 0 |
| Visually late impact | 151 | 0 |
| Points without an object within 2 m | 1,119 | 0 |
| Streak reset without a miss | 102 | 0 |

Round 4 replayed 36 bots at each of three paces. The 108 runs covered 363,710 frames. I inspected seven consecutive 60 fps frames around all 30 authored contacts in the full film. The three booked impact outcomes in the film appeared within 266 ms of contact.

## Course checks

| Pace | Clumsy delivered | Ordinary delivered | Good delivered |
| --- | ---: | ---: | ---: |
| Gentle | 26/36 | 34/36 | 36/36 |
| Regular | 0/36 | 20/36 | 35/36 |
| Fast | 0/36 | 13/36 | 25/36 |

All 16 ordinary Regular losses and all 11 good Fast losses were in the last third. The three scenic breaks last 3.05 s, 3.0 s and 3.1 s. Each offers a light. Elsewhere the authored contacts are at most 2.2 s apart, with an early read for the opening hurdle. The streak timer pauses outside scorable stretches. Obstacles within two seconds of a booked impact open for recovery. The next live obstacle can score again.

## Local checks

The MacBook ran the headless WebGL and signed TV fixtures with Chrome muted. The focused suite passed 167 tests. A separate warmed 1080p WebGL 2 run on the M1 Max measured 3,602 frame gaps, with a 16.8 ms maximum and none over 34 ms. Household play and the stage-to-TV video path still need verification.

```sh
HAFA_CHROME_MUTE_AUDIO=1 LANTERN_RENDER=1 LANTERN_PEOPLE=2 nice -n 5 node --test --test-concurrency=1 games/modules/lantern/{presentation,rules,pages,film}.test.mjs games/{modules,went,screen,stage}.test.mjs games/body/{body,screen}.test.mjs games/live/world.test.mjs games/camera/intent.test.mjs games/storybook/storybook.test.mjs
```
