# Pier Run camera

Chromium received a generated person from a canvas camera at the camera page's normal entry point. A local stand-in handled the room, camera seat, input, and mirror routes. The page ran the pinned Lite model in its real worker. The TV painter and physical phone were outside this run.

- The setup and rotation-lock pictures use 320 × 568, 390 × 844, 844 × 390, and 1280 × 720 CSS pixels. The smallest shown control was 44 px high. Horizontal overflow and navigation toggle counts were zero.
- The setup action began at y=451, 735, 316, and 611 px respectively. During the rotated preview, the video and outline bounds matched to within 0.01 px at 320, 844, and 1280 px.
- A portrait source sent width 75. The sideways source corrected in each direction. With picture uploads allowed, the opposite turn sent width 133, a nose at (50%, 14%) above the shoulder at (56%, 25%), and a 320 × 240 JPEG, with the shirt above the frame midpoint.
- With a `home-only` response, the setup proceeded to the upright outline and the phone gave the Tailscale instruction.
- The older report counted all HTTP refusals together. The API can refuse an expired round, an overtaken number, a missing live world or seat, or a rate-limited request. The baseline regular send interval falls below the server's per-seat limit. The earlier total cannot identify which reasons occurred. The new report counts server reasons by request type and stops input to a round on its first `old-round` answer.

## Rotation and seated follow-up

The confirmed angle stays in use through brief gaps. After three seconds without an upright body, or a second of clearly sideways or upside-down bodies, the camera searches again. Six of every ten looks still use the confirmed angle. At the confirmed angle the movement detector receives every body the model gives it, including cropped and bowed poses. The seated middle is taken after a settled stance and can change to a new settled spot during the hello. It stays fixed through play and rest.

These timings replay the repo’s recorded hop and lunge joints through the rotation gate and move detector. Each row uses ten gaps across the two recordings. The baseline ran the movement detector from `main` at `25cd5e6` on the same frames. Times include the injected gap and are measured from its first omitted look to the first recovered pose. The replay measures the camera logic’s extra delay without measuring a phone’s model inference or reacquisition.

| Injected gap | Main | Confirmed rotation | Added delay |
| ---: | ---: | ---: | ---: |
| 300 ms | 301–333 ms | 301–333 ms | 0 ms |
| 1,000 ms | 1,000–1,343 ms | 1,000–1,343 ms | 0 ms |

Replayed standing looks produced identical signs, crouches, jumps, and outlines with rotation enabled and with the rotation gate bypassed. A separate sequence based on the Pier Run camera fixture covered takeoffs, deep crouches, bows, and missing head and foot joints.

A Chromium check with the pinned model also removed the generated subject from a sideways source for each gap. The page reported the missing player, held the −90° correction, and showed the upright outline again when the subject returned. The 390 px screenshot shows the updated Tailscale copy.


## Laying down a phone already tracking upright

After 30 upright looks at 40 ms intervals, the fixture changes the body’s direction without changing the input dimensions. The tests vary how often the former angle sees the sideways body, lay the phone down each way, then return it upright. The ranges include both directions and returns.

| Former angle sees the sideways body | Time to the new angle |
| ---: | ---: |
| 100% | 1,200–1,400 ms |
| 50% | 1,280–1,480 ms |
| 10% | 1,760–1,960 ms |
| 0% | 3,160–3,360 ms |

An 800 ms sideways lean produced the same moves with the rotation gate enabled and bypassed. An upright player sharing the frame with a sideways body held the angle.

Chromium with the pinned model and a fixed 480 × 640 synthetic camera frame recovered in 1,454 ms when laid one way, 1,277 ms on the return, 1,264 ms when laid the other way, and 1,442 ms on the second return. The times run from changing the source content to the corrected preview and a seen player.

A two-subject replay with the pinned model and two pose slots exposed an empty first look after an angle change. When the second look found an upright body, the camera now takes one more look to confirm it. The fixture accepted the new angle at 1,560 ms after the source changed.


## Independent review follow-up

The simulated phone could be picked up from either side or turned straight to the other side, with the last accepted angle in use while the model checked. The upright angle also returned when a standing person replaced someone lying in the frame for two seconds. Before confirmation, cropped poses still go to the movement detector at the current angle.

| Simulated misses | Camera looks/s | Good looks retained | Worst trial |
| ---: | ---: | ---: | ---: |
| 43% | 30 | 32,790 of 32,794 | 99.80% |
| 55% | 30 | 25,849 of 25,861 | 99.63% |
| 43% | 12 | 13,146 of 13,150 | 99.48% |
| 55% | 12 | 10,344 of 10,356 | 99.06% |

Each row replays 32 seeded one-minute tracks. The rotation-free baseline retains each good look. These are simulated missed looks, independent of the subject-size measurements.

Tests drove Pier Run’s hello through the camera-input path. Leaning 25° or 32° to either side, held for 0.3, 0.5, or 1.5 seconds, left the seated middle where it was. The rest case changed the middle only after half a second with both arms raised and level shoulders. Outline-only preference takes precedence over the visible Tailscale note, and a subsequent picture refusal replaces the earlier reason in the report.

## Foreground player and seated hello

The largest body guides orientation, using shoulder width or torso length. The pose detector still receives all bodies. In tests with one or two players, the largest player held the angle with a smaller person lying behind them. The largest player also recovered the angle within two seconds when the sofa person entered first or stayed behind during a five-second absence.

The camera kept the first settled upright seat through the Pier Run hello, including 25° and 32° leans with shoulders tilted only 12° and 13°. A genuine seat change took 1.5 seconds upright at the new place. Both-arm recalibration in rest also checks that the head is over the hips when both hips are visible. A visible head above both hips held the current angle with a cropped shoulder.

## Comparable body sizes and tilted seats

At the browser angle, an upright player can hold the angle if they are at least three quarters the size of the largest body. At a turned angle, a clearly sideways player of that size keeps the search evidence through a brief missed look. An alternate gets one extra look when it has already seen an upright body. The one- and two-player fixtures covered the sofa person arriving before or after the player, and the player returning after five seconds, with a sofa figure at 1.0× and 1.2× and every tenth look at the player missing. A bigger figure with a cropped shoulder did not interrupt the upright player.

The first seated middle and the arms-up reset use level shoulders. Head-to-hip alignment is checked when replacing an existing middle during hello. The tests acquired the first seat and reset it in rest with seated offsets of 7°, 12°, and 16°, and with phone tilts of 8° and 12°.

The orientation tradeoff remains when a sideways phone shows two similarly sized people at right angles. The browser angle takes priority if a person there qualifies as upright.
