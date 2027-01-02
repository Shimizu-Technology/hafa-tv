# Writing a game

A game is one folder, `games/modules/<id>/`, and one entry in `games/far/list.mjs` (see "Players far away"). Nothing else is outside it. The room does the seats, the crown, scores, Skip, leaving, coming back and the results. You write the rules and two panels.

**Start by copying `games/samples/sample-secret/`**, a whole game in about 400 lines. The exact contract is the comment at the top of `games/module-game.mjs`.

| File | What it is |
|---|---|
| `game.json` | Title, goal, group and place on the shelf, fewest players, up to 3 settings, and every other file by name. A file that isn't listed keeps the game from loading. `"points": false` for a game without points |
| `rules.mjs` | The rules: pure functions, no clock, no files |
| `phone.js`, `phone.css` | The panel on each phone |
| `screen.js`, `screen.css` | The panel on the TV |
| `icon.svg` | The game's picture, 256 by 256, plain shapes like those in `games/art/`. The TV, the phones and the control page all take it from here |
| `data/*.json` | Words and questions, under `server`: only `start` gets them, as `data.<file name>` |
| `*.test.mjs` | Tests. Not listed, never served |
| `sound/` | For a body game: its `m4a` files, up to 3 MB together and listed in `tv`. The scripts and notes they're made with stay in here too, not listed and never served |

## Settings

Up to 3 rows in `"options"`. A row that only matters with one choice in a row above it says so, and is hidden on every screen until then:

```json
"options": [
  { "key": "play", "label": "Play", "value": "together", "values": [{ "value": "together", "label": "Together" }, { "value": "solo", "label": "For yourself" }] },
  { "key": "rivals", "label": "Computer players", "when": { "play": "solo" }, "value": "alone", "values": [{ "value": "alone", "label": "When alone" }, { "value": "friends", "label": "Always" }] }
]
```

Your rules still get the hidden row's value in `options`, as it was last chosen.

`"hidden": ["fixed"]` in a row lists values that no screen shows, for tests and demos. A row of levels has `"reached": true`, and its values are `level-1`, `level-2` and so on, 16 at most, after one for going on: it shows the levels that somebody who's in has reached, and isn't there before the second. Rules that say how far somebody is export `reached`: `module-game.mjs` has all of it. For a body game `withLevels` in `games/levels.mjs` does it, as in Lantern Run and Shape Up.

## The shelf, and the moment before the game

Both come from `game.json`. No page has a line for your game.

- **`"goal"`**: what to do, in at most 40 letters and better 8 words: "Bump them off the island!" Every screen shows it before the game.
- **`"group"`** is `little`, `everyone` or `grown`, and **`"order"`** the place in it, 1 to 999, the smallest first. The games there are count in tens (`grep '"order"' games/modules/*/game.json`; Picture Match-Up is 20 in `little`, Draw and Guess 30 in `everyone`), so there's room between them. With the same number the title decides.
- **`"doing"`** is optional: who does what, and with what, for each `phase` or `step` of your `tv` view, in at most 60 letters. The TV shows it at the top left for as long as the game is on: `"doing": { "write": "Everybody: type a fake answer on your phone" }`. `{actorId}` in it becomes the name of the player whose id your view has in that field. A step it doesn't name says "Everybody: watch the TV". Without `doing` the line comes from `kind` and `thumb`.
- **A live game has no how-to in front of it.** Start with `step: 'ready'` and show the goal, a thumb on a phone with what it does, and everybody in their colour. The first time the room keeps that screen for at least 10 seconds, and OK goes on (it asks your `skip`).
- **How many really play** is said in the same words on every screen (`factsOf()` in `games/shelf.mjs`). With phones it's `players`: "2 to 8 players". In front of the camera a few play and the rest cheer, so a game with `"body"` also needs **`"plays"`**: `{ "most": 2, "how": "at-a-time" }` is "1 or 2 at a time", and `{ "most": 6, "how": "turns" }` is "1 to 6, take turns". Say only what's true: play it once and count.
- **`"camera": true`** is for a game that uses the camera without `"body"`, as Pier Run does. It needs `"plays"` too. Whether there's a camera decides which of the two parts of the list the game is in.
- **`"alone": true`** when it's real fun for one person: there's the computer, a best score or something to make. Then it's under "Just me". A quiz with nobody to beat isn't.
- **`"shelf": false`** hides a game that isn't ready. The server gives it to no room, page, list or remote, so nobody can see, choose or start it, also not by its name. It stays installed for the demo on the TV ("A demo on the TV" in `games/README.md`), for tests and for `games/try`. Take the line out, and it's a game like any other. `games/hidden.test.mjs` tries every door.
- `games/shelf.test.mjs` has a line for every game with what it says here. Add yours.
- **`"howTo"`** is optional, for a game with turns: the small moving drawing beside the goal. Without it that's your icon on a phone with a thumb on the button. With it, show the phone and what's tapped on it. `games/art/how-phone-….svg` has a card, choices, a dial, a drawing, people, a button and a text, and `how-thumb` is the thumb:

```json
"howTo": [
  { "picture": "how-phone-choices", "size": 92, "x": 50, "y": 50, "move": "still" },
  { "picture": "how-thumb", "size": 36, "x": 66, "y": 80, "move": "bob" }
]
```

One to eight pictures on a square, the last on top. `x` and `y` are the picture's middle and `size` its width, all in percent of the square. `picture` is your icon, an svg you list under both `phone` and `tv`, or a name from `games/art/`. `later` starts it a little after the others.

| `move` | |
|---|---|
| `still`, `bob`, `hop` | Stands, breathes, jumps |
| `sway`, `glide`, `cross` | Side to side, side to side with a tilt, all the way through |
| `drop` | Falls about its own height, again and again |
| `turn`, `grow`, `blink` | Goes round, gets bigger and smaller, fades and comes back |
| `bump-left`, `bump-right` | Two that knock into each other: the left one and the right one |

With reduced motion every picture stands where you put it, so the drawing must make sense like that too.

## Who plays, and taking turns

Who plays is somebody of the house or a guest, and not a phone. They're switched on with one press, on the TV, on a phone or on the family's page, and the screen before a game shows them. **Your game does nothing for that screen.** It comes from `game.json`, with at most two of your rows: `people` first if you have it.

- **A game on the phones** has only people with a phone in it, as before.
- **A game in front of the camera** has everybody who's in, with or without a phone. `seat.person` says who it is, and is the same when somebody of the house gets another name, or goes and comes back with another `id`. Whoever takes the place of somebody who's off the list has another one, and so does every guest who comes in, also the same one again. Only compare it: it says nothing else. A seat with `remote: true` is a phone that belongs to nobody: it may be the camera, and never plays, scores or stands in the results.
- **`seat.phone`** says whether somebody has a phone of their own. Only somebody with one can be asked for their thumb.
- **With nobody in, no seat has a `person`**, and the game goes on as it always did, for whoever stands there.

**A body game gets its turns from `games/body/`.** Turns, names, "Next: …", the best of each and the places are all there. Use the `people` row of the sample as it is: `one` or `two` at once. Two people who come in put it to `two` by themselves, until somebody chooses.

**Any other game with a camera** takes them from `games/turns.mjs`. Pier Run is the example:

```js
import { newTurns, nextAfter, tookTurn, upNow, withOne, without } from '../../turns.mjs'

// start: `turns` is null while nobody is in.
turns: seats.some(({ person }) => person) ? newTurns(seats.filter(({ remote }) => !remote).map(({ id }) => id), 1) : null,
up: upNow(turns)             // whose round begins: one or two ids, the left one first
turns = tookTurn(turns, up)  // when it's over, and also when it's skipped
turns = withOne(turns, id)   // `seat`, somebody came
turns = without(turns, id)   // `seat`, somebody left. null without anybody
```

- **Everybody gets as many turns as everybody else.** `roundsFor(turns, most)` is how many rounds that makes, and `isLastOf(turns, round, most)` says which is the last.
- **Your `tv` view has `up` and `next`**, both lists of ids: who plays now, or just has in a rest, and who comes after them. Take `next` from `nextAfter(turns, up, round, most)`: it's empty after the last round and when the same ones go again. The line at the top of the TV says both by itself. A panel that shows who plays itself, beside them, says `namesUp: true` to `HafaGames.add`, and then that line only says the round. Body games do that by themselves, but for one that draws its whole run itself (`ownsPlay`): there the line at the top says it. Say "Next: …" in your own rest as well, large: that's when they have to get up.
- **Let the next ones find their place** before their round, as at the beginning. They don't stand where the ones before them stood.
- **When the camera can't be used** and a thumb plays instead, `withThumb(turns, seats, thumb, took)` gives the turns: everybody with a phone plays on their own, and whoever has none is handed the one that plays. `lateTurns(seats, player, camera, sides)` begins the turns when the first person says that they're in during a game.
- **Places at the end:** `standings: placesOf(best)` with what each reached, and `place: null` with the note "No turn this time" for whoever had none. Such a standing has a `score`, also in a game without points.
- **Little ones** get the same places as everybody. Don't say who was last, and show no list of scores during a round.

## Rules

Every function gets the state and returns `{ state, points, window, reply, used, keep }`, or `{ refuse }` when a tap isn't allowed. What catches people out:

- **`window: true` starts a new stage.** Return it whenever the screens ask something new. Taps made for the screen before are then refused. It's also how the same tap can count twice (as in "Got it!", next word, "Got it!"): without it a repeat is taken for a lost answer and gets the old reply.
- **Give points when the answer is shown, not when someone taps.** Scores are on every screen, so an early point gives the answer away.
- **Send secrets only from `phone`, and only to the right player.** `tv` and `phone` choose what leaves the server. Build a view from the fields you want to show; don't copy the state and delete from it.
- **Fix who plays when a round starts** (`whoPlays` in `games/rounds.mjs`). Whoever isn't in it gets `null` from `phone`, and their phone says "You're in next".
- **In `seat`, check whether you're still waiting for anybody** (`allDone`). In `act`, check the same after each answer.
- **Votes go by number**, into a list in your state, so nobody can send a name or an id.
- **A player's colour is their `colorSlot`**, 0 to 7, on every seat in the rules, and on each of `players` and `you` in the panels. It's theirs from joining until they leave. Never take the colour from the place in `seats` or `players`: when somebody leaves, everyone after them moves up. Someone who joins later may get the colour of someone who left.
- **Little player:** read `seat.little` when a round starts and give one or two gentle helps. Never mark it on the TV.
- **Don't ask the same thing twice in an evening.** Return `used: ['q12']` when a round shows it, not at the start of the game, so a game that ends early uses up nothing it didn't show. The next game's `start` gets the ids as `used`, the oldest first, also after End game and in a new room. The server keeps each game's last 300 in memory, forgets them once the game has used nothing for 12 hours, and sends them to no screen. **With too few unused ones left, take those, then start the list again from the front of `used`:** `[...fresh, ...used].slice(0, rounds)` in the sample.
- **End with one clear moment:** `finished` returns `{ moment: { text } }`, saying why the winner won. Points decide the places unless you return `standings`. **A team won?** Add `title`, at most 24 letters: `{ title: 'Coral team wins!', text: '3 to 2', ids: [everyone in it] }`. Without it, everybody in first place "tied". While the game goes on, return `null`: nothing at all is an error. A game that exports `namesPeople = true` can say who it's about in `title` and `text`: a list of words and `{ id, or }`, as in `[{ id: 'p2', or: 'Player 2' }, ' wins!']`. The server puts the name there, or `or` for somebody without one, and the rules never hear it. Its text can have 160 letters, and its TV panel gets `names`, `{ id: name }` of those who have left.
- **Too few players left ends the game early.** Then `finished(state, { seats, early })` is asked once more, with `early: true` and only the people still there in `seats`. Return the moment and the notes for what was played so far. A skipped round wasn't played. `null` shows just the points so far.
- **A game without points** says `"points": false` in `game.json`, for example because points would give away who voted for whom. Then `points` and a `place` are errors, every `score` in a view is `null`, and the results show each player's `note` in the order people sit. Give everyone one.
- **No `await` at the top of `rules.mjs`.** The server waits for every game before it opens, so one that never ends keeps all of them from starting.

## Panels

Both are `{ mount(root, ctx), update(view), unmount() }`. `update` gets what `tv` or `phone` returned, plus `players`, `stageNumber`, `timeLeftMs`, and on a phone `you`. The page draws the title, the timer (from `durationMs`), the small label (from `pill`), the score and Skip. If a panel throws, it's replaced by "This game had a problem".

| Phone `ctx` | |
|---|---|
| `act(name)` | Call it **when you make the button**: it notes the stage. It returns `send(fields)`, which resolves to `{ ok, reply }` or `{ ok: false, code }` and tries again by itself when an answer is lost |
| `ask(question, yes, more)` | A question box. Resolves to true for yes, and to false if the stage changes first |
| `art(key)` | A picture from `games/art/`, or your own: `art('boat.svg')` |
| `name(player)`, `el(tag, class, text)`, `buzz()`, `little` | Name or animal, a new element, a short buzz, whether this is a little player |
| `reducedMotion` | True for someone who asked for less movement: leave out shakes, flashes and flying things |

| TV `ctx` | |
|---|---|
| `strip({ done, points })` | Everyone along the bottom, with a tick for each id in `done` and "+2" for each in `points` |
| `art`, `name`, `el`, `reducedMotion` | As on the phone |
| `joinCode(wide)` | For a game that asks for one more phone: `{ letters, picture }`, the code to scan about `wide` pixels large, and your style says how large it's shown. `null` when nobody can come in |
| `cameraCode(wide)` | The same with `{ key, picture }`, for the code that makes a phone or iPad the house's camera. `null` when there is one, or on a server without the camera's page |
| `house` | What the TV says while the house's camera isn't on yet: `waits(view)`, `keyOf` and `fill` (`games/screen/house-camera.js`). Body games and Pier Run have it already. On the phone it's `camera` (`games/public/house-camera.js`) |

- **On the phone, make things anew only when `view.stageNumber` changes**, and update them in place otherwise. `update` runs whenever anybody does anything, and drawing all of it again loses what's being typed.
- Show something at once on every tap, before the answer comes back.
- Text goes in with `el` or `textContent`, never as HTML. No inline styles in HTML and nothing from another address: the pages refuse both.
- Every CSS rule starts with `.game-<id>`.
- The TV's browser is old. In `screen.js` use `var` and `function`, no arrow functions or template strings, and end with `HafaGames.add('<id>', { mount: …, update: …, unmount: … })`. In `screen.css` no `gap`, `inset` or `position: fixed`, sizes in `vw` and `vh`, and no text under `1.25vw`.

## Family photos

A game that plays with the photos the family chose says `"needs": ["photos"]` in `game.json`. `games/modules/photo/`, `games/modules/year/` and `games/modules/foggy/`, which is played in front of a camera, are the three there are.

- `start` and `advance` also get `photos`, a list of `{ id, kind, name, year }`, and `year`, the calendar year it is now. `kind` is `person`, `place` or `event`, and a photo's `year` is a number or `null`.
- `rules.mjs` exports three more functions. `checkPhotos(photos, year)` says whether the game can start with these. When it can't, `photosNeeded(photos, year)` returns `{ more, what }`, such as `{ more: 1, what: '1 more photo with a year' }`, and every screen says `what`. `photos(state, { seats, photos, year, now, random })` is asked whenever the list changes: a photo that isn't in it any more must be gone from both views.
- `tv` returns `photoId` and `photoStep`, from 0, a blur, to 4, sharp. Only that one picture can be loaded, and only by the TV. The panel gets it with `ctx.photo(photoId, photoStep)`. The `photoId` a panel sees is a random one for this round.
- **`phone` never returns `photoId`, or a name or year that's still to be guessed**, except as one of the choices. It may say how far the round is: Photo Reveal's phones get `photoStep` for the points. `tv` doesn't return the answer before it's shown either.
- **A choice must be written the same way whether it's the answer or not.** Two photos may say "Uncle Bo" and "uncle bo". `gameNameKey` in `game-names.mjs` says whether two names are the same, and Photo Reveal uses one spelling for each.
- **In front of a camera** nothing of this changes: a photo and its names stay in the room's state and in `tv`, and never go into the world, a frame or `show`, which carry only numbers. `screen.js` loads the photo of its `view(view)` (below) and no other. `games/modules/foggy/photos.test.mjs` holds a game to it.
- `node games/try/play.mjs <id>` plays it in real pages with drawn pictures and made-up names. `--trouble photo-hidden` takes a photo away in the middle.

## Players far away

Somebody may one day play from another house. What such a player gets is copied by a list, `games/far/list.mjs`, and what isn't on it stays at home. So every game needs an entry there, and `games/far/list.test.mjs` fails until it has one:

- `AT_HOME`: only the living room can play it. It doesn't start while such a guest is in. A game with family photos is always one of these.
- Or `{ tv, phone, replies, scene, stays }`: every name in what `tv`, `phone`, `scene` and your replies return, with what kind of thing it is. `stays` has the names that aren't for them.
- **A new field in a view needs a line in the list too.** The test names the ones that are missing, plays the game with guests who know nothing but what they were sent, and looks for names from home in it.
- Never put a person's name in a view. You don't get any: the pages look them up by id.
- A guest's hello and everybody's waves may only come between rounds, or in a game of turns. `games/far/pauses.mjs` has your steps for that, by the `phase`, `step` or `stage` your `tv` returns, and `games/far/pauses.test.mjs` fails until each step is either there or in its own list of busy ones.
- Their page uses your phone panel as it is. It has no TV: where your panel says "Look at the TV!", ask `ctx.far` and say something else. `ctx.keys` is true on a computer, where a live game is steered with the arrow keys.
- In a live game your TV painter draws their picture too. Only there the view has `you.id`, the player it's drawn for, so that you can mark whose crab it is. The TV at home never has it.

## Live games

A game where thumbs move things on the TV has `"kind": "live"`. Copy `games/samples/dots/`. Everything above holds, and `rules.mjs` exports five more functions. A live round is a **world** that runs beside the room, 30 steps a second:

| Function | |
|---|---|
| `world(state, { seats, random })` | The world a stage starts with, or `null` for a stage without a live round, such as a countdown or the scores. Asked once for every new stage |
| `step(world, inputs, random, state)` | The next world. It may change the one it got and return that. `state` is your game's state in the room as it is now, for a world that has to hear of something only the room knows. Most need none of it |
| `frame(world, since)` | Numbers only, nested lists are fine, at most 1 KiB, or your test stops: where things are now, and what changed **after** step `since` |
| `scene(world)` | Everything the TV needs to start from nothing, the painted floor too. At most 32 KiB, the numbers of its frame included |
| `over(world)` | `null`, or the outcome as plain data |
| `note(world, id)` | Only if you need it. What this one player's phone may know right now: `null`, or 1 to 6 whole numbers. More below |
| `tell(world)` | Only if you need it. What the room must hear before the round is over: `null`, or a whole number. More below |

- **`inputs[id]` is `{ x, y, held, button, pressed, away, more, moreMs }`** for everyone in the room; whoever isn't in it has left. Somebody who came and left between two steps is in one step all the same, `away`: so a world that adds people as they come has them in the same order as your `seat`. `x` and `y` go from -1 to 1, y down, and together they are never longer than 1. `held` is a thumb on the pad and `button` the button being down. `pressed` is true for one step per press, also a very quick one. Two thumbs on the button are two presses, also when one is still there: between two presses there's always a step with `button` false. Half a second of silence is hands off. `more` is the latest extra list from this local seat, or `null` if omitted or at least 500 ms old. It has 1 to 40 whole numbers from -1000 to 1000, and up to 72 from the camera of a body game. That's all the server checks: a page can send fewer or others than yours does, so your world checks what it needs. `moreMs` is how many ms ago that list came, or `null` without one. It starts over with each request, also when the numbers are the same, and grows while nothing new comes. Off-island guests only send ordinary thumbs.
- **A power during a live round is the pad's button**, `inputs[id].pressed`. `act` works on the state, which a running world never sees: keep it for taps outside live rounds, such as "I'm ready".
- **When a world is over, the room calls `advance` with its `outcome`.** Give the points there. Return `null` from `deadline` while a round is live. A round over 150 s is ended as an error, and so are a world that throws and three steps in a row that each use the processor for over 500 ms. A step has 33 ms; slower ones slow the round down.
- **`step` has no clock and no chance of its own:** count your steps, and use the `random` it gets. The same seed and thumbs then play the same round again.
- Changes such as paint: keep them in the world with their step for 31 steps, and let `frame` send those after `since`. Send shapes, not cells, such as a circle, and test the busiest moment: everyone at once. Round your numbers.
- A new stage throws the world away. In `seat`, don't return `window: true` during a live round unless the round should end.

**Phone:** `ctx.input.pad(surface, { button, slide, below })` once, when you make the panel. The centre is where the thumb lands; make `surface` as big as you can. `slide: true` gives only `x`, the place across the surface. `button` is an element of yours. `below` is the last line of words on the surface: at rest the ring stands under it, and `rest()` of what you get back puts it right when the words grow.

Everybody sets for themselves how far their thumb goes, in five steps from Calm to Quick, before the game and in "…" during it (`FEELS` in `games/live/phone.js`). So:

- Take 0.7 as full speed, as Color Splash and Crab Sumo do, and not 1: the soft start and the long way end there.
- Say in `game.json` what your pad is for: `"thumb": "slide"` for a sliding pad, `"none"` for a live game without a pad. Without it it's `"steer"`. The setting that's shown is that one's.
- If your phone page draws where a sliding thumb takes something, ask `ctx.input.wide()` each time: on the pad, `x` is that times the way from the middle to the edge.

**Extra input:** A local page can call `createThumb({ …, sendGapMs })` and `thumb.more(read)`. The gap defaults to 50 ms. For a camera sending 30 looks a second, use `sendGapMs: 33`. The reader is asked when a request leaves, even when nothing else changed, so it can include the sample's age. When it returns `null`, there is no extra input to send. `thumb.more(null)` stops asking, and `thumb.release()` lets go of everything.

**A note for one phone:** a phone hears nothing from a running round, so nobody has to look down. When one player's page must change in the middle of it, such as "In! 2 strokes" or "Throw!" for a ghost, export `note(world, id)` and give the panel a `note(numbers)`. Dots shows how much of the floor is yours.

- It's `null` for whoever has nothing to know, isn't in the round or came late, or 1 to 6 whole numbers from -1,000,000 to 1,000,000. It only reads the world. It's asked often, so keep it quick.
- It goes to that player's phone and no other, only when it changed, and at most 5 times a second: numbers in between are left out. A phone that comes back gets it again.
- The panel's `note(numbers)` comes after the `update` of its stage, and gets `null` when it's gone. A new stage always takes it back, before its `update`: what stays belongs in `phone(state)`.
- It's for showing only. It may be late or never come, so nothing is decided on the phone from it: `step` goes by the world.
- A `note` that throws or returns something else is left out and written down once, and the round goes on. In your test it stops.

**Telling the room something in the middle:** the room, and so every view, hears nothing from a running round. When a view must change in it, export `tell(world)` and `told(state, { seats, now, random, told })`. Whenever `tell` returns another whole number than before, `told` gets it once and returns `{ state }`. After a hiccup it's asked once for up to three steps, so what it says must stay true for longer than that. The round goes on, so no `window: true`. Views go to everybody again each time, so this is for a few moments and not for what a frame can say. Foggy Photo's two names reach the TV this way, only when it's time to choose.

**TV:** `var g = ctx.canvas(root)` is a 960 by 540 picture. The panel has three more functions: `scene(all)` starts the picture again, also in the middle of a round, when a frame was over 1 KiB. `frame(numbers)` puts in the changes of each frame, and a TV that fell behind leaves out the ones a newer scene replaces. It comes right after every `scene` too, with the same numbers a frame would have had, so sounds and words need only be there. That scene already has those changes: painting them twice must do no harm, and counting them up would. The TV gets up to 30 frames a second. `draw(from, to, mix, newest)` paints between two frames each time the browser can paint. `newest` is the latest frame's numbers, even when it hasn't been shown yet, or `from` when there is nothing newer. `mirror(said)` is only for a game with the camera page: `said.src` is the address of the newest small picture, and without one there's none any more ("The camera's picture on the TV" in `games/README.md`). Draw what never changes on a canvas of its own. `ctx.sound('splat')` plays one of the names in `games/live/sound.js`, in turn games too.

**Tests:** `playLiveGame(t, steer)` and `playLiveRound` in `games/live/play.mjs` play a game with made-up thumbs in milliseconds, including any `more` you supply on a thumb. The harness checks a frame at every step. `node games/live/measure.mjs` plays Dots with 8 phone pages and says how long a thumb takes to the picture.

## Body games

Somebody stands or sits in front of the TV, a phone under it is the camera, and the game goes by how they move. `games/body/` does everything but the round itself: who the camera is, finding the place, 3-2-1, standing still when nobody is seen, a camera that goes away, the rest with both arms up, six rounds, the results, the mirror, all words for them, and the phone. **Copy `games/samples/reach/`**, a whole game in about 100 lines.

`game.json` says `"kind": "live"`, `"points": false` and `"body": { "sit": true }` (`false` when it needs somebody who stands). With that the server takes the camera's picture and its numbers for this game, only from the camera's seat, and adds the shared files. The game always stays at home. A game nobody can play with a thumb also says `"thumb": "none"`. For one or two people, copy the `people` row of the sample as it is. `doing` has a line for `ready`, `camera`, `meet`, `play` and `rest`, for `meet-two` and `play-two`, when two play together, and for `thumb-play` if a thumb can play. **A thumb is set up in three files or in none**: `thumb: true` in `rules.mjs`, `thumb: { words, button }` written out in `phone.js` (`button` is optional), and no `"thumb": "none"` in `game.json`. Anything else is refused when the game is loaded.

The camera is the house's own, added once ("The house camera" in `games/README.md`), and `games/body/` does all of that. Your game has nothing to do for it.

**`rules.mjs`** exports what `bodyGame({ … })` returns, all of it:

| You write | |
|---|---|
| `sit`, `seconds`, `unit`, `thumb` | The same `sit` as in `game.json`, 30 to 90 seconds, `['star', 'stars']`, and `true` if a thumb can play |
| `begin({ people, little, options, random })` | A new round, which `play` may change. `people` is 1 or 2 |
| `play(round, places, { at, left, random })` | One step, 30 a second. `at` is ms since "go", `left` ms to the end. Not called while everything stands still |
| `show(round)` | The numbers your TV panel gets, lists in lists. With everything else a frame has 1 KiB: stay under 500 bytes |
| `isDone(round)` | Optional: `true` ends the round early |
| `lastRound(state)` | Optional: chooses when the match has enough rounds. The default is six. |
| `continuous` | Optional: starts the next live round with the same camera and without a countdown. The game can restore its card from the previous result. Skip asks the active world to save its result and go to the final rest. |
| `settling(round)` | Optional: a committed action is still playing out. Body lets it settle during a camera gap or a request to end a continuous match. |
| `result(round)` | `{ score, each: [a, b] }` and whatever else `line` needs. A camera that ends after "go" still gets here, with what they have by then. Until somebody was seen in a picture from after "go" the round counts for nothing, and this isn't asked |
| `line(results)` | One friendly line about the last of them, and it has to be true |
| `tv(state)` | Optional: more for the TV's view, such as `state.options.speed` |

**A place** is `{ here, sign, side, crouch, lean, left, right, jumped, joints, points, moved, seenAt }`. The first one stands on the left of the TV as they see themselves.

- `here`: they can be seen and can play. **Always ask first, and decide nothing about a place without it.** It's `false` from the first picture without them, and for somebody who never came. `points`, `joints` and the rest keep their last pose for 0.4 s more, only so that a figure doesn't flicker.
- `side`: from the middle, -100 to 100, 100 being one torso to the TV's right. The middle is the middle of the picture, or of their half of it. In a game with `"sit": true` it's their own place for whoever sat at the hello, whose legs can't be seen, or who stays where they are for 3 s although the TV asks them to come. It has to leave room for their arms in the picture, or in their half of it, or the middle stays the one everybody has. Whoever stands up or sits down before "go" is looked at again, and after it nobody's middle changes. `crouch`: 0 to 100. `lean`: -100 to 100. `left` and `right`: how high that arm is, 0 to 100, over 75 being up. `jumped`: true for one step per jump. In a game with `"sit": true` it's both arms going up instead, also for whoever stands: so call it that on the TV.
- `points`: 13 joints as `[x, y]` on the stage of 960 by 540, or `null` for one that isn't seen. Everybody is about as large there, however far away they stand, and the TV draws them in the same place: so a hand at 300, 120 touches what you draw at 300, 120. (It calms the trembling a little, and is never more than 5 pixels off.) `LEFT_HAND`, `RIGHT_FOOT` and so on are their numbers, exported by `body.mjs`. Within reach without a step are about 170 pixels around the shoulders, which are at y 205 and x 480, or 270 and 690 for two (`CENTRES`).
- `joints`: the same in % of the picture. `null` with a thumb, like `points`.
- `moved`: how much of a torso they moved per second in the last 300 ms, 0 to 100, without the trembling of the camera. It's 0 for a moment where a small wave turns.
- `seenAt`: when the newest picture **with them in it** was taken, on the clock of `at`. It stands still while they're gone, and is `-Infinity` for somebody who never came. Everything is 100 to 250 ms late, so judge a moment by that, and wait for a picture from after it before you decide against somebody.
- With a thumb there's one place, with only `here`, `side`, `crouch`, `lean`, `jumped`, `moved` and `seenAt`.

**`screen.js`** calls `HafaBody.add(id, game)` and has no `HafaGames.add`. `HafaBody` is there: the server puts `games/body/` in front of your file. Your `game`:

| | |
|---|---|
| `title` | Over the set-up pictures: "Reach for the stars" |
| `mount(kit)`, `unmount()` | `kit` is `{ art, still, sound, write, fit, drawn }`. `kit.write(text, x, y, size, fill)` paints big words, `kit.fit(text, x, y, size, room, fill)` never wider than `room`, `kit.drawn(width, height, paint)` a picture drawn ahead. `kit.still`: they asked for less motion |
| `names` | Optional: where the plates with the names of whoever plays stand, as the middle of each, `{ 1: [[95, 122]], 2: [[…], […]] }`. Without it they're under their feet |
| `hideTime` | Optional: leave out the round timer for matches that span multiple live rounds. |
| `rest(g, view, at)` | Optional: draw the rest over `back`, for example the final scorecard. Body still draws the camera corner. |
| `back(g, at)` | The background, also behind the rest and on the TV in the set-up picture |
| `demo(g, ms, view)` | The first screen: show in a few seconds what one does, with few words |
| `view(view)` | Optional. The panel's view, each time it changes: what the rules' `tv` gave, and `photo`, `{ id, step, src }` or `null`, for a game with photos. It returns `true` when something of the family's that was on the stage may not be seen any more, such as a photo that was hidden: then the stage and all words written with `write` are emptied at once, and the last frame is drawn once more with the new view, so what may still be seen doesn't blink |
| `begin()` | A round begins, or the picture starts again in the middle of one: forget what you've told |
| `frame(show, { ms, isStill })` | The newest numbers of `show`, for sounds and what happens once. The same ones can come twice |
| `draw(g, now)` | The round: `now` is `{ from, to, mix, newest, ms, left, at, people, view, isStill }`. The first four are your `show` numbers, as in any live game. `ms` and `left` are the clock of the round, which stands still when everything does. `at` is the browser's own, for what only moves for its looks |

`now.people` has for each place `{ slot, here, side, crouch, jumps, moved, points, joints }`. `kit.art.drawPuppet(g, one.slot, one.points, { face, hands })` draws them as the beast of the island games with their own arms and legs. They're always from the newest frame, so hands never wait: draw them from here and never from `show`. `kit.art.standIn({ x, left, right, duck, sits })` makes points up for `demo`. Leave the middle at the top (x 320 to 640, y 0 to 60) to the time and the corner on the right (from x 785, to y 225) to the small mirror. The rest is yours, and no flashing.

**`"look": "storybook"`** in `game.json` gives a body game the storybook look: the whole screen, animals in camp shirts who are the players, letters, music and results. Its `screen.js` says `HafaStory.add` in place of `HafaBody.add`, and `tv` may list `mp3` files of up to 3 MB together. [games/storybook/README.md](../storybook/README.md) has its rules.

**`phone.js`** is `export default bodyPhone({ hello, cheer, thumb })`, imported from `./body.js`, and `phone.css` and `screen.css` may be empty. Every body game is all that a phone with the camera page needs: `view.body` is `{ step, role, people, sit }`.

**The smallest one there is**, whole. Everybody rings a bell over their head. `games/body/body.test.mjs` makes this game from these lines and plays it, so they work as they are. Put the files into `games/modules/bell/`, and `bell: AT_HOME` into `games/far/list.mjs`.

`game.json`

```json
{
  "id": "bell",
  "title": "Ring the Bell",
  "goal": "Ring the bell over your head!",
  "group": "everyone",
  "order": 900,
  "plays": { "most": 2, "how": "at-a-time" },
  "alone": true,
  "players": { "min": 1, "max": 8 },
  "icon": "icon.svg",
  "points": false,
  "thumb": "none",
  "body": { "sit": true },
  "doing": {
    "ready": "Everybody: pick a camera phone",
    "camera": "Everybody: pick a camera phone",
    "meet": "One by one: find your place",
    "meet-two": "Everybody: two of you, side by side",
    "play": "One by one: ring the bell!",
    "play-two": "Everybody: two of you ring together!",
    "rest": "Everybody: who rings next?"
  },
  "options": [
    {
      "key": "people",
      "label": "Who plays",
      "value": "one",
      "values": [
        { "value": "one", "label": "One at a time" },
        { "value": "two", "label": "Two side by side" }
      ]
    }
  ],
  "needs": [],
  "kind": "live",
  "phone": ["phone.js", "phone.css"],
  "tv": ["screen.js", "screen.css"],
  "server": []
}
```

`icon.svg`, always `0 0 256 256`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><circle cx="128" cy="128" r="100" fill="#FFD13B" stroke="#1A2332" stroke-width="9"/></svg>
```

`rules.mjs`

```js
import { CENTRES, LEFT_HAND, RIGHT_HAND, bodyGame } from '../../body/body.mjs'

export const { body, actions, start, deadline, advance, act, seat, skip, tv, phone, finished, world, step, frame, scene, over } = bodyGame({
  sit: true,
  seconds: 30,
  unit: ['ring', 'rings'],
  begin: ({ people }) => ({ bells: CENTRES[people], each: [0, 0], isIn: [false, false] }),
  play(round, places) {
    places.forEach(({ here, points }, i) => {
      if (!here || !points) return
      const was = round.isIn[i]
      round.isIn[i] = [LEFT_HAND, RIGHT_HAND].some(hand => points[hand] && Math.hypot(points[hand][0] - round.bells[i], points[hand][1] - 60) < 55)
      if (round.isIn[i] && !was) round.each[i] += 1
    })
  },
  show: ({ bells, each }) => [bells, each],
  result: ({ each }) => ({ score: each[0] + each[1], each }),
  line: () => 'What a sound!',
})
```

`phone.js`, with an empty `phone.css` and `screen.css` beside it

```js
import { bodyPhone } from './body.js'

export default bodyPhone({ hello: 'Ring the bell!', cheer: 'Count along!' })
```

`screen.js`

```js
(function (root) {
  'use strict'
  var kit, rung

  function back(g) {
    g.fillStyle = '#122b3e'
    g.fillRect(0, 0, 960, 540)
  }

  root.HafaBody.add('bell', {
    title: 'Ring the bell',
    mount: function (tools) { kit = tools },
    begin: function () { rung = null },
    back: back,
    demo: function (g, ms, view) {
      back(g)
      kit.art.dot(g, 480, 60, 40, '#ffd13b')
      kit.art.drawPuppet(g, view.slots[0], kit.art.standIn({ x: 480, right: [500, 200 - 100 * Math.min(1, ms % 1500 / 700)] }))
    },
    frame: function (show) {
      var sum = show[1][0] + show[1][1]
      if (rung !== null && sum > rung) kit.sound('good')
      rung = sum
    },
    draw: function (g, now) {
      back(g)
      now.newest[0].forEach(function (x) { kit.art.dot(g, x, 60, 40, '#ffd13b') })
      now.people.forEach(function (one) { if (one.points) kit.art.drawPuppet(g, one.slot, one.points) })
      kit.write(String(now.newest[1][0] + now.newest[1][1]), 80, 60, 72, '#ffffff')
    }
  })
}(typeof window !== 'undefined' ? window : this))
```

`rules.test.mjs`

```js
import assert from 'node:assert/strict'
import test from 'node:test'
import { startTable } from '../../table.mjs'
import { helloThen, openCamera, playBodyRound, pretendBodyTv } from '../../test-body.mjs'

const folder = new URL('.', import.meta.url)
const rings = ({ ms }) => (ms % 1000 < 500 ? { right: [480, 60] } : {})

test('it rings, and the TV shows it', async () => {
  const t = await startTable({ folder, players: 2, options: { people: 'one' } })
  const page = await pretendBodyTv(folder)
  page.paint(t)
  openCamera(t)
  const onStep = numbers => page.paint(t, numbers)
  playBodyRound(t, { a: helloThen(rings), onStep }) // Finding the place.
  const { result } = playBodyRound(t, { a: helloThen(rings), onStep }) // The round.
  assert.ok(result.score > 20)
  assert.ok(page.draws > 0 && page.draws < 1500)
})
```

**Test it without a camera** with the made-up people of `games/test-body.mjs`: `playBody(t, { a, b })` plays a whole game, `pretendBodyTv` draws it, and `node games/test-body.mjs reach --two --out some/folder` plays a round on real pages and makes a picture of every step. A game with photos gets made-up ones there, and with `startTable({ ..., photos })`. `--still` is a TV that asked for less motion, and a bot's own `pictures` are taken at the moments it names. Somebody who plays your game well goes into `person(place, count)` of its `bot.test.mjs`. A person of the bench is a function: it gets `{ step, ms, clock, still, show }` and returns how they stand, or `null` for nobody. `ms` starts at 0 in each of `meet`, `play` and `rest`, and `clock` is the round's, in steps, below 0 in the 3-2-1. Rules for all of them: the middle of the picture is the middle, nothing passes through the figure, small children and somebody on a chair can play, and there's no running forward, spinning or diving.

### A painter for the TV's video

A game can also be drawn on the Mac, with more than a TV can do, and go to the TV as a video. `games/show.mjs` opens the painter in a hidden Chrome when somebody opens the game, and closes it with the game. It's off unless the server has `HAFA_GAMES_STAGE`. "The picture drawn here" in `games/README.md` says when people see which picture. `screen.js` still draws the whole game: on a TV without the video, and whenever that is lost.

    "stage": { "painter": "look/painter.js", "scripts": ["world.js"], "still": ["look/title.jpg"] }

`still` is optional: one or two pictures of the title as the painter draws it, .jpg, 150 KB at most each. With them and `still(view)` in the panel of `screen.js`, which says which one, the painter also draws the title and the hello. The picture lies there until the video comes. `scripts` are files of `tv` that the page loads first, in this order. `painter` is a module in the game's `look/` folder. It imports only files beside it and from `games/painting/`, which has what all painters share, 2 MB in all, and neither the TV nor a phone ever gets them. It exports `create(host, { width, height })`, which returns `isReady()`, `view(panel)`, `intent(codes, at, ages)`, `draw(picture)` and `close()`, as the painter in Lantern Run's `scene.js` does. It gets the same frames and cues as the TV, in the same order, and decides nothing.

The first view that a painter gets may be `{ step: 'ready', people: 1, stageNumber: 0 }` and nothing more: that's the Mac warming up when the games open. It has to draw some title for that.

With `"body": { "sit": true, "mirror": "live" }` the painter also gets the people themselves: `picture.camera` is `{ frame, at, age, wide, people }`, or null while there's none. `frame` is a `VideoFrame` of the camera, which the painter doesn't close. `people` are everybody's 13 joints of that very moment, in % of it and as in a mirror. Draw what belongs on somebody from these joints, never from the view's, which are of another moment. Keep nothing of it, and draw something else when it's null: "Outline only" takes it away from one picture to the next. For that, every picture also has `mirror`: `[wide, A, B]` with the joints that the rules see, as in a mirror, in the hello, the round and the rest. It's missing while there are no such joints, as at the very start or between two frames, so draw without it then. Shape Up draws Pip from them. Say `isMirror: true` in the panel of `screen.js` when the painter already shows people in the hello. Then the page leaves out its small outline.

While the round stands still, `isStill` is true and `sign` says why, as a number of `games/body/people.mjs`. In the rest there's `retryProgress` (both arms up for another round, 0 to 1). `kit.isDrawn()` in `screen.js` says whether the Mac draws the game for this TV. When it turns out that it can't, the panel's own title and everything else are back.

Walls, cloth and signs in a painted game have invented patterns. Nothing may look like a real weaving, tapa or other design of an island people.

Two more things make a game ready for it:

- **`away(yes)` in the panel of `screen.js`**: the video is on the screen now, or your own canvas is back. While it's away, paint nothing and keep everything else going: sounds, numbers and what the next picture needs. Without `away` the game never gets the video.
- **`late(world, ms, isBlind)` in `rules.mjs`**: how much later than usual people see the picture, 0 to 400 ms, before every step. Judge what they do by what they saw then, and go on sending what's ahead of them as early as ever. `isBlind` means that the picture stands still, and nobody may lose anything for it. Change the delay in small steps, so that no moment is judged twice or left out. Test that the same people get the same verdicts with 0 and with 300 ms, as in Lantern Run's `video.test.mjs`.

For a demo on the TV ("A demo on the TV" in `games/README.md`), `rules.mjs` also exports `demo`: `{ settings(plan), player({ place, people, pace, level, seconds }) }`. `settings` gives the game's settings for it, and `player` somebody who plays: a function that gets the newest frame, the clock of the run in ms and how many ms ago they saw that, and returns how they stand, as in `games/made-up-body.mjs`. Lantern Run's and Shape Up's are in `pilot.mjs`.

`node games/test-show.mjs --out folder` plays a real round with a made-up person, with the real page of the TV and the video on it. It compares what both pages were given to draw and says how even the pictures were and how long they took from the server to the TV. `--watch` films the TV's page, `--journey` loses a run first, `--kill 20` ends the Mac's Chrome in the run, and `--film` films both pictures. `--cut` makes the films. `--demo` plays the demo.

## Computer players

In a live game, somebody alone plays against the computer, and the computer players go from the round after a second person comes in. `games/rivals.mjs` has the parts that are the same in every game.

- Put `RIVALS_ROW` in `game.json` as one of your three settings, word for word. `players.min` is 1. A test compares the row.
- **When a round starts**, next to where you fix who plays, ask `computerPlayers({ people: playing.length, rivals: options.rivals, free: free.length })` how many there are. Give each one a colour nobody has, and `id: null`. In a game with other numbers, pass `alone` and `room`.
- **Keep the score against the computer in your state**, `against: firstAgainst(little, seats, kept)`, with the `kept` that `start` gets. After each round that was played it becomes `nextAgainst(against, players)`, with everybody's `score` in that round. `against.strength` goes up when a person won and down when the computer did. `byStrength(strength, weak, strong)` turns it into how far off they aim, how often they miss and how long until they look again.
- **Return `keep: keepAgainst(against)` with that round.** The strength then goes on in the next game of somebody who stays alone. The room forgets it when somebody else plays too, and when it ends. Without it every game starts at 0.35 again, and somebody good wins nearly all of them. When a game gets too easy or too hard to start with, give `firstAgainst` a fourth value, `{ least: 0.22, most: 0.43 }`: no game starts outside those. Measure that somebody who hardly plays still loses.
- **Make the two ends of the scale really different.** Somebody good has to lose about half of the rounds at 1, and somebody weak on a slow line has to win more than half at 0.
- **They play with a thumb like anybody's:** write a function that returns `{ x, y, held, pressed }` and give that to the same code that moves people. Strength never changes speed, size or luck.
- **They see only what's on the screen, a quarter of a second late.** `seeLate(world.seen, picture)` once in every step gives the picture from then. Decide from that and nothing else, and test that the decision stays the same when you change a secret in the world.
- **They aren't people:** no points in the room, and never in `points`, `moment.ids` or `standings`. On the TV they look like everybody else in their colour, with a name from `RIVAL_NAMES` and a small "Computer" at the start of a round and in the results panel.
- `finished` returns `aloneEnding(against, seats)` when that isn't null: somebody played the whole game alone. `roundsAgainst(against)` is for the results panel. Send `solo`, the id of whoever played alone, for the name beside it: the first one in your list can have left. Without it the results say "Ana won!" over "The computer won 4 to 1."
- Test them with weak, middling and strong thumbs. Somebody average wins about half of the rounds.

## Trying it

- `node games/fixture-server.mjs --samples` prints the addresses of a TV page and a phone page. Without `--samples` only the real games are there.
- `games/table.mjs` plays your rules in the real room with made-up players: `rules.test.mjs` in the sample shows how. Have at least a whole game, a test that no secret is in anybody's view too early, someone leaving in the middle, a second game (`t.again()`) if you use `used`, and 40 random games for each number of players.
- `games/pretend-tv.mjs` runs your `screen.js` on a pretend page without a browser: what it says after somebody left, or after the TV was switched on in the middle. Mini Golf's `panels.test.mjs` shows how.
- `node --test games/modules/<id>/rules.test.mjs games/sample-secret.test.mjs` runs your tests and checks every game's files.
