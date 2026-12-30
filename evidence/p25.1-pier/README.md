# Pier Run after its first evening

Only made-up joints and the game's own figure. `tv-1280-*` and `phone-*` are the real pages of the test server in Chromium; the others are the TV's own drawing at 1280x720, fed by the rules of the game.

- `film-*.png`: one obstacle each, every 67 ms, with the time from when it's here by the rules. The figure is painted a frame ahead of the pier, as on the TV.
  - `film-jump.png`: a jump 200 ms before, told 150 ms late (Normal). `film-early.png`: a jump 600 ms before (Easy). The figure stays up until the log is gone.
  - `film-duck.png`: a duck told 150 ms late (Normal). `film-aside.png`: a step to the side, and back early (Fast).
  - `film-bump.png` and `film-knock.png`: somebody just stands. It comes slower at the end, and the bump is where the obstacle is.
  - `film-lost.png`: nobody seen from 450 ms before to 400 ms after. The branch lifts away before it's there, and stays away.
- `middle.png`: "To the middle" in the 3-2-1, at the start, in a rest, and for somebody who sits at the side of the picture.
- `getting-ready-lying.png`: a phone that lies on its side, while the camera gets ready.
