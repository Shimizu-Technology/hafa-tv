# The painted Lantern Run

`games/show.mjs` opens it for a running game, and `games/stage/show.js` is the page around it. They do what follows, without the sound.

**What the stage has to do**

1. Serve this folder as it is at one address, `.js` as `text/javascript`. `studio.*`, `shoot.mjs`, `sheet.mjs`, `real.mjs`, `pretend.js` and the tests are not needed there.
2. Load `world.js` (and `audio.js`) as classic scripts first. Then `const { create } = await import('<address>/painter.js')`, before the title, not at the start of the run.
3. `const look = create(host, { width: 1920, height: 1080, steady, sound: emit, beat: pulse.tick, resetBeat: pulse.reset })`, with `pulse` from `HafaLanternAudio` as in `scene.js`. If `look.isReady()` is false there is no WebGL 2: close it and use `scene.js`.
4. Then the same calls as `scene.js`: `view(panel)`, `intent(codes, at, ages)`, `draw(picture)`, `metrics()`, `copy(context)`, `close()`. The first `draw` takes about two seconds and builds everything. After it nothing is built or loaded.
5. It draws the steps `ready` (title), `play` and `rest` (result), and `meet` and `camera` ("Step into your spot"). It also draws all words, points and cards, so the grey HUD stays off. `signs: false` leaves the words away.
6. While they look for their places, `view({ ..., present: [true, false] })` may say who stands in their ring, one for each seat. Each time a seat turns to true, Pip hops and waves there and the ring lights up. Without `present` nothing happens.

**Paces**

The course goes by time, so an easy run is 664 m long, a normal one 907 m and a fast one 1,036 m. `world.js` knows where the places begin at each pace (`COURSES`), and the painter builds its way for the `pace` in `view()`. So give the pace with the first `view()`. Levels 1 to 6 are on the normal run and the ones after them on the fast one. If it changes later, the way is built again, which took 1.0 to 1.4 s on an M1 Max. Single spots in this folder are written in metres of the normal run, and `real()` in `mood.js` turns them into metres of this one.

**Hits**

`world.js` says what was touched and when the game has answered. Until then the thing is pushed along in front of Pip (`item.touch`). On a hit or a shield it breaks right there: `things.js` has its pieces (`BREAKS`) and their flight (`shatter`). If it was only a touch, it is tossed aside. `presentation.test.mjs` watches that nothing whole is run through and nothing breaks behind Pip.

Everything is made by the code in this folder when it starts: no image, model or sound files, nobody else's work, nothing from the net.

| File | What it makes |
| --- | --- |
| `light.js` | The light of the evening and the one paint for everything solid |
| `mold.js`, `sculpt.js` | Shapes: bevelled timber, turned posts, ropes, cloth. Soft clay with one skin |
| `pip-body.js`, `pip-paint.js`, `pip.js` | Pip: body and skeleton, colours and face, poses and everything that follows after |
| `pier.js`, `folk.js`, `far.js`, `sea.js`, `sky.js` | The pier, its people (bear, rabbit, cat, otter, tanuki), what lies around it, water, sky |
| `grove.js`, `leaflight.js` | Mangrove Cut and the high road. Shafts of light, fireflies |
| `storm.js`, `wave.js`, `weather.js` | Storm Wall. The wave and the water on the stones. Rain, lightning, drops on the lens |
| `tower.js`, `finish.js` | The climb, the tower and the bay. Both endings |
| `mood.js` | The light of each place, and how one becomes the other |
| `apart.js`, `eye.js` | What hangs over the way and may dissolve before the eye, and what stands beside it and never does. Where the eye goes when a run is over |
| `signs.js`, `spots.js` | Everything to read: one thing at a time, and the name of a place last. Medals and cards. The rings at the title and the flags at the best distance |
| `things.js`, `fx.js` | Obstacles and the pieces they break into, sparks, lights. Dust, sparkles, paper, the ribbon |
| `picture.js` | From the scene to the finished picture: glow, sun shafts, colours |
| `studio.html`, `studio.js`, `studio.mjs`, `shoot.mjs`, `sheet.mjs`, `pretend.js` | The studio. The game loads none of it |

## Studio

    node shoot.mjs at 21300,39700 prefix '{"real":{"flare":true}}'   stills
    node shoot.mjs film 35000 50000 out.mp4 '{"real":{},"mb":13}'    a film with the game's sound ("av1":true for a whole run)
    node shoot.mjs places '{"people":2}'                             what a picture costs, place by place
    node shoot.mjs passages '{"people":2}'                           the same where one place becomes the next, each on a fresh page
    node shoot.mjs shares '{"people":2}'                             what each later effect costs by itself
    node shoot.mjs sheet out.png
    node --test look.test.mjs eye.test.mjs

`"real"` is a run through the game's own rules (`real.mjs`): `{"flare":true}` (`[0]`: only the first one raises the light), `{"wet":[1]}` for a seat that stays on the right when the water comes, `{"miss":[206]}`, `{"gone":[0,20000]}` for a runner who walks out of view, `{"lanes":[[101,2],[301,2]]}` for both high roads, or `{"judged":true,"profile":"good","seed":2}`, which is the run of `evidence/p30.1/lantern-run.mp4`. More options: `"people":2`, `"grey":1`, `"signs":false`, `"steady":true`, `"step":"ready"`, `"step":"meet"` with `"greet":[[1200,0],[2600,1]]` for who steps into their ring when, `"from":34000` to start later, `"from":-3000` for the count before the run, `"probe":["rail","wall","boom"]` for one of each 30 m ahead.

The studio's Chrome is muted. The sound of a film is worked out offline and never played.

## three.js

`three.js` is version 0.188.0 (MIT, `LICENSE.three.txt`), cut down to what is used. It was made from the npm package `three@0.188.0`, tarball sha256 `6a831e501974e52888e996ef7f02dd6e4d964e469717f3171249a14049d8b8d9`, with esbuild:

    esbuild three-entry.mjs --bundle --minify --format=esm --legal-comments=none --outfile=three.js

(the first line of the file, with the licence, is a `--banner:js`)

A new import from three.js goes into `three-entry.mjs` first.
