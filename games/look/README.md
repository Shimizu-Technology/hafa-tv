# Hafa TV Games · Shared Look & Art (`games/look/`)

Shared visual system, eight accessible player colours + non-colour patterns, two UI kits (`phone-kit.css` and `screen-kit.css`), 24 live-game SVG sprites, and 12 game choosing-wall icons for Hafa TV's party games.

Every picture belongs to the same flat storybook family as `games/art/`: `256x256` canvas, `#1A2332` rounded ink outlines, flat shapes with 1–2 tints, zero lettering, and strict validation through `validateSvg()` from `games/content.mjs`.

## Files

| File | Purpose |
| --- | --- |
| `tokens.css` | Shared colours, `--k-*` custom properties, 8 player colour slots (`.k-player-1`..`.k-player-8`), and 8 pure-CSS geometric patterns (`.k-pattern-1`..`.k-pattern-8`). |
| `palette.mjs` | Zero-dependency metadata for the 8 player colours, `recolorSprite(svg, playerIndex)` helper, and WCAG contrast / Viénot 1999 CVD / CIELAB DeltaE2000 helpers. |
| `phone-kit.css` | Phone (320–430 px) and tablet (>= 640 px) UI kit. All classes prefixed with `k-`. |
| `screen-kit.css` | TV UI kit for 1280×720 and 1920×1080 with 5 % overscan-safe margins, `>= 24 px` text at both sizes, and older TV browser CSS rules (no `gap`, `inset`, `position: fixed`, `display: grid`, `clamp()`, or `dvh`). |
| `sprites/*.svg` | 24 shared live-game sprites (crabs, outrigger canoe, basket, coconuts, hazards, tiling reef pieces, wave, buoy, finish line, three shrinking islands, paint splats, power-up tokens, palm shadow). |
| `icons/*.svg` | 12 choosing-wall game icons with zero lettering, legible at 120 px and 300 px. |
| `gallery/` | Reviewer-only static preview pages (`phone.html`, `tv.html`, `sheets.html`). Never served by the game server. |
| `look.test.mjs` | Automated checks for WCAG contrast, CVD separation, SVG validation, recolouring, tiling, CSS rules, and gallery isolation. |

## Eight Player Colours & Patterns

Every primary swatch holds **>= 3.0:1** WCAG non-text contrast against both dark blue (`#08131C`, `#0B1D2A`) and white/cream (`#FFFFFF`, `#FFFDF8`). Every paired ink holds **>= 4.5:1** text contrast on the swatch, `--k-pN-light` holds **>= 5.9:1** on dark blue surfaces (`#122B3E`), and `--k-pN-dark` holds **>= 5.3:1** on white.

| Slot | Name | Hex | Pattern | Sample animal | vs `#08131C` | vs `#FFFFFF` | Ink contrast |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Coral | `#C72646` | Polka dots (`dots`) | `avatar-01` | 3.39:1 | 5.53:1 | 5.53:1 (`#FFFFFF`) |
| 2 | Sky | `#1294F0` | Ocean waves (`waves`) | `avatar-12` | 5.82:1 | 3.22:1 | 4.90:1 (`#1A2332`) |
| 3 | Marigold | `#B58E00` | Diagonal stripes (`stripes`) | `avatar-10` | 6.10:1 | 3.07:1 | 5.14:1 (`#1A2332`) |
| 4 | Orchid | `#7149F5` | Diamonds (`diamonds`) | `avatar-07` | 3.55:1 | 5.28:1 | 5.28:1 (`#FFFFFF`) |
| 5 | Lagoon | `#007C70` | Chevrons (`chevrons`) | `avatar-06` | 3.68:1 | 5.10:1 | 5.10:1 (`#FFFFFF`) |
| 6 | Hibiscus | `#F0489A` | Open rings (`rings`) | `avatar-05` | 5.44:1 | 3.44:1 | 4.58:1 (`#1A2332`) |
| 7 | Palm | `#1FA65E` | Woven grid (`grid`) | `avatar-09` | 5.96:1 | 3.15:1 | 5.02:1 (`#1A2332`) |
| 8 | Sunset | `#AD6306` | Horizontal bars (`bars`) | `avatar-11` | 4.07:1 | 4.60:1 | 4.60:1 (`#FFFFFF`) |

Minimum pairwise CIELAB DeltaE2000 across all 28 pairs:
- **Normal vision:** 18.0
- **Protanopia:** 9.5
- **Deuteranopia:** 9.5
- **Tritanopia:** 9.0

## Recolouring Sprites

`crab-idle.svg`, `crab-dash.svg`, `crab-dizzy.svg`, `canoe.svg`, `splat-a.svg`, `splat-b.svg`, and `splat-c.svg` bake in Player 1's hex trio (`#C72646` primary, `#941933` shade, `#FF8096` highlight) so every file strictly passes `validateSvg()` on disk. Swap those three hexes via `recolorSprite(svg, playerIndex)` (or plain ES5 `.replace()` on the TV) before rasterising into an offscreen canvas at game start.

## Using the Kits

- **Phone (`phone.js` / `phone.css`):** link `tokens.css` + `phone-kit.css`, add `.k-phone` on `<body>`, and compose `.k-phone-stage`, `.k-t-*`, `.k-btn*`, `.k-pad*`, `.k-slider*`, `.k-countdown*`, `.k-timer*`, `.k-score*`, `.k-winner*`, `.k-strip*`, and `.k-game-*`.
- **TV (`screen.js` / `screen.css`):** link `tokens.css` + `screen-kit.css`, add `.k-tv` on `<body>` and `.k-tv-stage` for the 5 % safe zone. Drive `.k-timer-fill` by updating `--k-progress` (`0`..`1`) or `transform: scaleX(...)` directly so only `transform` animates.

## Testing

```sh
node --test games/look/look.test.mjs
```
