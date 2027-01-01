# Lantern Run, drawn live on the Mac

`side-by-side.mp4` (75 s, no sound) is one real run. On the left is the new page, drawn by the painter at 1920x1080. On the right is the TV's own page, as it is today. Both were filmed at the same moment: the real server with its signed TV page, a pretend camera on the phone's door, and a made-up runner who plays by the rules. At each moment of the film both sides show the newest picture there was. `moments.jpg` has eight of them.

On the result the lamps differ: on the left they are the medal that was earned, as in p30.3, and on the right the lanterns that were left.

Measured on this Mac while other work kept it very busy (a load of 45 to 137 in the first run, 43 to 71 in the second), at 1080p:

| | Goal | One runner | Two runners |
| --- | --- | --- | --- |
| First picture after the game is opened | before the hello is over (12.2 s) | 3.0 s | 3.4 s |
| Pictures a second | 60 | 60.0 | 60.0 |
| Pictures more than 25 ms after the one before | 0 | 0 of 3490 (longest 17 ms) | 0 of 3493 (longest 17 ms) |
| The page's work for one picture: half, 95 of 100, most | | 1, 1, 5 ms | 2, 2, 6 ms |
| A frame leaves the server until it is in a picture: half, 95 of 100, most | under 20 ms | 19, 22, 70 ms | 11, 59, 111 ms |
| A jump's quick sign until it is in a picture: half, most | | 11, 19 ms | 11, 19 ms |
| Nothing left after the game | 2 s | 0.4 s | 1.1 s |

**The goal of 20 ms is met for half of the frames and not for all.** When the game server itself is held up, the next frames are late, and the page stays further behind until they come evenly again. In the run with two, the server sent 5 of 100 frames more than 66 ms late. A frame also waits up to 17 ms for the next picture of a 60 Hz page.

Both pages wrote down what they were about to draw, and it was compared at the same moment of the run, in all 3488 and 3491 pictures: place, score, lanterns left, obstacles and how each ended are the same in every one. Where the runner is between the lanes is at most 0.03 of a lane apart. A jump can begin some pictures earlier on one page, because its quick sign is shown the moment it comes. In the run with one, the page on the Mac was 10 ms ahead of the TV's page (half of the time).

**Not proven here:** anything on the Mac mini or on the TV, with the video encoder beside it, or with real people. The picture doesn't go to the TV yet.

To make it again: `node games/test-show.mjs --out folder --film`, then `--cut`, and `--two` for two.

The films (`.mp4`) named here are too big for main. They are in the same folder at commit `085e2c9`, on the branch `feature/p30.4c-demo-films`.
