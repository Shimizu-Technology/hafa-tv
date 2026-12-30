# Body game camera

The images show the actual camera page on Chromium at 320 × 568, 390 × 844, 844 × 390, and 1280 × 720 CSS pixels. The stand-in supplies a Bubble Pop view and receives the camera input. A canvas supplies one or two copies of a generated person. The page uses the real camera worker, the pinned Lite model, and the real JPEG worker. These checks cover the phone page and the input boundary. Physical camera lenses, mobile Safari, and the game's TV painter need device and integration checks.

- The setup action was visible without scrolling at all four sizes. In the preview there was no horizontal overflow and there were no navigation toggles. The header gap was 4 px. Lens targets were at least 51 × 44 px.
- At 390 × 844 the Wide target stayed at (158, 724) and 65 × 44 px after the tap. The named wide camera was selected. After reopening the page, it restored Wide and the −90° correction.
- In the two-person browser run, the stand-in accepted the 69-integer packet through hello, play, and rest. One packet had format 2, width 133, a zero button, and raw nose x positions of 71% for A and 29% for B. The shared parser decoded the captured packets and reversed x, placing A on the left. The one-person packet, unseen joints, the loss threshold, and modulo jump counts are covered in the automated tests.

## Pose cost

Mac Chromium, CPU delegate, 640 × 480 synthetic frames. The harness sent the next bitmap as soon as the worker replied. Each row has 44 measured looks after eight warmups. The two-player input was identical for the two- and three-pose rows. Looks per second include bitmap transfer and the worker round trip. This benchmark measures the worker, with no camera frame-rate cap.

| Maximum poses | Subjects | All subjects found | Median model time | 95% model time | Looks/s |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 2 | 44/44 | 33.1 ms | 35.7 ms | 29.5 |
| 3 | 2 | 44/44 | 44.1 ms | 46.1 ms | 22.4 |
| 3 | 3 | 44/44 | 48.9 ms | 52.1 ms | 20.1 |

With the production timing check enabled, the slow three-subject run switched from three poses to two. The tracking layer still reserves two places. Its crossing test includes independently moving subjects and a third body.

## Subject size

Same generated subject, centered and scaled within the 640 × 480 frame, with two model poses available. Height is the median nose-to-ankle span where the subject was found. The unfound sizes are approximate spans based on the full image. This is a check on one test subject under even lighting.

| Scale | Approximate height in the picture | Subject found |
| ---: | ---: | ---: |
| 1.00 | 72% | 44/44 |
| 0.50 | 36% | 44/44 |
| 0.35 | 25% | 44/44 |
| 0.25 | 18% | 0/44 |
| 0.18 | 13% | 0/44 |
| 0.125 | 9% | 0/44 |

## Rotation-lock follow-up

With two generated subjects, the camera started upright and the source stayed 480 × 640 throughout. After each change, Chromium reached the new correction and the stand-in received a 69-integer format-2 packet with both players seen and a zero button.

| Source turn | Preview correction | Two-player recovery |
| ---: | ---: | ---: |
| 90° | −90° | 1,737 ms |
| −90° | 90° | 2,762 ms |
| 0° | 0° | 1,647 ms |

The raw nose x values were 71% and 29% at both sideways positions and 78% and 21% after the return. A stayed on the left in the reflected picture. The stacked branch passed all 165 affected tests after incorporating the rotation and seated hello review fixes.

## Shared-game review fixes

Seated and standing shared games now send side from the picture center or each player’s half. Tests cover a one-player return to center and two seated players. Two people entering from the same side get their matching places after standing apart in each other’s halves for 0.7 seconds during hello. The same crossing during play keeps their places. A duplicate detection within the single-player separation threshold leaves the other place empty.

At 844 × 390, the two-player setup measured 844 × 390 with no scrolling. The 44 px start button and outline switch both ended at y=378. The privacy line ended at y=374. In Chromium, a simulated Wide-lens refusal showed “Couldn’t switch cameras” and reopened Front. The next successful tap opened the rear Ultra Wide lens and saved Wide, with a named front ultra-wide lens also present. Automated cases cover startup fallback preserving the saved Wide choice across repeated camera updates.
