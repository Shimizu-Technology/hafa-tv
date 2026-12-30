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

At 18° the idle rate for Low wings was 62.9%. Strong arms and all other revised prompts measured 0% idle fits at each tested error level. In the initial standing comparison with 5% per-joint leg dropout, all 24 standing models got a star and none of the 24 high-stool models did. The game still accepts one matching camera look within the scoring window.

## Second-review checks

- The figures stay in front of the [wall during the approach](two-review-mid-approach.png). The [resume capture](two-review-resume.png) shows the wall backing off after the camera input returns. The [switch](two-switch.png) and [golden cheer](two-golden-result.png) show the latest browser replay. The contact sheet above remains the record of the earlier round.
- With a phone tilted by up to 8° and jitter of about 0.6% of picture height, the model accepted 382 of 384 ten-degree leans and 0 of 384 upright attempts with the correct arm pose.
- At 5% leg-joint dropout across camera heights from 0.6 to 1.3 m, all 48 standing models got a star and none of the 48 chair or high-stool models did. Separate game-level tests held stars from 22° to 65° of spread and cleared the wall even when both feet left the picture.
- Game-level tests stop the camera or remove the player 1–1.5 seconds before contact. The restarted wall gives at least 2.15 seconds to make the pose. A player entering just before a wall arrived saw it sink when they missed, while the other lane scored.

## Third-review checks

- A held Perfect still scores through the tested 0.7–1.0 second camera dropouts before contact. A late arrival can earn Perfect or Through. A late miss still sinks without a bonk.
- After a short pause, a wall resumes at its last shown position. When it needs to make more room near contact, it glides back over 320 ms. The switch keeps its 3.5-second preview.
- Six deliberately reintroduced regressions all failed their targeted tests, covering late fits, fast leans, short pauses, switch preparation, the standing-star check, and the extension cap.

## Verification

The affected gate passed 144 tests on `562ce21`. The fullest measured frame used 1,099 drawing calls and 330 bytes. Tests cover raised arms, both lean directions with camera roll, a visible cutout and limb lights, partial and missing camera looks, a player sitting down mid-star, and a pair separating mid-round. The 320 seeded simulations covered 1, 2, 5 and 8 joined phones in both camera-player modes. The browser series predates the final timing changes.

The phone fixture reports a camera page as available and sends synthetic poses through the local input route. The phone camera page on the PR base still recognizes Pier Run only. Live camera tracking, seated detection and Samsung TV rendering need hardware acceptance after the camera integration.
