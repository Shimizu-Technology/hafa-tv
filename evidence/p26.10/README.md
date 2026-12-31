# Silly Mirror

The TV captures are 1280 × 720. The camera pictures in them are drawings made for the test. The phone captures use a canvas stream of a drawn player and run the real camera page.

| Trick | Landscape, one | Landscape, two | Upright, one | Upright, two |
| --- | --- | --- | --- | --- |
| Hat shop | [Picture](1-hat-shop.png) | [Picture](2-hat-shop.png) | [Picture](upright-1-hat-shop.png) | [Picture](upright-2-hat-shop.png) |
| Stretch glass | [Picture](1-stretch-glass.png) | [Picture](2-stretch-glass.png) | [Picture](upright-1-stretch-glass.png) | [Picture](upright-2-stretch-glass.png) |
| Wavy glass | [Picture](1-wavy-glass.png) | [Picture](2-wavy-glass.png) | [Picture](upright-1-wavy-glass.png) | [Picture](upright-2-wavy-glass.png) |
| Light paint | [Picture](1-light-paint.png) | [Picture](2-light-paint.png) | [Picture](upright-1-light-paint.png) | [Picture](upright-2-light-paint.png) |
| Echo booth | [Picture](1-echo-booth.png) | [Picture](2-echo-booth.png) | [Picture](upright-1-echo-booth.png) | [Picture](upright-2-echo-booth.png) |
| Underwater | [Picture](1-underwater.png) | [Picture](2-underwater.png) | [Picture](upright-1-underwater.png) | [Picture](upright-2-underwater.png) |
| Four of you | [Picture](1-four-of-you.png) | [Picture](2-four-of-you.png) | [Picture](upright-1-four-of-you.png) | [Picture](upright-2-four-of-you.png) |
| Parrot perch | [Picture](1-parrot-perch.png) | [Picture](2-parrot-perch.png) | [Picture](upright-1-parrot-perch.png) | [Picture](upright-2-parrot-perch.png) |

With Outline only, the same props and effects follow the drawn players. See [Hat shop](2-outline-hat-shop.png), [Echo booth](2-outline-echo-booth.png), [Parrot perch](2-outline-parrot-perch.png) and [a seated player on a stool](2-outline-seated.png). The [round’s end](2-results.png) has one giggle total and drawn players.

Camera phone layouts at [390 × 844](phone-390x844.png), [320 × 568](phone-320x568.png) and [844 × 390](phone-844x390.png).

To reproduce the captures with headless Chromium:

```sh
SILLY_VISUAL=1 SILLY_EVIDENCE="$PWD/evidence/p26.10" nice -n 5 node --test --test-concurrency=1 \
  games/modules/silly/journey.test.mjs games/modules/silly/visual.test.mjs
```

## Measurements

Headless Chromium at 6× CPU slowdown, 24 decoded JPEGs per trick in the two-player scene. Times include decoding and drawing to the canvas. Drawing calls include the first render when joining during a trick. The largest measured live frame was 289 bytes against the 1,024-byte limit.

| Trick | Draw calls | p50 ms | p95 ms | Max ms |
| --- | ---: | ---: | ---: | ---: |
| Hat shop | 283 | 12.0 | 17.3 | 37.5 |
| Stretch glass | 281 | 12.3 | 17.1 | 17.1 |
| Wavy glass | 305 | 17.2 | 19.0 | 26.8 |
| Light paint | 523 | 17.9 | 20.0 | 20.6 |
| Echo booth | 300 | 11.6 | 13.0 | 14.1 |
| Underwater | 490 | 8.1 | 19.7 | 30.1 |
| Four of you | 315 | 11.3 | 14.8 | 15.9 |
| Parrot perch | 276 | 11.9 | 16.8 | 18.5 |

Two-player Light paint with Outline only peaked at 646 drawing calls and 53.5 ms. The drawing budget is 1,500 calls. The three measured JPEGs were 13,327 bytes landscape, 10,039 bytes portrait and 84,455 bytes with a synthetic noisy backdrop. The enforced ceiling is 98,304 bytes.

The hat and displayed head came from the same capture at 6, 12 and 30 synthetic looks per second. That gives 0 ms of relative lag at all three rates, with positions matching within 0.01 canvas pixel. In the signed-TV journey, 32 JPEGs matched the outline from the camera worker within 0.63% of picture width. The signed TV fetched exact pictures after 50, 150 and 300 ms delays. A browser-throttled 80 ms, 3 Mbit/s link delivered eight further pictures and 18.6 pose replies per second from a 20 fps fixture.

| Movement trial | Result |
| --- | --- |
| Deliberate play | 84 giggles |
| Continuous waving at four tested rates | 17–46 giggles |
| Standing still or holding both arms up | 0 giggles |
| Standing with recorded tremble at 1× and 1.5× | 0 hat changes, 1 parrot landing and 0 departures per trial. 0–3 giggles over the full round |
| Standing or seated 3D fixture with 1.5× jitter | 0 giggles in all 120 trials |
| Deliberate 3D movement with the display 300 ms late | 118/120 at 6 looks/s, 119/120 at 12 looks/s, 115/120 at 30 looks/s |

Physical camera-to-panel latency, home Wi-Fi and the household TV remain unmeasured.
