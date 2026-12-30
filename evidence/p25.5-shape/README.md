# Shape Up browser evidence

All players and joints are synthetic. The room codes come from local fixtures. No camera images were captured.

- The [two-player contact sheet](two-round-contact-sheet.png) follows all ten walls at 1280×720. It shows the [distant wall and pose guide](two-far-approach.png), the [second-half switch](two-switch.png), and the [golden finish](two-golden-result.png).
- The two-player series also shows [camera setup](two-2-camera.png), [countdown](two-4-count.png), [the shared pause](two-7-still.png), and [the rest](two-9-rest.png).
- The [one-player TV series](one-5-play.png), [390 px phone setup](phone-camera-390x844.png), and the isolated result captures are from the initial visual pass. Phone setup, second-device instructions, meet, play, and rest fit at 320×568, 390×844, and 844×390. No horizontal overflow was measured and the visible action buttons met 44×44 px.

## Pose comparison

A synthetic camera projected adult, child, broad adult, chair, and high-stool poses at 2.5, 3.25, and 4 metres. The comparison used rounded joints, jitter and missing hands. Each attempt could use the best of 11 camera looks. Strong arms replaces Low wings, so the old and new graders each received a model attempting its own prompt.

| Shape | Deliberate fits at 10° error, old → revised | At 18° | At 25° |
| --- | ---: | ---: | ---: |
| Arms up | 100% → 100% | 100% → 100% | 81.2% → 84.8% |
| Arms wide | 100% → 100% | 99.8% → 99.8% | 77.4% → 77.4% |
| Left arm up | 100% → 100% | 99.5% → 100% | 79.5% → 81.4% |
| Right arm up | 100% → 100% | 99.5% → 100% | 77.1% → 81.4% |
| Lean left | 100% → 100% | 96.2% → 96.2% | 73.3% → 73.3% |
| Lean right | 100% → 100% | 98.3% → 98.3% | 68.8% → 68.8% |
| Low wings → Strong arms | 100% → 100% | 99.8% → 100% | 71.7% → 100% |
| Star | 100% → 100% | 99.6% → 100% | 78.2% → 80.2% |

At 18° the idle rate for Low wings was 62.9%. Strong arms and all other revised prompts measured 0% idle fits at each tested error level. With 5% per-joint leg dropout, all 24 standing models got a star and none of the 24 high-stool models did. The game still accepts one matching camera look within the scoring window.

## Verification

The affected gate passed 126 tests on `fad70f8`. The fullest measured frame used 979 drawing calls and 330 bytes. Tests cover raised arms, both lean directions with camera roll, a visible cutout and limb lights, partial and missing camera looks, a player sitting down mid-star, and a pair separating mid-round. The 320 seeded simulations covered 1, 2, 5 and 8 joined phones in both camera-player modes. The new browser series uses the same rendering as that code revision.

The phone fixture reports a camera page as available and sends synthetic poses through the local input route. The phone camera page on the PR base still recognizes Pier Run only. Live camera tracking, seated detection and Samsung TV rendering need hardware acceptance after the camera integration.
