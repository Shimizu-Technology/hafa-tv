# Trying a game with bots

Plays a whole game with the real server, the real TV page and real phone pages, films it, and says what went wrong. Nothing here is served or installed.

```
node games/try/play.mjs sample-secret --players 5 --seconds 120 --film out/
```

You get `out/film.mp4` (the TV beside the phones), `out/pictures/` (each kind of stage twice, every screen, and one sheet of them all) and `out/numbers.json`. It exits with 1 when a check fails. The other switches are at the top of `play.mjs`.

It needs `ffmpeg` for the film, and Playwright, which stays outside the repo:

```
npm install --prefix ~/.cache/hafa-tv-try playwright-core@1.64.1
~/.cache/hafa-tv-try/node_modules/.bin/playwright-core install chromium webkit
```

## Teaching the bots your game

Without help the bots tap anything they can. To make them play properly, put `bot.test.mjs` in your game's folder. (It ends in `.test.mjs` because the loader leaves those files alone: they're never served and never installed.) Copy `games/try/bots/sample-secret.mjs`. It exports one object:

| | |
|---|---|
| `choose({ view, state, id, me, seats })` | What this player does now: `['vote', { entry: 2 }]`, or null to wait. `view` is what their phone got, `state` your game's whole state, to know what's right. `me.knows()` says whether this person gets it right this time, `me.pick(n)` is a number below n, `me.chance(0.1)` is true one time in ten |
| `press(hand, action, fields, view)` | The same thing done on the page: `hand.tap(where)`, `hand.write(where, text)`, `hand.hold(where, ms)`, `hand.drag(where, [[0.5, 0.5], [0.9, 0.5]], ms)`. `where` is a CSS selector or a Playwright locator. Every one waits the 200 to 400 ms a person needs. `hand.page` is there for the rest |
| `secrets(state)` | What nobody may have been sent yet: `{ text: 'coconut crab', knows: ['p2'] }` for words, `{ field: 'by' }` for a name in a view. Add `tv: true` when the TV may show it. A secret is over when it's no longer in the list |
| `look(view)` | Optional: a name for the stage on the TV, for the pictures. `view.step` when you leave it out |
| `points(state)` | Optional: right after a round is shown, the points it should have given, worked out again from scratch. Null at any other time |
| `length` | Optional: `[shortest, longest]` in seconds, the band 95 of 100 games must be in |

People come in five types: normal, good, slow, wanders (puts the phone down now and then) and little (a little player). `--types good,slow,little` seats them in that order.
