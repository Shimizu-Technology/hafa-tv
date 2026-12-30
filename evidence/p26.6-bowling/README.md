# Coconut Bowling

The TV captures are 1280×720. Demo A, Demo B, the room codes and the camera joints all came from a local fixture. The browser playback covered a full Body round, including an absent bowler, recovery and the handoff to the next round.

| What happens | Two bowlers | Solo bowler |
| --- | --- | --- |
| Learn the swing | [Ready](01-ready.png) | [Ready](solo-01-ready.png) |
| Place the camera | [Camera](02-camera.png) | [Camera](solo-02-camera.png) |
| Find the lane and count down | [Meet](03-meet.png), [countdown](04-count.png) | [Meet](solo-03-meet.png), [countdown](solo-04-count.png) |
| Step up, hold still and swing | [First turn](05-next.png), [hold still](05b-settle.png), [aim](06-swing.png), [handoff](11-handoff.png) | [First turn](solo-05-next.png), [hold still](solo-05b-settle.png), [aim](solo-06-swing.png) |
| Watch the coconut and the pins | [Roll](07-roll.png), [tumble](08-tumble.png), [strike](09-strike.png), [spare](10-spare.png) | [Roll](solo-07-roll.png), [tumble](solo-08-tumble.png), [strike](solo-09-strike.png), [spare](solo-10-spare.png) |
| Pause, rest and finish | [Camera gap](14-paused.png), [rest](15-rest.png), [scorecard](13-card.png), [results](16-results.png) | [Scorecard](solo-13-card.png), [rest](solo-15-rest.png), [results](solo-16-results.png) |

Phone camera setup [320×568](phone-320x568-camera.png), [390×844](phone-390x844-camera.png), [844×390](phone-844x390-camera.png). Horizontal overflow was 0 px at all three sizes. The camera button heights were 116, 150 and 104 px. [Phone results at 390×844](phone-390x844-results.png). The camera pipeline test used a synthetic camera image and model on the [camera page](bowling-phone.png) and drew its moving outline on the [TV](bowling-tv.png).

## Swing measurements

Each profile used 240 scripted first rolls on a full rack. Capture rates were 6, 15 and 30 pictures per second with 100, 250 or 500 ms of delay. The small-child profile used short, seated poses with small camera-scale joints and tremble.

| Profile | Pins on rolls 0 through 10 | Hits | Strikes | Average pins |
| --- | --- | --- | --- | --- |
| Small child | 0, 0, 0, 4, 14, 4, 55, 30, 80, 48, 5 | 240 | 5 | 7.29 |
| Careful | 0, 0, 0, 0, 0, 0, 19, 35, 28, 55, 103 | 240 | 103 | 8.78 |
| Random aim and swing | 63, 32, 11, 28, 11, 8, 30, 11, 14, 23, 9 | 177 | 9 | 3.70 |

Standing still, holding both arms up, waving, flailing and walking in scored zero in their own rounds. A separate test let a bowler walk out during a roll and the other seat leave the room. The roll scored, and the returning bowler could finish the rack.

Two bowlers completed five frames each in 240 seconds with synthetic seated poses and 500 ms late pictures. Six positions filled ten frames each with one camera seat. The largest sampled frame in that run was 768 bytes and the most drawing calls in a sampled frame were 722. Aimed play, real camera tracking and how the picture feels at a distance on a physical TV still need a room trial.


## Verification

The module, Body rules and painter, module loader, shelf and at-home list suite passed 127 tests. The Bowling selection in `games/body/whole.test.mjs` passed on local Chromium. The game simulator finished 160 of 160 seeded games with 1, 2, 5 and 8 people in the room. Bowling uses at most six of those seats. For the two-seat default, the simulator median was 209 seconds and its central 95% interval was 165–237 seconds after excluding idle and interrupted games.
