# The storybook look, with Coconut Bowling on it

The real game on a practice server and a signed-in TV page in headless Chrome at 1280x720, with a pretend person in front of a pretend camera. All names, faces and codes are made up. The QR codes go to `games.example.test`.

## Look first

- `game.mp4`: one whole short game, from the title to the results, a minute long. The camera's set-up is cut out. A headless browser has no loudspeaker, so the sound was added afterwards: the same two files, at the times the page started them. The music has one loudness here. In the game it's quieter while there's something to read.
- `compare-title.jpg`, `compare-throw.jpg`, `compare-strike.jpg`, `compare-results.jpg`: the trial on the left, the game on the right.
- `figure.mp4`: the figure alone in 17 movements, as a camera with 6, 10 and 30 looks a second sees them. The lines beside each are what the camera said, in whole percents and unsure about the last one. Two movements are joints recorded from free videos (`games/camera/README.md` names them). They have no hands or knees. The others are made up. `node games/try/moves.mjs out.mp4` makes it.

## Every moment

| | |
| --- | --- |
| 01, 02 | the title after a third of a second, and when it's all there |
| 03 | the countdown |
| 04 to 08 | whose turn with six players, a raised hand, aim, wind-up, a throw with the left |
| 09 to 14 | strike, split, spare, one still standing, gutter, and a gutter on a chair with reduced motion |
| 15, 16 | the last frame, and the moment after it |
| 17 | a guest left: their line is dim, and the others go on |
| 18 to 21 | the camera sees nobody, too near, the phone is slow, "Stop playing?" |
| 22 | how to throw, for somebody who waits for long |
| 23 to 25 | results: six with long names and a tie, three, one alone |

For 10 and 11 the practice server was told where the ball goes. For 23 and 24 it had most of the frames already. All other rolls came from the pretend arm.

## Numbers

Chrome, six times slower, without a graphics card. "Script" is the time our drawing code takes. "Painted" also has the dots: the browser had to finish each picture before the clock stopped, on the processor. A TV does that part with its graphics chip, so it's the worst case and not a forecast.

| Step of lightness | Calls, middle | 95 % under | Most | Script ms, middle | 95 % under | Painted ms, middle | 95 % under |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 all of it | 339 | 761 | 778 | 2.1 | 3.6 | 18.4 | 48.5 |
| 1 no specks or glints | 304 | 722 | 745 | 1.9 | 3.6 | 17.9 | 48.5 |
| 2 no second shadows, half the confetti | 306 | 475 | 674 | 2.0 | 3.4 | 17.8 | 48.1 |
| 3 the scenery stands still | 284 | 453 | 674 | 1.9 | 3.2 | 15.0 | 45.2 |
| 4 three quarters of the dots each way | 284 | 453 | 674 | 1.9 | 3.3 | 21.6 | 33.1 |

Two strikes with two players each time. Six players to the results: 344 calls in the middle and 966 at most, script 2.2 and 3.6 ms. The limits are 1,500 calls and 12 ms. The first picture of the title takes about 33 ms once.

What isn't gained: without a graphics chip step 4 is slower in the middle, because the browser has to make its smaller picture large again. It's only faster where it's worst, when the camera is close.

In that last run the TV page got one step lighter by itself, and the service wrote `gamesTvWent:bowling:frames=1313:median=24:p95=53:light=1`. At normal speed it wrote `median=17:p95=17:light=0`.

| Files of the game on the TV | Bytes |
| --- | --- |
| `screen.js` with the body's part and the base | 182,531 (58 KB on the way) |
| `screen.css`, `icon.svg` | 9,856 |
| `tune.mp3`, `sounds.mp3` | 615,481 |
| the letters, once for all games | 55,508 |

A little under 0.9 MB. The limit is 3.

## The figure

`games/storybook/storybook.test.mjs` follows all 17 movements at 6, 10 and 30 looks a second. No arm gets longer than it is, no joint goes further than 40 pixels in a sixtieth of a second, and whoever stands still travels less than one pixel a picture, although the camera's last percent is a guess. Before this test it was 2.7 for a hand.

What looking at the film changed: hands beside an elephant's or a lion's ears were hidden and now are in front of them, whoever turned round had crossed arms, a deep throw could look like sitting down, and hands trembled.

## Not proven

- Nobody has seen it on a real TV or played it with a real camera. The TV's own speed is what the new line in the log is for.
- No real person's thirteen joints were at hand. The recorded ones have six.
- The sounds were measured (tuning, loudness, the seam of the loop) and heard by nobody.
