# Shape Up browser evidence

All players and joints here are synthetic. The room codes come from local fixtures. No camera images were captured.

- The [one-player](one-5-play.png) and [two-player](two-5-play.png) series follow the 1280×720 TV from introduction and camera setup to the rest. They also show the pause when camera input stops and the round resuming.
- The [two-player contact sheet](two-round-contact-sheet.png) samples a complete 67-second round. See [both mirror sides](two-mirrored-shapes.png), the [final reef](two-final-reef.png), a [bonk beside a perfect fit](two-result-bonk.png), a [through](two-result-through.png), and [one wall sinking while the other player clears theirs](two-result-sinks.png).
- Phone setup, second-device instructions, meet, play, and rest were checked at 320×568, 390×844, and 844×390. There was no horizontal overflow and all visible action buttons fit the viewport and met 44×44 px. The [390 px setup](phone-camera-390x844.png) and [1280 px TV setup](two-2-camera.png) show the same point in the flow.

## Verification

The tests on `abadf16` passed 100 checks across Shape Up, the body base, module loading, and far-guest privacy. The highest measured Shape Up frame used 961 drawing calls and 314 bytes. Simulations completed 40 seeded games per group of 1, 2, 5 and 8 joined phones with each of the two camera-player settings.

The picture series spans two visual passes. The full-round sheet and outcome captures show the revised score placement. The final standing-star test also checks that straight legs leave the star's leg rim unlit.

The phone fixture reports a camera page as available and sends synthetic poses through the local input route. The phone camera page on the PR base still recognizes Pier Run only. Live camera tracking, seated detection and Samsung TV rendering need hardware acceptance after the camera integration.
