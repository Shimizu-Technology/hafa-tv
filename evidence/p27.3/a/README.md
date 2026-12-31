# Coconut Bowling · Trial A

A sunset cove, with the lane running all the way to the edges of the TV. Pip and Wren wear printed camp shirts, the lane has carved pins and lashed rails, and the octopus gets a little hop when all ten pins go.

[Watch the 10-second clip](coconut-bowling.mp4) · [Open the live canvas](index.html) · [See the five poses](poses.jpg)

| Beat | Trial A, 1280 × 720 | Current game |
| --- | --- | --- |
| Title | [Coconut Bowling](title.jpg) | [Ready](../../p26.6-bowling/01-ready.png) |
| Throw | [Pip’s release](throw.jpg) | [Swing](../../p26.6-bowling/06-swing.png) |
| Strike | [Ten pins in flight](strike.jpg) | [Strike](../../p26.6-bowling/09-strike.png) |
| Results | [Pip and Wren on the lane](results.jpg) | [Named results](../../p26.6-bowling/v2-named-results.png) |

The live page draws the same sequence as the clip. Use Replay, Previous scene, Next scene or Five poses below the picture. Sound is off on opening. Reduced motion starts on a still title and shows held scenes during playback. If the browser blocks local fonts on a file URL, serve this directory on loopback with `python3 -m http.server --bind 127.0.0.1`.

## Art rules for the other games

1. **Build one readable place.** Give the game a foreground, a surface to play on and a quieter distance. Carry the place from the title through the results. Use one direction for the light. Pull detail and contrast back behind names, hands and the moving target.
2. **Keep the ink and the paper.** Draw original silhouettes with tapered curves, warm dark outlines, a light edge and just enough fibers, speckles or print to show the material. Reuse the light, shadow and paper treatment. Give each game one distinctive object or material a player can recognize across the room.
3. **Give figures joints and expressions.** Anchor limbs to the camera joints and draw one contour through each bend. Keep heads, faces and costumes in reusable layers. Start at the sofa scale and verify the raised hands, the lean, the duck and the seated reach. Keep words and hands in the middle 90% of the canvas.
4. **Let actions move the scene.** Hold the wind-up, let go at the wrist, then let the prop pick up speed, hit and settle. Use the biggest gesture once, when the outcome lands. Carry the scenery into the next scene and give outgoing words room to clear before showing new ones. Keep a held version for reduced motion.
5. **Budget early.** Paint scenery and repeated parts once, then redraw the active layers in 2D Canvas. Use Fraunces for short display lines and DM Sans for instructions and scores. Test full-size stills and the whole sequence before polishing the extra details.

**Estimate for one more game with this kit.** Two to three days for a simpler game. Allow four to five for a camera game with a new setting, interactions and a results sequence. That includes art, implementation, tuning and capture. The first shared renderer and production TV integration are separate work.

**Risks.** The pose samples show how the same joint-driven figure can change shape. The 6 Hz motion check uses synthetic inputs with interpolation between known samples. A live camera would add delay, dropped joints, and overlapping limbs, especially for a seated throw. The renderer needs the existing pose recovery rules and a test on the oldest supported TV. Before bringing the results into the game, check long names, ties and a six-player match. The sample shows two fictional players.

## Verification

| 1280 × 720 on MacBook Pro, Chromium throttled 6× | Measured |
| --- | ---: |
| Canvas calls on the busiest clip frame | 1,366 / 1,500 |
| Main-thread drawing time, median / p95 / maximum | 1.0 / 1.9 / 9.2 ms |
| Live playback at a 30 fps cap | 266 draws, 35 skipped frame slots |
| Longest gap between live draws | 73 ms |

The draw timer measures JavaScript and synchronous Canvas work, excluding deferred rasterization. The stopwatch sampled all 300 clip frames, then counted Canvas methods in a separate pass. Live playback used a software-rendered headless browser, so the gaps are a reason to test on the TV. The 30 fps MP4 includes every frame.


- Captured the four scenes and a five-pose sheet at 1280 × 720. The MP4 is H.264 with AAC, 300 frames at 30 fps, exactly 10 seconds.
- Reviewed two successive sets of full-size browser captures against the current game. The first revision reduced paper grain, spread and staggered the pins, and cleared Wren’s score. The second rebuilt the throwing silhouette, brought back the octopus reaction, and tuned the release and scene transitions.
- Checked the live canvas in Chromium at 1280 × 720 and preview controls at 320 × 568, 390 × 844, and 844 × 390. Exercised the keyboard pose and sound toggles, reduced-motion entry and synthetic inputs at 6 and 30 Hz. No camera or television was used.
- Zero runtime image downloads. All raster art is painted into local canvases by ES5 scripts. The page, drawing code, and OFL fonts total about 130 KB on disk, plus 141 KB for the optional soundtrack. The five JPEGs total about 1.52 MB and are review exports.
- Original canvas art and fictional joints. The instrumental cue was generated with Sound. Fraunces and DM Sans ship with their SIL Open Font License files under [assets](assets/).
- Capture and benchmark commands use the repository’s isolated headless Chromium harness. The harness shut down each owned browser after use.

```sh
nice -n 5 node capture.mjs check
nice -n 5 node capture.mjs measure
nice -n 5 node capture.mjs playback
nice -n 5 node capture.mjs stills
```
