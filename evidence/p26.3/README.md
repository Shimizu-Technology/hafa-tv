# Splat!

Made-up people only: there's no camera and no picture of anybody here.

- `one-*.png`, `two-*.png`: the real TV page at 1280 x 720, by `node games/test-body.mjs splat --out <folder>` and with `--two`.
- `patterns-one.png`, `patterns-two.png`, `patterns-sitting.png`: the TV's panel alone, just before each burst. In the last one of a round the pale balloons without an X are only decoration. These players get about a third of the bursts wrong on purpose, so there's paint to see. The last sheet ends with the photos of somebody who sits.
- `splat-in-motion.png`: from "Step!" to the splat and what stays of it. `slide.png`: balloons that slide over to the other side, and the way out of them.
- `out-of-place-and-little-motion.png`: above, somebody ran out of their place: no paint, no point, an arrow back. Below, a TV that is set to little motion.
- `photos-one.png`, `photos-two.png`: the end of a round.
- `phone-*.png`: the phone's pages at three sizes.

## Who stays dry

By `node --test games/modules/splat/rules.test.mjs`. Whole rounds with made-up people. They tremble like the camera's model did with somebody who stands, in `games/camera/recorded.json`. Shares are of all points that a round has.

Somebody who reads every pattern and gets there in time, 24 rounds each:

| | of all points |
|---|---|
| as usual, standing | 99 % |
| on a chair | 98 % |
| pictures half a second late | 99 % |
| pictures 100 to 400 ms late, all mixed up | 99 % |
| 6 pictures a second | 99 % |
| 10 pictures a second, twice the trembling | 91 % |
| a small child far away | 99 % |

Somebody who does the same thing all the time. The test fails above 45 %:

| | one, stands | one, sits | two, stand | two, sit |
|---|---|---|---|---|
| never moves | 0 % | 2 % | 0 % | 7 % |
| is always down | 2 % | 2 % | 7 % | 7 % |
| always stands left | 29 % | 2 % | 36 % | 20 % |
| arms always up | 23 % | 27 % | 31 % | 36 % |
| always hugs themselves | 29 % | 35 % | 38 % | 44 % |
| ducks every time | 19 % | 13 % | 22 % | 18 % |

## How much a picture costs

At most 754 drawing calls with two people and 538 with one (the limit is 1,500), and 838 bytes in a frame (the limit is 1,024). The fullest frame there can be, six photos and two people all full of paint, fits too.
