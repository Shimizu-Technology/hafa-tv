# Lantern Run · Round 3

[Whole run](lantern-run.mp4) · [Hit and recovery](hit.mp4) · [Wave and flare](wave.mp4) · [Fork](fork.mp4) · [Finish](finish.mp4)

The whole run is 720p60, fixed Regular, route-planning bot seed 8. The four detail clips are 1080p60. Each has stereo 48 kHz game audio. The 63.2-second full film is 12.48 MB and measures −18.3 LUFS integrated with a −2.3 dBTP true peak. [390 px view](tv-390.png) · [1280 px view](tv-1280.png). Pip finishes with 13,480 points, 18 best streak, five sparks and two pips. The film shows the raised path, the flare repelling the wave, a late wall hit, and the tower delivery.

## Film passes

| Pass | What showed up | Change |
| --- | --- | --- |
| Baseline | At 1.55 s in the previous hit clip the runner's silhouette and the crate shared space before any impact. At 2.24 s in the previous phrase clip the head was up while the boom crossed it. | Hold the wall in front of the runner until a late verdict, and keep the duck down at the boom. Capture time still decides the result. |
| 1 | The jump was quick enough to register, and the raised lane read as a separate choice. The wave rose into view and moved after the flare. The stretch before the flare was over three seconds without a beat, and the last few decisions were too forgiving for the ordinary bot. | Put a sideways pickup beat into the wave approach, keep the three actual breathers, and make the last center route a choice with consequences. |
| 2 | The shade of the advancing wave was clear. The hit paused the road, but the chase camera could still move during the stop. The finish card covered the runner and the lamp. | Hold the camera and pose together at impact, clear the top of the finish arch after delivery, and move the solo result card away from the tower. |
| 3 | The detail clips show the wall contact and the surf moving back after the flare. At the finish, a spare gate post still crossed the lens shot and the next goal sat outside the card. | Drop the finish posts after delivery and keep the goal on the same panel as the score. |
| 4 | The clip keeps the tower, Pip and the result in view. | Save this take for the outside judge. |

## Pace and challenge

There are four phrases. The gaps between them are 3.05 s, 3.0 s and 3.1 s. Each break has a light to pick up by leaning, with no hit to avoid. The first fork trades the high route's duck and jump for sparks. The later fork lets the runner take the upper bypass or follow the lower line for rewards. The barrel crosses visibly before it settles. In the storm, wet boards warn 1.5 s ahead of the wave closing the right lane, then the middle. Raising both arms at the charged arch repels the wave. Without the flare, a wet lane can cost a pip and the dry route gives up the streak.

| Pace | Clumsy | Ordinary | Good |
| --- | --- | --- | --- |
| Gentle | 25/36 delivered | 36/36 delivered | 36/36 delivered |
| Regular | 0/36 delivered | 20/36 delivered | 32/36 delivered |
| Fast | 0/36 delivered | 18/36 delivered | 25/36 delivered |

All 16 ordinary Regular losses came in the last third, with a median of 54 s. The good Fast bot lost 11 of 36 runs, all in the last third. A good bot planning the routes delivered 34 of 36 Regular runs. In the exact fixed-route comparison, the safe route scored 7,630 and the planned route 13,480. Bots sample at 15 looks per second with delay, missed reads, timing jitter and late fatigue. These runs measure the rules and the choices. The three-to-four-attempt learning target needs household play.

A confirmed hit creates 2.2 s of mercy on Gentle, 1.8 s on Regular and 1.4 s on Fast. Posture targets use the capture clock. The jump begins on the early movement cue with a 35 ms squat. The world frame carries the pose, obstacle locations, camera, wave and events to either painter. Gentle uses seated calibration. Regular and Fast keep standing capture. The renderer's on-screen prompts are remembered by that browser for the evening.

## Checks

`world.js` is the documented painter interface. The same model is available to the grey painter and the stage painter. The MacBook was used for headless WebGL 2 and browser fixtures. The warmed 1080p WebGL 2 test drew 60 seconds in headless Chrome on the M1 Max. It recorded 3,602 gaps, a 16.8 ms maximum, and no gap over 34 ms. The final focused suite passed 68 tests. The separate seated-calibration check and all-player-count simulation passed too. Household play, the video path and the outside judge remain open.

```sh
LANTERN_RENDER=1 LANTERN_PEOPLE=2 nice -n 5 node --test --test-concurrency=1 games/modules/lantern/{rules,pages,film}.test.mjs games/{went,modules,screen,tv-check}.test.mjs games/camera/intent.test.mjs games/live/world.test.mjs games/body/{body,screen}.test.mjs games/storybook/storybook.test.mjs
LANTERN_MASTER=1 LANTERN_REALTIME=1 LANTERN_QUALITY=3 nice -n 5 node --test --test-concurrency=1 games/modules/lantern/film.test.mjs
LANTERN_NATIVE_FILM=1 LANTERN_MASTER=1 LANTERN_QUALITY=3 LANTERN_FILM=/tmp/lantern-round3 LANTERN_STYLE=good LANTERN_STRATEGY=plan LANTERN_SEED=8 nice -n 5 node --test --test-concurrency=1 games/modules/lantern/film.test.mjs
```
