# Lantern Run · Round 5

[Whole run](lantern-run.mp4)

The 63.2-second 720p60 film (12.67 MB) shows Round 5's Fixed Regular course before the scoring fixes. The runner is a route-planning bot with a scripted centre-lane approach to the first fork's crate. Chrome was muted throughout. Film sound was rendered offline and checked as data. The full film measured −16.5 LUFS integrated and −1.4 dBTP.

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

The 60 fps replay drives 36 bots at each of three paces through the production world model. It checks vertical and lateral speed, obstacle attachment to the road, solid overlap, contact timing, visible rewards, streak resets, obstacle motion and near-lens obstruction. It estimates obstruction from the projected area of the closest obstacles, reduced by their dissolve. All nine checks passed across 369,242 rendered frames. The latest booking in the whole film was 266 ms after contact.

Gentle travels from 9 to 13 m/s. Regular keeps its 11 to 19 m/s ramp. Fast travels from 12 to 22 m/s. The last Regular phrase has nine beats about 1.35 s apart. Fast adds a duck-to-jump sequence on the raised route of the second fork. The lower route relies on lane choices.

## Tonight’s course

A room’s seed picks the starting point in a 15-course rotation. Retrying, skipping and starting Lantern Run again advance that rotation for both seats. Each place has five phrases at every pace. Consecutive courses share at most one phrase, including when the rotation wraps. Fixed keeps the original route and timing for comparisons with Round 5.

Market Pier teaches a choice between the open lane and a spark on a posture gate. Mangrove Cut carries those choices onto the fork, with versions that change what the lower path asks for. Storm Wall preserves the waves at 36.5 and 39 seconds and changes the approaches and the moves after the water. Lantern Tower combines the fork, a lane change on rejoining, and a final set of tighter choices.

### Phrase difficulty

Each figure counts confirmed hits and shield hits per 100 runs by the flat-miss bot, rounded to the nearest whole hit. Each phrase gets 150 attempts with the same sequence of camera ages, bot seeds and entering lanes as the other phrases at that pace. The bot keeps going beyond a simulated knockout so every gate can be measured. No phrase falls outside 0.5–1.6 times its place’s mean.

| Place | Phrase | Gentle | Regular | Fast |
| --- | --- | ---: | ---: | ---: |
| Market Pier | Spark or space | 5 | 27 | 27 |
| Market Pier | Over, under, over | 7 | 24 | 24 |
| Market Pier | Cross the pier | 7 | 22 | 22 |
| Market Pier | A spark on the long way | 5 | 27 | 27 |
| Market Pier | The inside closes | 7 | 21 | 21 |
| Mangrove Cut | Under then over | 7 | 33 | 33 |
| Mangrove Cut | Over then under on the lower path | 12 | 25 | 25 |
| Mangrove Cut | Three beats on the bridge | 11 | 27 | 27 |
| Mangrove Cut | The lower road switches | 7 | 20 | 20 |
| Mangrove Cut | A slow way onto the straight | 8 | 30 | 30 |
| Storm Wall | The edge creeps in | 5 | 24 | 24 |
| Storm Wall | Leave the spark before the surge | 8 | 23 | 23 |
| Storm Wall | Two breaths, then the barrel | 4 | 18 | 18 |
| Storm Wall | Stay low after the water | 5 | 18 | 18 |
| Storm Wall | From the dry boards to a hop | 5 | 27 | 27 |
| Lantern Tower | The tower toll | 13 | 105 | 100 |
| Lantern Tower | Over, under, and across | 9 | 117 | 117 |
| Lantern Tower | The left road leads back | 5 | 113 | 114 |
| Lantern Tower | The spark across the street | 10 | 73 | 115 |
| Lantern Tower | Keep a lane for the last roof | 5 | 118 | 122 |

Adding the four rounded ratings gives 27–31 expected hits per 100 full Gentle runs, 156–193 for Regular, and 171–199 for Fast. The deck offers the same number of spark opportunities on every course at a given pace.

| Pace and reference player | Room seeds 1–36 | Room seeds 61–96 |
| --- | ---: | ---: |
| Gentle, clumsy | 32/36 deliveries | 32/36 deliveries |
| Regular, ordinary | 21/36 deliveries | 20/36 deliveries |
| Fast, ordinary | 20/36 deliveries | 18/36 deliveries |

In the first sample, 15 of the 15 Regular losses and 16 of the 16 Fast losses were in the last third. The planned route still earned 11,750 points against 4,730 on the safer route in the Fixed exact-bot comparison.

## Round 5 local verification

The merged-branch suite passed 130 tests. The muted WebGL 2 run on the MacBook recorded 3,602 frame gaps with a maximum of 16.8 ms and none over 34 ms. The house-camera browser check passed the three-game cycle with no extra camera start. Household difficulty, actual stage-to-TV delivery and playback through the room speakers still need a separate pass.

The films (`.mp4`) named here are too big for main. They are in the same folder at commit `085e2c9`, on the branch `feature/p30.4c-demo-films`.
