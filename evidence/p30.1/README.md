# Lantern Run grey box

[Watch the full run with sound](lantern-run.mp4). This is a good route-planning bot on the fixed Regular course, solo, with bot seed 8. The 62.1-second recording starts at Go and holds on the result. It is H.264 at 1280×720 and 60 fps, with AAC audio, and is 12.54 MB. It keeps the torch through the storm, uses a charged flare and finishes with 13,790 points and two pips. The synthetic views and audio play through the same renderer and synthesizer as the signed TV page.

[390 px game view](tv-390.png) and [1280 px game view](tv-1280.png) at the same jump, on the actual loopback page. The test hid the join header for these captures.

## Film passes

Every pass used clumsy, ordinary and good input traces. I reviewed contact sheets of each pass and stepped through the clash point, changes of direction and the result. The clumsy and ordinary cuts sample the opening, middle and end of the same fixed run of each profile in every pass. The final pass also ran all three bots from Go to the result. The retained film follows the good bot continuously at 720p60.

| Pass | What showed up in the films | Change |
| --- | --- | --- |
| 1 | The three lanes and the hit read clearly. The track looked flat, the places ran together, and three identical posture labels competed with the next gate. The sea was scenery at the moment it needed to be a hazard. | Add timber seams, close rails and silhouettes, draw the next demand on the road, collapse shared posture labels and give the wave a crest and visible shelter. |
| 2 | The boom and rail were easier to tell apart. The moving wave made the approach feel faster. The landing lacked a distinct beat, the flare arch could come and go before its purpose was clear, and the result sometimes covered the last pip before it updated. | Give landing its own boot sound, show the flare action at the arch, build the beacon payoff and copy final pips and score from the authoritative result. |
| 3 | The clumsy run teaches what cost the last pip. The ordinary runner can get a few moves right in succession before the next miss. The good route makes it possible to plan toward shelter while collecting sparks, and the tower beam pays off the finish. Two closely stacked hazard markers still take concentration and the body section remains a grey box. | Keep the action cues and add a bootmark on the first received cue. Give approaching obstacles short material warnings, and distinguish scoring streaks. |
| 4 | The bootmark makes the start separate from the outcome at close spacing. The clumsy runner lost at 20.2 s in Mangrove Cut. The ordinary runner lost at 42.2 s in the Storm Wall. The planner made it to the tower. | Keep these cues for the household trial on the conservative rendering preset. |

## Difficulty

Each cell gives the cleared share of judged gates and the number of losses in 36 runs. The bots use a 15-look/s fixture, capture ages of 115–155 ms, read delay, missed cues, timing jitter and slower responses near the end.

| Pace | Clumsy | Ordinary | Good |
| --- | --- | --- | --- |
| Gentle | 77%, 34/36 | 94%, 1/36 | 98%, 1/36 |
| Regular | 78%, 35/36 | 91%, 19/36 | 98%, 2/36 |
| Fast | 76%, 36/36 | 91%, 28/36 | 95%, 12/36 |

All 19 ordinary Regular losses were after 40 s, with a median loss at 48 s. The idle runner was out before 19 s from Go while the runner beside them finished. Fast tightens the healthy-tracking jump window after 40 s to 250 ms before and 200 ms after contact. All 12 good Fast losses came after 40 s, with the first at 45 s and a median of 54 s. The fixed Regular safe route finished with 8,540 points, or 52.5% of the route planner's 16,270. Both routes finished. The planner earns its advantage through rewarded gates, streaks and a charged flare.

The course checks walk 500 seeds per pace through adjacent-lane reachability, recovery intervals and warning limits. Once Regular enters its second section, no fixed-course gap exceeds two seconds. Its late demands are 1.3–1.8 s apart before the finish. The body bench checks that uncertain contacts protect pips, that a charged flare absorbs a hit, and that each of the two camera places can race from the same phone.

## Renderer and service timing

The scene uses WebGL 1 and a 2D HUD. The 2019–2021 browser target assumes Canvas 2D, WebGL 1 with GLSL ES 1.00, typed arrays and animation frames. The packaged game script uses ES5 syntax. Sound uses Web Audio when available. The TV adapter gives it authoritative frames, an animation clock and early intent cues. The scene can take the same inputs from another host. Four quality presets group resolution with lighting, fog, capsule detail and effects. The 540p internal preset is the default pending a physical TV measurement. Set `LANTERN_QUALITY=0` for the 360p preset in the local picture test. Older TV engines still need a physical compatibility check.

The loopback fixture sends a key, swipe or fresh synthetic camera gesture to the screen before advancing the authoritative clock. It checks that the next draw uses the early cue, that the service accepts the timing summary, and that the runner can lose and restart within four simulated seconds. It also checks the thumb controls at 320×568, 390×844 and 844×390. The camera still sends its existing pose shape. The early event carries the action and bounded sample age.

The signed TV publishes frame gap count, median, p95 and max, the quality preset, and counts plus median and p95 for the first drawn cues and verdicts. Cue age combines reported sample age with receipt-to-draw time. Verdict delay runs from the gate's contact time to the submitted result in course time. The cue estimate omits network propagation and panel scanout. Measure body-to-screen timing in a real camera and TV recording. On finish, the service logs each runner's clear, miss and unsure counts by required move, observed late input offsets when available, end time, distance and delivery flag. None of these figures identify a person.

A full 60-second 540p-preset run in headless Chrome on the M1 Max using ANGLE Metal recorded 3,602 gaps and a 16.8 ms maximum, with no gap over 34 ms. Its median and p95 rounded to 17 ms. This run kept the same graphics context after warming it across the course. An earlier test that rebuilt the context immediately before starting recorded 333.2 ms max on Metal. On SwiftShader the 540p test recorded a 33 ms p95 and a 133 ms rounded max. Dropped frames are included in these figures. The warmed run counted 31 draws responding to early inputs (134 ms median, 153 ms p95 including synthetic sample age) and 30 rendered verdicts (264 ms median, 431 ms p95 from contact). Those figures describe the local fixture and do not include the body, network or physical display timing.

## Part 4 scorecard

Scores cover the scenes, browser fixture and bot tests. Pending rows need household evidence. Rows 1–16 count double in the weighted comparison.

| # | Criterion | Score | Evidence |
| ---: | --- | ---: | --- |
| 1 | First input | Pending | The film starts at Go. Stance discovery and cold menu acknowledgement need a cold attempt. |
| 2 | Intent response | Pending | The browser draws the cue on the next frame, before the next server tick. Measure onset to panel response on a real camera and TV. |
| 3 | Step weight | 4 | Boots plant and Pip leans into the visible destination. Fast consecutive steps soften the settle. |
| 4 | Jump weight | 4 | The torso coils, both boots rise above the rail, and the plant has its own sound. |
| 5 | Duck clarity | 4 | Pip compresses under the overhead boom with a distinct low position and release. |
| 6 | Success impact | 4 | Gate feedback and score agree with the clearance sound. A sparse brush and a collected spark read differently. |
| 7 | Failure impact | 4 | The recoil, red impact and lost pip are visible in mute. The end cut makes the third mistake clear. |
| 8 | Honest judgement | Pending | Fixture covers occluded and late inputs. Check classification on visible human movements. |
| 9 | Recovery | 3 | Subsequent gates remain playable after a hit. The low-rate re-entry sequence needs a body-and-screen film. |
| 10 | Look-ahead | 3 | Current demands sit on the road and the next demand is previewed. Close rows can still read as one. |
| 11 | Route choice | 4 | Safe and rewarded routes work at the fixed seed. Floor cues and sparks mark the choice before contact. |
| 12 | Rising difficulty | 4 | Single demands turn into route sequences and a shelter decision, then the final approach. |
| 13 | Real loss | 4 | Three pips and an early idle loss work; the ordinary bot typically makes it to the last third. |
| 14 | Skill spread | Pending | Fixed bot profiles show the range. Child assist and adult progression need real players. |
| 15 | Mastery incentive | 4 | Planner beats the safe score by 7,730 and can save a flare for a miss. |
| 16 | Rematch | Pending | Best comparable distance is visible. A cold player's choice to retry needs observation. |
| 17 | Character | 3 | Capsule, eyes, lantern and boots carry motion and identify Pip. The eyes are small in the wide chase view. |
| 18 | World | 4 | Timber pier, mangroves and storm approach have different silhouettes and beats. |
| 19 | Frame pacing and camera | Pending | The warmed Mac run met 34 ms. Real TV presentation is still unmeasured. |
| 20 | Showpiece | 4 | The wave rises over the learned shelter route. Finishing sweeps the tower beam across the bay. |
| 21 | Sound and music | 4 | The sound-on film has separate warnings, takeoff, landing, clearance, collision, flare and chapter cues. The beat accelerates by chapter. |
| 22 | Readability and access | 3 | Shape and action words support muted reading. A seated household film is still needed. |
| 23 | Playing together | Pending | Dual rendering and independent synthetic positions work. Two real participants need a shared-camera trial. |
| 24 | Couch handoff | Pending | Turns are a later room slice. |
| 25 | Finish and replay | 3 | The result and Again render after a short result hold. Loopback retry meets the simulated budget. Measure warmed retry at normal speed. |

**Observed rows: 63/85, 105/140 weighted.** The full Part 4 acceptance bar stays open for household testing.

## Reproduce

The affected suite passed 155 tests, plus the separate warmed Metal pacing check.

```sh
LANTERN_RENDER=1 LANTERN_PEOPLE=2 nice -n 5 node --test --test-concurrency=1 games/modules/lantern/{rules,pages,film}.test.mjs games/{went,modules}.test.mjs games/camera/intent.test.mjs games/live/world.test.mjs games/body/{body,screen}.test.mjs games/storybook/storybook.test.mjs games/screen.test.mjs
LANTERN_REALTIME=1 LANTERN_QUALITY=1 nice -n 5 node --test --test-concurrency=1 games/modules/lantern/film.test.mjs
LANTERN_NATIVE_FILM=1 LANTERN_FILM=/tmp/lantern-film LANTERN_STYLE=good LANTERN_STRATEGY=plan LANTERN_SEED=8 nice -n 5 node --test --test-concurrency=1 games/modules/lantern/film.test.mjs
```
