# p27.3 Look Trial B — Coconut Bowling (Soft, Rounded Toy World)

Trial B reimagines **Coconut Bowling** (`games/modules/bowling/`) as a sunlit, soft-rounded miniature toy diorama rendered on a **pure 2D `<canvas>`** with **zero runtime libraries**. All backgrounds, jointed character parts, rolling coconuts, tumbling bamboo pins, mascot poses, trophies, and podiums are pre-rendered with physical shading and composited live at 30–60 fps.

## Deliverables

| File | Description |
| --- | --- |
| [`01-title.png`](./01-title.png) | Full-bleed 1280×720 title screen: sculpted emblem, waving 13-joint toy hero, empty lane with 10 pins & coconut, octopus mascot, single next-step prompt. |
| [`02-throw.png`](./02-throw.png) | Full-bleed 1280×720 throw frame: live 13-joint bowler launching the 3D coconut onto the calibrated oak planks, compact wooden scoreboard, friendly rounded camera silhouette pill. |
| [`03-strike.png`](./03-strike.png) | Full-bleed 1280×720 strike moment: camera push-in onto the pin deck, volumetric golden sunburst, 10 tumbling 3D bamboo pins, lane dust puffs, confetti, leaping octopus, updated gold `X` on the board. |
| [`04-results.png`](./04-results.png) | Full-bleed 1280×720 two-player results: golden-sunset boardwalk deck with paper lanterns, live cheering Mina (1st) hoisting the golden coconut trophy and clapping Koa (2nd) on 3D podiums, carved wooden 5-frame scorecard. |
| [`05-poses.png`](./05-poses.png) | Standalone 1280×720 pose sheet showing the same 13-joint toy figure bending without joint gaps or cap seams in all 5 camera poses: **Arms Up**, **Throw**, **Lean**, **Sit on a Stool**, and **Duck**. |
| [`06-bend-strip.png`](./06-bend-strip.png) | 1280×720 limb bend verification strip testing the solid, directionally-lit Coral arm and Lagoon leg across **0°, 30°, 60°, 90°, 120°, and 150°** with zero overlapping cap edges. |
| [`clip.mp4`](./clip.mp4) | 10.5-second, 1280×720, 30 fps H.264 clip with synthesized island marimba, coconut roll, bamboo pin clatter, and strike fanfare (`Title -> transition -> Throw -> Strike -> sunset wave wipe -> Results`). |
| [`index.html`](./index.html) & [`app.js`](./app.js) | Interactive zero-library ES5-compatible 2D canvas player. Includes scene buttons, full-clip playback, optional live 13-joint overlay toggle (`Joints`), and WebAudio toggle. |
| [`fonts/`](./fonts/) | Local SIL OFL 1.1 display & UI fonts: **Lilita One** (11 KB) for sculpted titles/stamps and **Fredoka** variable 400–700 (30 KB) for sofa-legible UI and tabular scores, with license texts. |

## How Each Picture and Asset Was Made

### 1. Diorama Backdrops (`assets/bg-lane.webp`, `assets/bg-results.webp`)
- Generated via Nano Banana (`image-generator`) with strict art direction: handcrafted matte-clay & satin-lacquered honey-oak miniature diorama, golden-hour upper-right key sun, cool turquoise lagoon ambient fill, and completely empty playable surfaces (zero pins, balls, characters, or text).
- Resized cleanly to exact 1280×720 WebP (`bg-lane.webp`: 116 KB; `bg-results.webp`: 73 KB).
- **Exact perspective calibration**: We overlaid a pixel coordinate grid on `bg-lane.webp`, read the exact near foul-line edges (`y=656`, `x=610..1094`) and far backstop edges (`y=338`, `x=746..908`), solved the vanishing point `(814.5, 178)`, and locked `projectLane(x, z)` directly to that pinhole camera so every pin, shadow, chevron, and rolling coconut sits flush on the oak planks.

### 2. 3D-Shaded Toy Parts & Solid Directional Limbs (`assets/char_*.png`, `assets/prop_*.png`, `drawSolidLimb`)
- Rendered offline using **Three.js PBR** kept outside the repository (`~/.cache/p27-3b-tools/studio.html` driven by headless Chromium via `~/.cache/p27-3b-tools/bake-assets.mjs`), 2× supersampled with ACES Filmic tone mapping, soft PCF shadows, and a high-contrast golden-hour low-sun rig matching `bg-lane.webp` (strong warm low key sun from upper-right, restrained cool turquoise fill on the left shade side, warm sunset rim from upper-right-back, zero chalky sheen washout).
- **13-Joint Character Rig (2 full-chroma colorways: Coral `#d92f47` & Lagoon `#0f7bb0`)**:
  - **5 expressive sculpted heads** per colorway (`happy`, `aim`, `throw_look` turned 3/4 to watch the ball down the lane, `cheer`, `oops`) with glossy doll eyes, catchlights, plush smile cheeks, and a 3D plumeria behind the ear.
  - **Torso** (smooth `SplineCurve` lathe pear body + real PCF cast shadow from an invisible occluder head onto the upper chest + floral swim shorts + drawstring gold beads) and shared **3D plumeria neck lei** with dynamic swing lag.
  - **One solid, continuous, directionally-lit limb (`drawSolidLimb`)**: Instead of overlapping limb capsules that show round cap edges like balloons, each 2-bone limb (`shoulder -> elbow -> hand` or `hip -> knee -> ankle`, including the same-color paw & thumb) renders as a single continuous rounded path clipped with `source-atop` on a reusable offscreen scratch buffer, shaded smoothly in 10 velvety steps along the fixed world upper-right sun vector `(+0.78, -0.62)`. Verified across `0°` to `150°` in [`06-bend-strip.png`](./06-bend-strip.png) with zero cap edges and consistent light/shade orientation at every bend.
  - **Grounded perspective sneakers**: Pitched to match the lane and podium decks (`rotation.x = 0.22`) with warm cork soles and dark shaded ground-contact treads (zero white sliver), paired with tight per-foot contact shadows touching each sole.
- **Rolling Coconut (`prop_coconut_strip.png`)**: 16-frame 3D turntable strip with fibrous husk bump/color texture and 3 recessed dimples rotating under fixed golden-hour lighting.
- **Lacquered Bamboo Pins (`prop_pin_strip.png`)**: 8-frame 3D pitch strip (`0°` upright to `75°` side-tumble so falling and settled pins always read as full lacquered pins with red stripes, never flat discs).
- **Props**: Deep berry-coral 3-state glossy vinyl octopus (`idle`, `watch`, `cheer`), turned-wood beach stool with cushion, brushed-gold coconut trophy, and 1st/2nd place wooden podium steps.

### 3. Composed Stills & Clip (`01-title.png`..`05-poses.png`, `clip.mp4`)
- Rendered directly from the real 2D canvas page (`index.html` + `app.js`) at 1280×720 in headless Chromium.
- `clip.mp4` captures 315 deterministic frames at 30 fps (`t = 0..10.5s`) and muxes a procedurally synthesized 44.1 kHz island audio track (wooden marimba motif, coconut lane roll, hollow bamboo pin clatter, strike fanfare, and sunset cadence) with `ffmpeg`.

## Performance & Asset Budget (Measured)

Measured on this Mac in headless Chromium at 1280×720 (`capture.mjs --bench`), with Chromium CDP `Emulation.setCPUThrottlingRate({ rate: 6 })` across all 315 frames of the 10.5 s clip (draw-call instrumentation counts **both** the main 2D canvas and the offscreen solid-limb buffer):

| Metric | Target | Measured (Trial B) | Status |
| --- | --- | --- | --- |
| 2D canvas draw calls across clip (avg / peak) | ≤ 1,500 / frame | **738 avg / 1,155 max** | Pass (77% of cap) |
| Frame draw time @ 6× CPU throttle | ~12 ms / frame | **8.24 ms avg · 7.70 ms p50 · 17.30 ms p95** | Pass (avg/p50 well under 12 ms) |
| Runtime images (2 backdrops + 26 sprites) | < 3.0 MB | **1.67 MiB (1.75 MB)** | Pass (58% of cap) |
| Total payload incl. 2 local OFL fonts | < 3.0 MB | **1.71 MiB (1.80 MB)** | Pass |
| Runtime JS libraries in page | None | **0** (vanilla ES5 + 2D Canvas) | Pass |
| Safe zone & sofa type (≥ 24 px) | Inner 90% · ≥ 24 px | **Verified on all stills** | Pass |

Scene-by-scene draw call counts (main + offscreen limb buffer): Title **541**, Throw **748**, Strike **509**, Results **1,122**, 6-angle Bend Strip **1,276**, 5-Pose Sheet (5 simultaneous figures) **1,672**. Note: Results (`1,122` calls) drives two live characters simultaneously; the 17.3 ms p95 occurs only during those 2-character Results frames under 6× CPU throttling and can be halved in production by caching static Results poses once the podium settles.

## Art-Direction Iteration Log (4 Rounds)

- **Round 1 -> Round 2 (Anatomy, Proportions & Overlap)**:
  - Fixed a visible floating air gap between head and torso by seating the head anchor snugly into the plumeria lei (`44*s` above collar).
  - Replaced faceted torso control points with a 48-step `SplineCurve` lathe, replaced the boxy upper-lip cylinder with sculpted plush smile cheeks, fixed the sneaker strap orientation, and curved the trophy nameplate onto the cylinder.
  - Switched to chunkier, cuter toy proportions and fixed overlaps on Title, Camera Pill, and Pose Sheet.
  - Upgraded the strike sunburst to a radial gradient fade plus lane dust puffs.
- **Round 2 -> Round 3 (Grounding & Trophy Framing)**:
  - Raised the golden coconut trophy cleanly above Mina's hair tuft on `04-results.png` with zero overlap against either her face or the overhead lanterns.
  - Shifted the octopus onto clean open sand clear of the right teak rail, and angled Pose 3's raised arm upward for clean breathing room beside Pose 4.
- **Round 3 -> Round 4 (Lead Critique Pass — Rich Light, Solid Limbs, Grounding, Living Title, Big Strike, Matte/Sofa UI)**:
  - **Full-chroma lighting**: Removed chalky white sheen and boosted low upper-right golden key sun + cool left fill + warm rim + cast head-on-chest and arm-on-torso shadows so Coral, Lagoon, and the berry-coral Octopus pop immediately from a sofa.
  - **Solid zero-seam limbs (`0°–150°`)**: Replaced overlapping balloon limb capsules with one continuous `source-atop` directionally-lit limb volume (`drawSolidLimb`) and same-color integrated hands; verified across `0°..150°` in [`06-bend-strip.png`](./06-bend-strip.png).
  - **Grounded feet**: Replaced white soles with warm cork bevelled soles + dark ground-contact treads tilted in perspective, tucked ankle ends cleanly inside the shoe collar, and added tight per-foot contact shadows touching every sole on sand, lane, pose sheet, and podiums.
  - **Expressive throw**: Added wind-up anticipation, weight lunge onto the front foot with back heel lift, `throw_look` 3/4 head tracking the ball, secondary lei/head lag, and clear visual separation of the coconut leaving the hand.
  - **Bigger strike with slow-mo & real bounce/settle**: Replaced rail-hugging end-on pin discs with a 60 Hz 3D rigid-body bounce/roll/settle simulation, a 0.42× slow-motion beat, bounce dust puffs, and 3 foreground hero pins tumbling toward the viewer.
  - **Matte/wood UI & ≥ 24 px sofa type**: Replaced glossy glass pills with matte flat-tone clay badges and a carved wooden callout banner; bumped every readable TV label and scoreboard number to ≥ 24 px.
  - **Title scene**: Removed the duplicate coconut from the lane (one coconut in hand only) and added living rolling lagoon waves, pulsing sunbeams, and swaying dappled palm-leaf sand shadows.

---

## Half-Page Rulebook for the Other 31 Games

1. **Full-bleed diorama, never a box**: Every game fills 1280×720 edge-to-edge. Keep all text, HUD plaques, buttons, and raised character hands inside the inner 90% TV safe zone (`64..1216`, `36..684`).
2. **One shared tropical toy lighting rig**: Warm golden-hour key light from upper-right (`#fff2d6`), cool turquoise lagoon fill from left (`#9be9f2`), warm apricot rim (`#ffbe78`), and soft sand ground bounce. Never mix harsh neon or cold grey shadows into daytime worlds.
3. **One shared 13-joint toy cast**: All body games share the same pre-rendered 3D PBR character kit (`coral`, `lagoon`, `marigold`, `orchid`, `palm`, `sunset`, `hibiscus`, `sky`) with 4 sculpted faces (`happy`, `aim`, `cheer`, `oops`) and 3-slice spherical ball-joint limbs (`drawBallLimb`). Games add at most 1–2 costume accessories (hat, visor, paddle) rather than rebuilding the puppet.
4. **Calibrated ground contact**: Every standing character, prop, and backdrop gets a soft radial warm-brown contact shadow (`rgba(64,34,16,0.30–0.40)`) that shrinks and fades with height. Any perspective playfield (lane, court, pier) is solved from its backdrop's vanishing point.
5. **Tactile wood-and-glass UI + OFL type**: Use **Lilita One** (3D-extruded warm cream/gold) for titles and hero callouts (`STRIKE!`, `GOAL!`), and **Fredoka** (500–700, tabular figures) for scores and prompts. Frame scorecards in bevelled honey-teak + deep coastal-teal slate with brass rivets; replace raw camera wireframes with a frosted coastal glass pill showing a soft rounded silhouette.
6. **Earned transitions & one signature moment**: Never hard-cut between title, play, and results. Use elastic spring-in HUD cards, a 2-frame hit-stop + camera push + radial sunburst on each game's peak moment, and a warm wave wipe into a full-screen festive results stage with live celebrating characters.
7. **Hard TV budget per game**: 2D `<canvas>` only, ≤ 1,500 draw calls/frame, ≤ 12 ms at 6× CPU throttle, and ≤ 3 MB of compressed assets per game (shared character atlas cached once across all 32 games).

## Effort Estimate for One More Game

Because the **shared Toy Cast, 3-slice puppet renderer, wooden UI kit, camera silhouette pill, OFL fonts, and Three.js studio rig** are built once and reused across the entire catalog:
- **Standard body or phone game** (1–2 diorama backdrops + 3–5 custom 3D props/turntables + scene transitions + peak moment FX + sound cues): **2 to 3 focused days** (about 0.5 day backdrop generation & perspective lock, 0.5–1 day Three.js PBR prop baking, 1–1.5 days 2D canvas integration, tuning, and 2 art-review passes).
- **Hero showcase game** (multi-stage world, custom physics/camera zooms, custom mascot animations): **4 to 5 days**.
- **Catalog ramp**: After the first 3–4 games establish a reusable prop library (sand, water ripples, podiums, wooden plaques, palm/hibiscus particles, marimba/percussion synth), the remaining ~28 games average **~2 days each** when batched by environment biome (beach, pier, jungle, sunset deck, night market).

## What's Risky

1. **Perspective & lighting lock on generated backdrops**: Image-generated dioramas look lush immediately, but an off-center horizon or curved rail requires manual vanishing-point calibration—and if a game needs dynamic camera panning or parallax scrolling (like *Pier Run*), a single static backdrop breaks and must be split into layered parallax plates or rendered directly in 3D.
2. **2D pre-rendered rotation limits**: Pre-rendered 3D sprites look genuinely modelled from front/near-front angles, but side-on player turns or full 360° prop rotations require multi-frame strips (like our 16-frame coconut and 8-frame pin). Too many multi-angle sheets would quickly blow the 3 MB / game cap and old TV texture memory.
3. **Old TV GPU memory & image decode stalls**: A 1280×720 uncompressed RGBA texture takes ~3.7 MB in GPU RAM; decoding 30+ individual PNGs lazily on first draw can hitch a weak smart-TV browser. Production builds should pack character parts into 1–2 power-of-two sprite atlases and pre-upload them during the loading/ready screen.
4. **Cross-game art consistency across 32 titles**: Without a locked studio prompt template, shared color LUT, and fixed Three.js PMREM environment file, AI backdrops can drift in scale, saturation, or clay-vs-realistic rendering style from one game to the next.
5. **Audio autoplay on TV browsers**: Smart-TV browsers often block WebAudio until the first remote press; the shell must unlock one shared `AudioContext` on the first OK press and degrade silently if muted.
