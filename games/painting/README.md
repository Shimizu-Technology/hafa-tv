# What the painters share

The world that every painted game stands in: the same evening, wood, water and letters. A game's own painter is in its `look/` folder (`games/modules/README.md`, "A painter for the TV's video") and imports from here with `'../../../painting/<name>.js'`. `games/show.mjs` serves both as they lie here. Whoever changes something here changes Lantern Run and Shape Up, so compare their pictures before and after (`shoot.mjs at` in Lantern Run's `look/`). The same moments give the same bytes.

| File | What it makes |
| --- | --- |
| `light.js`, `mood.js` | The light of the evening and the one paint for everything solid. The light of each place on Lantern Run's way |
| `mold.js`, `sculpt.js` | Shapes: bevelled timber, turned posts, ropes, cloth. Soft clay with one skin |
| `pip-body.js`, `pip-paint.js`, `pip.js` | Pip: body and skeleton, colours and face, poses and everything that follows after |
| `pier.js`, `folk.js`, `shore.js`, `sea.js`, `sky.js` | The pier and its people (bear, rabbit, cat, otter, tanuki). Palms, huts, islets and boats. Water, sky |
| `fx.js` | Dust, sparkles, paper, the ribbon |
| `letters.js` | Fat letters, plates, small signs, and a place on the screen for each |
| `picture.js` | From the scene to the finished picture: glow, sun shafts, colours |

## three.js

`three.js` is version 0.188.0 (MIT, `LICENSE.three.txt`), cut down to what is used. It was made from the npm package `three@0.188.0`, tarball sha256 `6a831e501974e52888e996ef7f02dd6e4d964e469717f3171249a14049d8b8d9`, with esbuild:

    esbuild three-entry.mjs --bundle --minify --format=esm --legal-comments=none --outfile=three.js

(the first line of the file, with the licence, is a `--banner:js`)

A new import from three.js goes into `three-entry.mjs` first.
