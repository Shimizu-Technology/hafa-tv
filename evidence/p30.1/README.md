# Lantern Run · Round 5

[Whole run](lantern-run.mp4) · [Hit and recovery](hit.mp4) · [Wave with and without flare](wave.mp4) · [Forks](fork.mp4) · [Finish](finish.mp4) · [Early and late gestures](duck-jump.mp4)

The whole run is a 63.2-second 720p60 Fixed Regular course (12.67 MB). The runner is a route-planning bot with a scripted centre-lane approach to the first fork's crate. The other films are 1080p60. The upper route in the second fork comes from the whole run. The lower route is an independent conservative run on the same course. Chrome was muted throughout. Film sound was rendered offline and checked as data. The full film measured −16.5 LUFS integrated and −1.4 dBTP.

## What the pictures show

| Moment | Evidence |
| --- | --- |
| 0:19.8–0:21.5 | The higher, steeper view puts the centre crate above the runner on its approach. Passed obstacles dissolve before they reach the lens. [Round 4 strip](camera-round4.png) · [Round 5 strip](camera-clearance.png) |
| 0:21.467 | A neutral scrape marks the crate contact. The short stop holds the world together. The pip and red hit arrive at 0:21.667, and the first broken frame fills the crate's outline with chunks. [Booked crate impact](crate-booking.png) |
| 0:33.467, 0:49.817 and 0:56.567 | Late contact stays amber until the look confirms a save. The close call pays 60 points. [Full-run saves](late-saves.png) · [Scripted late duck and jump](late-gestures.png) |
| 0:36.5–0:41.35 | Without the flare, water sweeps over the right boards, reaches the middle, and retreats before the barrel. The flare drives the same edge back out to sea. [Water in consecutive frames](water-sweep.png) |
| 0:30.4 and 0:49.8 | Later clears use teal or gold again. Near geometry dissolves as it passes. [Clear and lens strip](clear-and-near-lens.png) |

[390 px still](tv-390.png) · [1280 px still](tv-1280.png)

## Replay and pace

The 60 fps replay drives 36 bots at each of three paces through the production world model. It checks vertical and lateral speed, obstacle attachment to the road, solid overlap, contact timing, visible rewards, streak resets, obstacle motion and near-lens obstruction. It estimates obstruction from the projected area of the closest obstacles, reduced by their dissolve. Across 368,304 rendered model frames, all nine checks ended at zero. The latest booking in the whole film was 266 ms after contact.

Gentle travels from 9 to 13 m/s. Regular keeps its 11 to 19 m/s ramp. Fast travels from 12 to 22 m/s. The last Regular phrase has nine beats about 1.35 s apart. The second fork trades two upper-route posture challenges for sparks. The lower route relies on lane choices.

Tonight's course keeps its seed for the room and uses up to three variants in each phrase. Fixed uses the same authored timing and route for everyone at the same pace. A flat-miss control bot uses the same error rate and timing model in every phrase so that the last-third comparison measures the course as well as the player.

| Pace | Clumsy deliveries | Ordinary deliveries | Good deliveries | Flat-miss deliveries | Flat-miss hit rate, phrases 1–2 | Flat-miss hit rate, phrase 4 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Gentle | 34/36 | 36/36 | 36/36 | 36/36 | 2.1% | 1.9% |
| Regular | 0/36 | 21/36 | 33/36 | 23/36 | 4.7% | 18.8% |
| Fast | 0/36 | 21/36 | 29/36 | 18/36 | 4.7% | 19.1% |

All 15 ordinary Regular losses occurred in the last third. The planned route earned 11,750 points against 4,730 on the safer route in the exact-bot comparison.

## Local verification

The merged-branch suite passed 130 tests. The muted WebGL 2 run on the MacBook recorded 3,602 frame gaps with a maximum of 16.8 ms and none over 34 ms. The house-camera browser check passed the three-game cycle with no extra camera start. Household difficulty, actual stage-to-TV delivery and playback through the room speakers still need a separate pass.
