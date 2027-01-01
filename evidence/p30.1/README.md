# Lantern Run grey box

[Full Regular run](lantern-run.mp4) · [Four gates](phrase.mp4) · [Hit on the lower path](hit.mp4) · [Storm wave](wave.mp4)

The full film starts at Go and holds on the result. The three five-second clips use the stage's 1920×1080 WebGL 2 preset. All four are 60 fps with original game audio. The 62.1-second full run is 720p and 12.61 MB. The selected run uses the fixed Regular course and route-planning bot seed 14. The runner takes the lower planks, hits a wall at 21.83 s and finishes with 12,730 points and two pips. The four-gate clip shows the high path on Fast with bot seed 8.

[390 px game view](tv-390.png) · [1280 px game view](tv-1280.png)

## What changed across the films

| Pass | What I saw | Change |
| --- | --- | --- |
| 1 | The lower camera and moving posts gave the road speed. The raised deck hid the low part of the next gate over the crest. The long title of the stage no longer competed with the run. | Lift distant silhouettes into view, keep the gold seam on the high route, and use separate shapes for rail, hanging boom and wall. Leave instructional words on their first encounter only. |
| 2 | In the three bot films the high deck and low route read differently. The frame after a center-to-side step showed the body leaning. Ducking had sparks, but the wave was still a wall at the edge and the descent off the raised planks looked abrupt. | Make the surf higher and wider and attach its motion to the bend. Raise the awnings so they leave room for the distant silhouettes. Make Pip follow the ramp on approach and ease down on rejoin. |
| 3 | The low camera makes the drop and first foam crest feel close. A clean stretch warms the deck and grows a tail behind the lamp. At full resolution the sea covered some of the lower deck, and the boom disappeared just before the hit effect. | Lower the sea below the deck and hold the contact shape through the brief impact stop. Light the planks with broader bands instead of several overlapping surface patches. |
| 4 | The lower course stays visible during the drop. The hit has a visible cause and recovery, and the wave keeps its visual warning on repeated runs. Far gates still overlap on a bend. | Keep the three detail clips at native stage resolution for the outside review. |

The first pass of p30.1 reached 516 m. This pass covers 907 m over the same 60 seconds. Timed contacts use the existing capture clock. Changes to the grouping shift individual contacts within their section.

## Speed and decisions

- World speed rises from 11 to 19 m/s on every pace. The camera is lower and closer, turns into bends, dips into a duck, and settles on landing. The road rises toward the mangroves, drops onto the storm deck, and turns the tower into view.
- The scenery adds a close post on each side every 3.5 m. In the recorded run 518 posts passed Pip, or 8.6 per second. There were 32 in the first five seconds (6.4/s) and 54 in the last five seconds (10.8/s). This counts the posts beside the deck, excluding awnings, branches, lights and storm blocks.
- Shapes carry the action. A low gold rail spans the lane. A hanging blue boom has daylight beneath it. A red wall fills the lane. A first encounter can say “Jump,” “Duck,” “Move aside,” or “Watch it roll.” That kind is then remembered for the evening by the stage browser.
- The high route commits at the fork and rejoins after three actions. It has two sparks. The lower route leaves room to change lanes. Late in the storm, a barrel shows a crossing from an outer lane and settles in the middle 1.16 s before the contact. There is a way around on either side.
- In the four-gate clip, contacts fall at 16.00, 17.31, 18.63 and 19.94 s. Pip commits to the high path, then ducks, jumps for a spark, and ducks again. The lower route stays visible on Pip’s left.

## Difficulty

Each cell shows clears as a percentage of judged gates, then losses out of 36 fixed-course bot runs. The fixtures use 15 looks/s, age and timing jitter, human-like missed reads, and slower reactions late in the run.

| Pace | Clumsy | Ordinary | Good |
| --- | --- | --- | --- |
| Gentle | 94%, 3/36 | 99%, 0/36 | 100%, 0/36 |
| Regular | 79%, 36/36 | 92%, 19/36 | 98%, 1/36 |
| Fast | 81%, 36/36 | 91%, 29/36 | 94%, 14/36 |

On Gentle, 35 of the 36 clumsy runs reached the storm and 33 reached the tower. Gentle lights the open choices and moves many early postures onto optional lines. Regular’s ordinary losses had a median of 50 s, with 18 of 19 from 40 s onward. Clumsy Regular losses had a median of 29 s. All 14 good Fast losses occurred from 40 s onward, with a 49 s median. The fixed Regular safe route scored 8,540 to the planner’s 17,750, or 48.1%. Both delivered.

The lane solver checks 500 seeds on each pace for a reachable route and time to recover. The fork test deliberately asks for the opposite route after entry and verifies that each path holds until the merge. The same 500-seed checks bound Regular’s late gaps to 1.3–1.8 s before the finish.

## Renderer and timing

The portable scene accepts authoritative frames, early cues and an animation clock. It mounts the picture and takes an optional sound sink. Its default stage preset uses a 1920×1080 WebGL 2 drawing buffer and HUD. The existing signed-screen adapter uses the lighter local preset. The lead measured the original TV at 30 fps for 50,000 plain triangles on WebGL 1, with smooth 1080p60 video playback. The p30.2 stage will draw on the M4 mini and stream the picture. That delivery path is outside this branch.

The 1080p WebGL 2 run in headless Chrome on the M1 Max drew 60 seconds at 3,602 frame gaps, with a max of 16.8 ms and none over 34 ms. Median and p95 gaps rounded to 17 ms. The run counted 26 early cue draws at 127 ms median and 149 ms p95 including synthetic sample age, plus 30 verdict draws at 272 ms median and 533 ms p95 after contact. These are local software measurements. The video path's added delay and physical display timing still need a joined-up measurement.

The loopback screen draws the first accepted cue on its next frame, before the authoritative step. It submits 11 numeric timing fields and restarts within four simulated seconds after a loss. The camera still sends its existing pose shape. Service logs contain counts, timings and distances, with no player identifiers or pictures.

## Part 4 scorecard

I used 4 for a result that would make this part of the game worth paying for. Pending entries need a person and the TV. Rows 1–16 carry double weight.

| # | Criterion | Score | Evidence |
| ---: | --- | ---: | --- |
| 1 | First input | Pending | Film begins at Go. A cold viewer's stance setup and choice still need observation. |
| 2 | Intent response | Pending | The fixture draws the early cue before another server step. Actual body-to-panel latency is open. |
| 3 | Step weight | 3 | Inside foot plants and the shoulder leans. A quick change back still feels springier than a planted foot. |
| 4 | Jump weight | 3 | Both knees rise and the landing dips the chase camera. At the highest point Pip still looks light. |
| 5 | Duck clarity | 3 | Boom clearance and sparks read in mute. A longer hold could read more distinctly from the last part of a jump. |
| 6 | Success impact | 3 | The score, sparks and streak agree with the clear. Closely spaced clears still sound similar. |
| 7 | Failure impact | 4 | The hit clip keeps the wall at contact while the frame holds and the pip dims. The music drops and returns. |
| 8 | Honest judgement | Pending | The tests cover late looks and missing evidence. Visible human movements still need a matched recording. |
| 9 | Recovery | 3 | The picture regains its speed and the runner can take the next action. A real low-rate tracking re-entry is missing. |
| 10 | Look-ahead | 3 | The silhouettes read as a sequence on the straight. Terrain and perspective can crowd the farthest one. |
| 11 | Route choice | 3 | The gold seam and vertical split show commitment. The choice and payoff are measurable, but the raised fork is used once. |
| 12 | Rising difficulty | 3 | Opening moves are isolated, the fork groups moves, and the storm adds a lateral barrel. The last few seconds give some resistance away. |
| 13 | Real loss | 3 | Three confirmed misses end the run. The film shows the hit and the fixture verifies the retry. Cold players still need to explain the third loss. |
| 14 | Skill spread | Pending | The simulated profiles show different outcomes. Child and adult learning rates still need a household trial. |
| 15 | Mastery incentive | 3 | The planner scores 9,210 more than the safe route. A warm player has a clearer reason to try the high path again. |
| 16 | Rematch | Pending | The last distance is visible after a clean attempt. A cold viewer has yet to choose an immediate retry. |
| 17 | Character | 3 | Knees, shoulders and lantern carry the action. The face is visible on a hit, with limited expression. |
| 18 | World | 3 | Awnings, branches and surf help distinguish the places in motion. Distant silhouettes and broad lighting still feel like a grey box. |
| 19 | Frame pacing and camera | Pending | The warmed 1080p Chrome run met the local frame budget. Stream presentation on the TV remains open. |
| 20 | Showpiece | 3 | The storm rises across a known lane problem and the tower lights on delivery. The wave's timing is clearer than its consequence. |
| 21 | Sound and music | 3 | The wind, footfall, slide, hit, cleared gate and streak have separate pieces. A listener's blind recognition is open. |
| 22 | Readability and access | 3 | Bold color and silhouettes support muted play. The 390 px crop is a layout check. Gentle still needs child and seated trials. |
| 23 | Playing together | Pending | Two render views and independent camera places work in fixtures. No two-person household play film. |
| 24 | Couch handoff | Pending | The film is solo. Chooser handoff and turns remain room work. |
| 25 | Finish and replay | 3 | The delivery card and Again stay inside the safe area. The simulated warmed retry is under four seconds. |

**Observed: 52/85, 86/140 weighted**. I would play the two routes to compare them. I would still want a human to read a new phrase before calling the look-ahead ready.

## Reproduce

```sh
LANTERN_RENDER=1 LANTERN_PEOPLE=2 nice -n 5 node --test --test-concurrency=1 games/modules/lantern/{rules,pages,film}.test.mjs games/{went,modules,screen}.test.mjs games/camera/intent.test.mjs games/live/world.test.mjs games/body/{body,screen}.test.mjs games/storybook/storybook.test.mjs
LANTERN_MASTER=1 LANTERN_REALTIME=1 LANTERN_QUALITY=3 nice -n 5 node --test --test-concurrency=1 games/modules/lantern/film.test.mjs
LANTERN_NATIVE_FILM=1 LANTERN_MASTER=1 LANTERN_QUALITY=3 LANTERN_FILM=/tmp/lantern-film LANTERN_STYLE=good LANTERN_STRATEGY=plan LANTERN_SEED=14 nice -n 5 node --test --test-concurrency=1 games/modules/lantern/film.test.mjs
LANTERN_NATIVE_FILM=1 LANTERN_MASTER=1 LANTERN_QUALITY=3 LANTERN_CLIP_AT=15400 LANTERN_TIER=fast LANTERN_FILM=/tmp/lantern-phrase LANTERN_STYLE=good LANTERN_STRATEGY=plan LANTERN_SEED=8 nice -n 5 node --test --test-concurrency=1 games/modules/lantern/film.test.mjs
```
