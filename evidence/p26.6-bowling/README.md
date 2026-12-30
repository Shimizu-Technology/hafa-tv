# Coconut Bowling

The TV captures are 1280×720. The longest supported name length is shown by Alexandria W. Player 2 has no room seat. Names, room codes and camera joints came from a local fixture. Browser captures covered complete five-frame solo and two-bowler matches, including a bowler leaving the frame, recovery and the next handoff.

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

Each profile used 240 scripted first rolls on a full rack. Capture rates were 6, 15 and 30 pictures per second with 100, 250 or 500 ms of delay. The small-child profile used short, seated poses with small camera-scale joints and tremble.

| Profile | Pins on rolls 0 through 10 | Hits | Strikes | Average pins |
| --- | --- | --- | --- | --- |
| Small child | 0, 0, 0, 4, 14, 4, 53, 31, 78, 51, 5 | 240 | 5 | 7.32 |
| Careful | 0, 0, 0, 0, 0, 0, 19, 36, 26, 56, 103 | 240 | 103 | 8.78 |
| Random aim and swing | 63, 32, 9, 29, 12, 8, 30, 11, 15, 22, 9 | 177 | 9 | 3.71 |

Standing still, holding both arms up, waving and flailing scored zero. Walking up, turning, sitting down, handing over and clapping after a strike did not release the coconut. A shot scored even when the bowler walked out, and a replacement camera resumed the saved rack.

Two bowlers completed five frames each in 208 seconds with synthetic seated poses and 500 ms late pictures. The lane and card stayed on screen across the internal round boundaries, with a single final rest. Six positions filled ten frames each with one camera seat. The largest sampled frame in that run was 803 bytes and the most drawing calls in a sampled frame were 718. Aimed play, real camera tracking and how the picture feels at a distance on a physical TV still need a room trial.

## Verification

The focused module, Body, shelf and at-home regression suite passed 130 tests. Bubble Pop, Shape Up and Fruit Bat passed 82 rules tests between them. The simulator finished all 160 games across 1, 2, 5 and 8 room seats. Bowling caps the lineup at six. The simulator median for two room seats was 186 seconds with its standard scripted pace.

The full-match stills show the lane update before the final TV header wording change. The stills from the camera pipeline test use the final wording.
