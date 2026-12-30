# Crab Freeze

Made-up people only: there's no camera and no picture of anybody here.

- `one-*.png`, `two-*.png`: the real TV page at 1280 x 720, by `node games/test-body.mjs crab --out <folder>` and with `--two`.
- `moment-*.png`: the TV's panel alone, 960 x 540, at the moments that one can't time: the warning, the look, caught, "Twist!", the deep sleep, the last look with the golden mango, one of two caught, somebody on a chair, a thumb.
- `phone-*.png`: the phone's pages with a thumb.

## Who counts as still

Measured by `node --test games/modules/crab/still.test.mjs`. The trembling is what the camera's model did with somebody who stands, in `games/camera/recorded.json`: up to 0.28 of a torso over 5.5 s. Only shoulders, hips and feet were recorded, so the other joints borrow it, half as much again. It's put on people 12, 21 and 32 % of the picture's height from shoulder to hip.

Caught is who has two swings within 1.8 s: the second busiest joint goes on for at least 0.45 of a torso, and then as far the other way. It counts from pictures taken 0.5 s after the eyes open.

% of looks of 3.6 s in which they were caught:

| | as recorded | twice the trembling | 15 pictures a second | 10 a second |
|---|---|---|---|---|
| stands, breathes, wobbles, sits | 0 | 0 | 0 | 0 |
| one arm sinks in 3 s, both in 3 s, both in 2 s | 0 | 0 | 0 | 0 |
| joints leap away for 1, 3 or 6 pictures | 0 | 0 | | |
| both arms, hops, side to side, a wide wave | 100 | 100 | 100 | 100 |
| a small wave | 0 | 67 | 0 | 0 |
| leans a little on a chair | 44 | 67 | 56 | 33 |

With three times the trembling, somebody who stands was caught in 56 % of these long looks. Whether a dim room is ever that bad, only a real camera can say.

The recorded people themselves: 0 swings while standing, 2 in every hop.

`moved` of the base doesn't tell these apart: two arms that sink within 2 s reach 66, a small wave the same. For dancing it's 0 at 10 pictures a second whatever they do, because it needs four pictures in 300 ms. The game doesn't use it with a camera.
