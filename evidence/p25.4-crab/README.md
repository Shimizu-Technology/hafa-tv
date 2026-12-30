# Crab Freeze

Made-up people only: there's no camera and no picture of anybody here.

- `one-*.png`, `two-*.png`: the real TV page at 1280 x 720, by `node games/test-body.mjs crab --out <folder>` and with `--two`.
- `moment-*.png`: the TV's panel alone, 960 x 540, at moments that one can't time. `moment-wake.png` is the very first picture of the warning, `moment-wake-little-motion.png` the same for a TV that is set to little motion, and `moment-two-wake.png` for two. `moment-two-one-caught.png` and `moment-two-other-caught.png`: the crab laughs at whoever it caught, and for the other one the look is over. `moment-small-*.png`: somebody on a chair who only moves one hand by 20 pixels to both sides, on the way to the heap and with a mango that rolls home.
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

## Who gets mangoes

Getting some is easier than being caught. Points of whole rounds with the trembling as recorded, by the same test. Three of them are the golden mango of the last look. Each is played 12 times: 12, 21 and 32 % from shoulder to hip, two parts of the recording, 30 and 10 pictures a second.

| | points | of a good dancer's 38 | caught |
|---|---|---|---|
| does nothing, also with twice the trembling | 3 | only the gold | never |
| sways on a chair by a tenth of a torso to both sides | 11 to 21 | 40 % | never |
| leans a little, 3 s for once there and back | 6 to 14 | 26 % | never |
| one hand, 20 pixels to both sides, 1.2 s | 15 to 18 | 43 % | never |
| the same in 2.2 s | 7 to 10 | 22 % | never |

How much a camera trembles is learned from head and shoulders against each other: up to 26 pixels as recorded, 27 to 59 with twice as much. Where it trembles more, a movement has to be larger to count, so in a dim room the smallest ones may get nothing. A nose that is lost for a moment changes nothing. Where it's never found, the trembling can't be learned, and the smallest movements get nothing either: two shoulders alone wobble by 5 to 29 pixels as recorded and by 10 to 45 with twice as much, which doesn't tell the two apart.

`moved` of the base doesn't tell these apart: two arms that sink within 2 s reach 66, a small wave the same. For dancing it's 0 at 10 pictures a second whatever they do, because it needs four pictures in 300 ms. The game doesn't use it with a camera.
