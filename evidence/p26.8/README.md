# Plug the Leaks

Chrome at 1280x720 with made-up people. No real camera, room or TV was used.

- `one-*.png`, `two-*.png`: every step of one round on the real pages (`node games/test-body.mjs leaks`, and with `--two`).
- [round-one.png](round-one.png), [round-two.png](round-two.png): drips, sawfish, octopus, great wave, the last holes, the way home.
- [motion.png](motion.png): a round every 0.3 seconds. [sitting.png](sitting.png), [little-motion.png](little-motion.png).
- [upright-phone.png](upright-phone.png): two close together before an upright phone, with narrower poses.
- [stool-with-legs.png](stool-with-legs.png): somebody on a high stool, with their legs in the picture.
- [one-arm.png](one-arm.png): somebody whose left arm nobody sees.
- [high-water.png](high-water.png): two people who don't do anything.
- `phone-choose-*.png`: the phone in three sizes.

## Plugs in a round

Four rounds each, through the shared body base, with late and trembling pictures. "Slow" takes 1.3 s to notice and 0.9 s to move.

| | One stands | One sits | Two stand | Two sit |
| --- | ---: | ---: | ---: | ---: |
| Good | 40.5 | 40.5 | 80.5 | 81.5 |
| Slow | 34.0 | 34.0 | 66.5 | 68.0 |
| Never moves | 0 | 0 | 1.0 | 0.5 |
| Arms straight up | 2.0 | 2.0 | 1.0 | 1.0 |
| Arms in a V | 10.5 | 13.0 | 18.0 | 22.8 |
| Arms out | 2.8 | 2.8 | 5.0 | 13.3 |
| Waves both hands | 9.8 | 9.0 | 15.0 | 12.5 |
| Swings both arms | 2.3 | 5.3 | 4.0 | 8.0 |

Good, but with a bad picture, one person: 500 ms late 38.0, six pictures a second 39.5, a small child far away 45.0. Two before an upright phone: 74.5.

One arm only, two rounds each, standing and on a chair the same: 31 when it's in a sling, 34 when nobody sees it.

The fullest frame, with the most the base ever puts around it, was 620 bytes. The most drawing calls in one picture were 987, with two people.
