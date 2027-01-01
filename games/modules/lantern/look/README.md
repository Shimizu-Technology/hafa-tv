# The painted Lantern Run

`games/show.mjs` opens it for a running game, and `games/stage/show.js` is the page around it. They do what follows, without the sound.

**What the stage has to do**

1. Serve this folder as it is at one address, `.js` as `text/javascript`. `studio.*`, `shoot.mjs`, `sheet.mjs`, `real.mjs`, `pretend.js` and the test are not needed there.
2. Load `world.js` (and `audio.js`) as classic scripts first. Then `const { create } = await import('<address>/painter.js')`, before the title, not at the start of the run.
3. `const look = create(host, { width: 1920, height: 1080, steady, sound: emit, beat: pulse.tick, resetBeat: pulse.reset })`, with `pulse` from `HafaLanternAudio` as in `scene.js`. If `look.isReady()` is false there is no WebGL 2: close it and use `scene.js`.
4. Then the same calls as `scene.js`: `view(panel)`, `intent(codes, at, ages)`, `draw(picture)`, `metrics()`, `copy(context)`, `close()`. The first `draw` takes about two seconds and builds everything. After it nothing is built or loaded.
5. It draws the steps `ready` (title), `play` and `rest` (result), and `meet` and `camera` ("Step into your spot"). It also draws all words, points and cards, so the grey HUD stays off. `signs: false` leaves the words away.

Everything is made by the code in this folder when it starts: no image, model or sound files, nobody else's work, nothing from the net.

| File | What it makes |
| --- | --- |
| `light.js` | The light of the evening and the one paint for everything solid |
| `mold.js`, `sculpt.js` | Shapes: bevelled timber, turned posts, ropes, cloth. Soft clay with one skin |
| `pip-body.js`, `pip-paint.js`, `pip.js` | Pip: body and skeleton, colours and face, poses and everything that follows after |
| `pier.js`, `folk.js`, `far.js`, `sea.js`, `sky.js` | The pier, its people, what lies around it, water, sky |
| `grove.js`, `leaflight.js` | Mangrove Cut and the high road. Shafts of light, fireflies |
| `storm.js`, `wave.js`, `weather.js` | Storm Wall. The wave and the water on the stones. Rain, lightning, drops on the lens |
| `tower.js`, `finish.js` | The climb, the tower and the bay. Both endings |
| `mood.js` | The light of each place, and how one becomes the other |
| `signs.js`, `spots.js` | Everything to read. The rings at the title and the flags at the best distance |
| `things.js`, `fx.js` | Obstacles, sparks, lights. Dust, sparkles, paper, the ribbon |
| `picture.js` | From the scene to the finished picture: glow, sun shafts, colours |
| `studio.html`, `studio.js`, `studio.mjs`, `shoot.mjs`, `sheet.mjs`, `pretend.js` | The studio. The game loads none of it |

## Studio

    node shoot.mjs at 21300,39700 prefix '{"real":{"flare":true}}'   stills
    node shoot.mjs film 35000 50000 out.mp4 '{"real":{},"mb":13}'    a film with the game's sound ("av1":true for a whole run)
    node shoot.mjs places '{"people":2}'                             what a picture costs, place by place
    node shoot.mjs passages '{"people":2}'                           the same where one place becomes the next, each on a fresh page
    node shoot.mjs sheet out.png
    node --test look.test.mjs

`"real"` is a run through the game's own rules (`real.mjs`): `{"flare":true}`, `{"miss":[206]}`, `{"gone":[0,20000]}` for a runner who walks out of view, `{"lanes":[[101,2],[301,2]]}` for both high roads, or `{"judged":true,"profile":"good","seed":2}`, which is the run of `evidence/p30.1/lantern-run.mp4`. More options: `"people":2`, `"grey":1`, `"signs":false`, `"steady":true`, `"step":"ready"`, `"from":34000` to start later, `"probe":["rail","wall","boom"]` for one of each 30 m ahead.

The studio's Chrome is muted. The sound of a film is worked out offline and never played.

## three.js

`three.js` is version 0.188.0 (MIT, `LICENSE.three.txt`), cut down to what is used. It was made from the npm package `three@0.188.0`, tarball sha256 `6a831e501974e52888e996ef7f02dd6e4d964e469717f3171249a14049d8b8d9`, with esbuild:

    esbuild three-entry.mjs --bundle --minify --format=esm --legal-comments=none --outfile=three.js

(the first line of the file, with the licence, is a `--banner:js`)

A new import from three.js goes into `three-entry.mjs` first.
