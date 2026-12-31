# Trying a game with bots

Plays a whole game with the real server, the real TV page and real phone pages, films it, and says what went wrong. Nothing here is served or installed.

```
node games/try/play.mjs sample-secret --players 5 --seconds 120 --film out/
```

You get `out/film.mp4` (the TV beside the phones), `out/pictures/` (each kind of stage twice, every screen, and one sheet of them all) and `out/numbers.json`. It exits with 1 when a check fails. The other switches are at the top of `play.mjs`.

No secret may be in anything a page was sent. The files every page gets (scripts, styles, drawings) are looked at once, by themselves: they fail when they have a whole phrase like "coconut crab", a coded secret or all the answers. A single ordinary word like "map" in a script proves nothing, so it's only listed, as `wordsInFiles` in `numbers.json`. Look at that list yourself.

Every other phone is in light mode and the rest in dark, so a picture of all screens shows both.

What the room says around a game (the list of games, who is playing) gives away neither a field nor a single word. One word of a longer secret isn't a failure either, because the question may have it too: those are listed as `piecesSent`.

A game that needs family photos gets made-up ones: the names in `sample-photos.test.mjs` or `data/sample.json` in its folder, and JPEG files at 12, 24, 48, 96 and 1280 pixels. Some are wide, some tall, square and very wide. They're in a folder like the one the control page's server writes, and the game server reads it as it reads the family's. It's a fail when the TV gets a sharper one than the round has come to, or none.

It needs `ffmpeg` for the film, and Playwright, which stays outside the repo:

```
npm install --prefix ~/.cache/hafa-tv-try playwright-core@1.64.1
~/.cache/hafa-tv-try/node_modules/.bin/playwright-core install chromium webkit
```

## A guest from far away

```
node games/try/far.mjs --game splash,fake
```

It prints the address of the page of somebody who plays from another house, with made-up people at home and a slow line. The messenger and the relay are the real ones, on this computer alone: nothing is opened. `--delay`, `--jitter` and the others are at the top of `far.mjs`.

The same through the program that would run at Cloudflare, in the runtime they use, still on this computer alone and without an account. `wrangler` stays outside the repo:

```
npm install --prefix ~/.cache/hafa-tv-try wrangler@4.177.0
node games/far/messenger/build.mjs --out ../messenger-build
openssl rand -base64 48 | tr -d '\n' > ../messenger-key
(cd ../messenger-build && printf 'HOUSE_KEY=%s\n' "$(cat ../messenger-key)" > .dev.vars &&
  ~/.cache/hafa-tv-try/node_modules/.bin/wrangler dev --local --ip 127.0.0.1 --port 8787)
node games/try/far.mjs --game splash --messenger http://127.0.0.1:8787 --key-file ../messenger-key
```

Never `wrangler deploy` from here.

## A whole evening

```
node games/try/evening.mjs --film out/
node games/try/evening.mjs --each --games year,photo --players 8 --pictures out/
```

The first plays six games in one room, with somebody reloading, leaving, coming late, locking a phone and opening a second tab. The second plays each game twice: choose it, change a setting, play, Play again, and Another game. A folder for each game has its pictures and numbers. The films are put together after the last game, because that work slows the server down so much that it thinks the TV is gone.

```
node games/try/evening.mjs --games match,draw,likely --players 2 --far 1 --webkit --pictures out/
```

With `--far 1` or `2` somebody plays from another house as well, through the real messenger and relay on this computer. The TV has to greet them, and after every game a wave goes from home and one comes back.

Every game is chosen on the TV with the arrows and OK, as somebody with the remote does. `--by control` uses the control page's private socket instead, and `--by both` takes turns. `play.mjs` has the same switch.

## All the branches together

```
node games/try/join.mjs --out ../all --push
```

Joins the newest head of every open branch of the party games, in the order at the top of `join.mjs`, checks it out in a new folder and puts it on `integration/p7-all-games`. Without `--push` it's built anew, which shows whether the branches still go together by themselves. With it the new heads are added to what is on that branch, and its history is never rewritten. It's never merged anywhere. When two branches change the same lines it stops and says which. `--settle` shows the lines, and a decision about them goes in `settled.mjs`. `--at <branch>=<commit>` takes that commit and not the newest one.

## Without a browser

```
node games/try/simulate.mjs sample-secret --games 2000
```

Two thousand games for every number of players, on a clock that jumps. It checks that every game ends, is never stuck, takes as long as it should, gives the right points and tells nobody a secret, and shows how often each seat and each type of person wins (1 is what luck would give). The last kind of game is an evening: three games in the same room, with people leaving, coming late and the game ended early. A problem comes with the number that plays that one game again. `each.test.mjs` plays 40 of each game in every test run with the fewest players, 5 and 8, and 10 with the other numbers.

## Trouble

`play.mjs <game> --trouble lock`, or `all`, or some of them with commas. Each is one game with one thing going wrong, and a pass or a fail for each thing that must hold. A trouble that couldn't be tried, because the game was over or had moved on every time, is a fail and never a pass:

| | |
|---|---|
| `lock` | a phone is locked for 20 s |
| `off-wifi` | a phone is off the Wi-Fi for 30 s |
| `reload` | a phone is reloaded: before an answer, right after one, and with points |
| `second-tab` | the game is opened in a second tab with a tap on its way. The old tab controls nothing and the tap counts once |
| `leaver` | somebody closes the page, and somebody is taken out from the Control page |
| `latecomer` | somebody comes in the middle. They may wait up to 240 s for their first turn |
| `tv-stops-reading` | the TV stays signed in but takes nothing out of its stream until the next round. It never goes back or stays on something old |
| `standstill` | the server's process is stopped for 0.6 s and for 5 s in the middle of a round, between two steps and within one. The game goes on where it was, for everybody |
| `photo-hidden` | in a game with family photos, somebody takes the one on the TV out of the games. Within 10 s the game shows another, and the picture isn't there any more |

In a live game a round is one stage with nothing to tap, so there `reload` is once in a round and once with points, `second-tab` has a thumb on the old tab's pad, and "plays on" means a thumb that counted.

Give a short game more rounds with `--set`, or it's over before they're back.

## Teaching the bots your game

Without help the bots tap anything they can. To make them play properly, put `bot.test.mjs` in your game's folder. The loader refuses files it doesn't know, except tests, so this name keeps the bot from ever being served or installed. `node --test` opens it too, so it must do nothing by itself: only export. Copy `games/try/bots/sample-secret.mjs`:

| | |
|---|---|
| `choose({ view, state, id, me, seats })` | What this player does now: `['vote', { entry: 2 }]`, or null to wait. `view` is what their phone got, `state` your game's whole state, to know what's right. `me.knows()` says whether this person gets it right this time, `me.pick(n)` is a number below n, `me.chance(0.1)` is true one time in ten |
| `press(hand, action, fields, view)` | The same thing done on the page: `hand.tap(where)`, `hand.write(where, text)`, `hand.hold(where, ms)`, `hand.drag(where, [[0.5, 0.5], [0.9, 0.5]], ms)`. `where` is a CSS selector or a Playwright locator. Every one waits the 200 to 400 ms a person needs. `hand.page` is there for the rest |
| `secrets(state)` | What nobody may have been sent yet: `{ text: 'coconut crab', knows: ['p2'] }` for words, `{ field: 'by' }` for a name in a view. Add `tv: true` when the TV may show it, and `wholeOnly: true` to a phrase of ordinary words ("Brushing your teeth"), so that only the whole phrase counts and not "your" and "teeth" apart. A secret is over when it's no longer in the list |
| `look(view)` | Optional: a name for the stage on the TV, for the pictures. `view.step` when you leave it out |
| `points(state)` | Optional: right after a round is shown, the points it should have given, worked out again from scratch. Null at any other time: then any change of the scores is a fault, also in the middle of a round. `undefined` when it can't be worked out. Its second argument is the state just before |
| `pace` | Optional: how long people take at a step, `{ clue: [4, 13] }` in seconds. The name is the one from `look`, or else `view.step`. Slow people take longer and good ones less. Any other step keeps the usual time |
| `length` | Optional: `[shortest, longest]` in seconds, the band 95 of 100 games must be in |

A live game has `steer({ view, state, scene, frame, id, me })` instead of `choose` and `press`: where this player's thumb is now, as `{ x, y, down }` from -1 to 1, or null for no thumb. `scene` and `frame` are what the TV got last. `button` is the selector of the second button, and `slide: true` goes with a pad that slides. A game with a button between its rounds has `choose` and `press` as well. Copy `games/try/bots/dots.mjs`.

In real pages it's also a fail when a button is refused three times in one stage, whatever was chosen, when a command is answered with 400, and when a page asks for a file that isn't there. Points in the very last step, from the last round into the results, are only checked by `simulate.mjs`.

People come in five types: normal, good, slow, wanders (puts the phone down now and then) and little (a little player). `--types good,slow,little` seats them in that order.
