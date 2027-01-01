# The painted Lantern Run

`painter.js` is the second painter for `world.js`, with the interface of `scene.js`: `create(host, options)` gives `isReady`, `view`, `intent`, `draw`, `metrics`, `copy`, `close`. It needs `window.HafaLanternWorld` and WebGL 2. Without WebGL 2, `isReady()` is false and the host keeps the grey painter.

Everything is made by the code in this folder when it starts: no image, model or sound files, nobody else's work, nothing from the net.

| File | What it makes |
| --- | --- |
| `light.js` | The light of the evening and the one paint for everything solid |
| `mold.js`, `sculpt.js` | Shapes: bevelled timber, turned posts, ropes, cloth. Soft clay with one skin |
| `pip-body.js`, `pip-paint.js`, `pip.js` | Pip: body and skeleton, colours and face, poses and everything that follows after |
| `pier.js`, `folk.js`, `far.js`, `sea.js`, `sky.js` | The pier, its people, what lies around it, water, sky |
| `things.js`, `fx.js` | Obstacles, sparks, lights. Dust, sparkles, paper, the ribbon |
| `picture.js` | From the scene to the finished picture: glow, sun shafts, colours |
| `studio.html`, `studio.js`, `studio.mjs`, `shoot.mjs`, `sheet.mjs`, `pretend.js` | The studio. The game loads none of it |

## Studio

    node shoot.mjs sheet out.png
    node shoot.mjs at 4300,7500 prefix '{"end":[12300,true]}'
    node shoot.mjs film 0 15000 out.mp4 '{"end":[12300,true],"crf":"25"}'
    node shoot.mjs time
    node shoot.mjs profile all,mirror,shadow,far,sea,pier
    node --test look.test.mjs

Options: `{"grey":1}` for a picture without colour, `{"people":2}` for two runners, `{"clean":true}` for a run without the mistake, `{"only":"beam"}` (or `rail`, `stack`) for one obstacle alone, 30 m ahead at 1800 ms.

## three.js

`three.js` is version 0.188.0 (MIT, `LICENSE.three.txt`), cut down to what is used. It was made from the npm package `three@0.188.0`, tarball sha256 `6a831e501974e52888e996ef7f02dd6e4d964e469717f3171249a14049d8b8d9`, with esbuild:

    esbuild three-entry.mjs --bundle --minify --format=esm --legal-comments=none --outfile=three.js

(the first line of the file, with the licence, is a `--banner:js`)

A new import from three.js goes into `three-entry.mjs` first.
