# Silly Mirror

The TV captures are 1280 × 720. The camera pictures in them are drawings made for the test. The phone captures use a canvas stream of a drawn player and run the real camera page.

| Trick | One player | Two players |
| --- | --- | --- |
| Hat shop | [Picture](1-hat-shop.png) | [Picture](2-hat-shop.png) |
| Stretch glass | [Picture](1-stretch-glass.png) | [Picture](2-stretch-glass.png) |
| Wavy glass | [Picture](1-wavy-glass.png) | [Picture](2-wavy-glass.png) |
| Light paint | [Picture](1-light-paint.png) | [Picture](2-light-paint.png) |
| Echo booth | [Picture](1-echo-booth.png) | [Picture](2-echo-booth.png) |
| Underwater | [Picture](1-underwater.png) | [Picture](2-underwater.png) |
| Four of you | [Picture](1-four-of-you.png) | [Picture](2-four-of-you.png) |
| Parrot perch | [Picture](1-parrot-perch.png) | [Picture](2-parrot-perch.png) |

With Outline only, the same props and effects follow the drawn players. See [Hat shop](2-outline-hat-shop.png), [Echo booth](2-outline-echo-booth.png), [Parrot perch](2-outline-parrot-perch.png) and [a seated player on a stool](2-outline-seated.png). The [round’s end](2-results.png) has one giggle total and drawn players.

Camera phone layouts at [390 × 844](phone-390x844.png), [320 × 568](phone-320x568.png) and [844 × 390](phone-844x390.png).

To reproduce the captures with headless Chromium:

```sh
SILLY_VISUAL=1 SILLY_EVIDENCE="$PWD/evidence/p26.10" nice -n 5 node --test --test-concurrency=1 \
  games/modules/silly/journey.test.mjs games/modules/silly/visual.test.mjs
```

## Measurements

Headless Chromium at 6× CPU slowdown, 24 decoded JPEGs per trick in the two-player scene. Times include decoding and drawing to the canvas. Drawing calls include the first render when joining during a trick. The live frame topped out at 293 bytes against the 1,024-byte limit.

| Trick | Draw calls | p50 ms | p95 ms | Max ms |
| --- | ---: | ---: | ---: | ---: |
| Hat shop | 281 | 15.0 | 19.6 | 44.6 |
| Stretch glass | 281 | 13.7 | 18.9 | 19.6 |
| Wavy glass | 305 | 18.5 | 19.9 | 23.6 |
| Light paint | 523 | 19.1 | 22.5 | 22.9 |
| Echo booth | 300 | 13.3 | 16.4 | 17.1 |
| Underwater | 483 | 15.0 | 21.2 | 31.3 |
| Four of you | 315 | 12.8 | 16.7 | 18.4 |
| Parrot perch | 276 | 12.4 | 17.6 | 31.2 |

Two-player Light paint with Outline only peaked at 662 drawing calls and 30.3 ms. The drawing budget is 1,500 calls. The three measured JPEGs were 14,340 bytes landscape, 10,574 bytes portrait and 84,455 bytes with a synthetic noisy backdrop. The enforced ceiling is 98,304 bytes.

At 6, 12 and 30 synthetic looks per second, the hat used the same capture as the displayed head, giving 0 ms of relative lag at each rate. The test positions matched within 0.01 canvas pixel. In the signed-TV journey, 34 JPEGs matched the outline from the camera worker within 0.75% of picture width. Physical camera-to-panel latency and performance on the household TV remain unmeasured.
