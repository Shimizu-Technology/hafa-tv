# The storybook look

A warm evening on paper: flat shapes with an ink line, soft light from one side, camp shirts, and animals who move as the people in front of the camera do. Coconut Bowling is the first game with it. This page is for whoever moves the next one.

A game has the look when its `game.json` says `"look": "storybook"`. That's the only switch. Without it a game gets none of these files and looks as it always did. The look is for body games.

## What a game writes

In its `screen.js`, in place of `HafaBody.add`:

```js
HafaStory.add('bowling', {
  title: 'Coconut Bowling',
  tune: { file: 'tune.mp3', from: 1, long: 38.4 },
  sounds: { file: 'sounds.mp3', clips: { strike: [6.62, 2.11, 0.9, 'win'] } },
  mount: function (kit) {},                 // paint what stands still, once
  back: function (g, at) {},                // the place alone. The shared part writes over it
  demo: function (g, ms, view) {},          // the title
  draw: function (g, now) {},               // the game
  rest: function (g, view, at) {},          // between two rounds
  results: function (g, view, at, last) {}, // the end. `last` is the last view of this game, or null
  frame: function (values) {}               // each time the numbers come: for sounds
})
```

`stage.js` has the whole list at its top. Everything is drawn in units of 1280 by 720, and the picture is the whole screen. The camera's part (set-up, "I see you!", its small picture, "Step back") comes from `games/body/` and puts on the look by itself, also while the house's camera is asked for. Only the cards for setting a camera up have the page's own look.

A game brings its place, its things and its moments. The rest is here:

| File | What's in it |
| --- | --- |
| `paint.js` | colours, shapes with ink, light, grain, small ornaments, easing |
| `figure.js` | eight animals, faces, how joints become a pose, a few made-up poses |
| `stage.js` | letters, how light the scene is, music, sounds, melting from one moment to the next, `add` |
| `page.css` | what the page lays over the picture: buttons, boxes, the code to join |
| `fonts/` | Fraunces and DM Sans, the Latin letters only, with their licences |

## Rules

**Paper and ink.** Shapes are flat with one gradient at most. Things people look at have a line of `COLOURS.ink`, 2 to 3.5 wide. The place behind them has thin lines or none, so that things stand out from it. Grain goes on the scenery once, and never over a figure or words.

**Light.** There's one sun, and what it touches is lighter on that side. The place is evening, but what the game is about is never dark: put the brightest pool of light there. Behind words it's darker, and that fades out before the game begins.

**Shadows.** Everything that stands on something has a soft one under it. It gets smaller when the thing leaves the ground.

**Figures.** Whoever plays has the animal and the shirt of their seat: `HafaStory.figure(slot)`. Their arms are theirs. A game may add to the legs and the body for a moment, as Bowling does at a throw, but the camera's arms come back by themselves. Give the joints to one `follower()` for each person, and draw its `pose`. It smooths, fills in what the camera didn't see, and sits down when they do. Never draw the joints themselves. A hand over a face is in front of it, by itself. Whoever leaves the picture fades: paint as much of them as `follower().here` says.

**Letters.** `display` (Fraunces) says one short thing. `italic` is for what's worth a cheer. `label` (DM Sans) is everything else. Whatever matters is at least 28 high. Give names a `room`, and a long one gets smaller, then narrower, then cut. Words stay where the scene is dark, at least 64 from the left and right and 36 from the top and bottom. The bottom 115 on the left belong to the page.

**From one moment to the next.** Steps of the game melt into each other by themselves. Inside one, `kit.change()` before a jump melts too. There's no black and no box. What's written in the new moment waits until the old one has gone: paint it as strong as `kit.comes()` says. The same goes for a figure that takes the place of another.

**One great moment.** Each game has one, and only that one has everything: the camera goes near, the light rings, paper flies, everybody cheers. The others get a word.

**Results.** Everybody who played is in the picture, best first, with a name and a number. Up to three stand beside the title, and more under it. The page's buttons are at the bottom left, whoever joined for the next game is beside them, and the code to join at the top right, from 1016 to 1216 and down to 276.

**Reduced motion.** With `kit.still` nothing moves by itself, the camera stays, and nobody hops. Whoever plays still moves, because that's the game.

**Music.** It's made by code (`games/try/tune.mjs`), or names its source and its licence here. `kit.calm(true)` while there's something to read or to listen to. It obeys the TV's sound switch.

**How loud.** A family sets its TV once, for all games. The base measures each file and turns it down to what the TV's own sounds have, so a game's files can be as loud as they like. The number of a clip is its share of the loudest allowed: 1 for the one great moment, less for the rest. The tune is about 10 dB under that, and 6 more while it's calm. `loudness.test.mjs` measures every game with the look.

## A slow TV

Paint scenery once, into `kit.drawn(w, h, paint)`. Words that stay for a while go into one too. A frame has at most 1,500 drawing calls, and 12 ms on a computer that's slowed down six times.

`kit.light()` says how much lighter the scene has to be. It goes up by one when pictures come late for two seconds, and never back down in the same game:

| Step | What goes |
| --- | --- |
| 0 | nothing |
| 1 | specks in the air, glints on water |
| 2 | second shadows, half of the confetti |
| 3 | everything that moves in the scenery |
| 4 | the picture has three quarters of its dots each way |

The figures, the words and the game are the same in all of them.

At the end of a game the TV says how it went, and the service writes one line of it: `gamesTvWent:bowling:frames=2964:median=17:p95=18:light=0`. That's how many pictures there were, the middle and the 95th gap between two of them in ms, and the step. There's nothing about people in it.

## When something isn't there

Before the fonts are there, or without them, Georgia and Helvetica do it. Without the sounds the TV's own are played, and without the music it's quiet. If a game's `results` throws, the page shows the results it has for all games.
