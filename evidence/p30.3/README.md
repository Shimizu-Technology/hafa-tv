# p30.3, step 1: how Lantern Run looks

Pip, 150 metres of Market Pier at golden hour, the three obstacles and the spark, drawn in real time by `games/modules/lantern/look/`. Every picture here comes straight from the painter. Nothing was retouched.

| File | What it shows |
| --- | --- |
| `pip-sheet.png` | Front, side, back, the second runner. Faces: grin, keen, effort, ouch, sad, joy. Moves: run, fast run, step left, step right, jump, land, slide, flare, hit, stumble, lost, dance |
| `pier.mp4` | 15 s, 1080p60, real speed: run, jump with a spark, step left, slide with a spark, step right, flare, hit and stumble, delivered |
| `lost.mp4` | 3.4 s: the lantern goes out. One run can't be both lost and delivered |
| `still-1-run.png`, `still-2-stack.png`, `still-3-delivered.png` | Stills, 1080p |
| `far-30m.png` | Rail, beam and stack at 30 m, in colour and in grey: cut from the middle of 1080p pictures, not scaled |

The run uses pretend data (`look/pretend.js`) fed through the real `world.js`, so camera, poses, obstacles and events are the game's own.

## Numbers

M1 Max, Chrome with Metal, headless, 1920x1080, one runner.

| | |
| --- | --- |
| One picture with the graphics chip kept busy | 2.2 ms, slowest stretch of 1.5 s: 2.26 ms |
| 15 s at real speed | 59.7 pictures a second, longest gap 16.8 ms, none late |
| Single picture, drawn and waited for, 60 a second of game time | median 7.5 ms, p99 9.6 ms, worst 10.6 ms |
| Script per picture | about 1 ms |
| Draw calls, all passes | 172 at most |
| Triangles, all passes | 2.24 million at most |
| Load until the first picture | 1.6 to 2.2 s, 3.3 s at worst |
| Memory | about 100 MB of script heap, 67 geometries, 22 textures. Graphics memory was not measured |

The two times for one picture differ because of how they are taken. Waiting for each picture lets the chip slow down between pictures, and it includes the wait itself: an empty scene with only the last pass already takes 2.8 ms that way. The first line is the cost of the work.

**Not measured: the M4 mini.** If it has 2 to 2.5 times less graphics power, the first line becomes about 4.5 to 5.5 ms against the budget of 8. That is an estimate. Two runners side by side draw about twice as much (285 calls, 5 million triangles) and were only looked at, not timed.

## Rounds

Looked at in full size, then small, next to `evidence/p27.4/02`.

1. Sky was black, post tops had holes of light, Pip's scarf lagged a whole world behind. Fixed all three. First real colours.
2. Everything had the same orange. Plum came into the left of the sky, the boards got narrower and paler, curbs got sawn ends, step dust became fainter.
3. Flags were slivers, sparkles stayed behind, clouds had drawn outlines, the flare was fog. Market folk, gulls and petals moved in. Hut windows were lit.
4. Folk hid behind their fruit and obstacles went muddy in the shade. Folk grew, obstacles got a little light of their own, paper lanterns became round.
5. Tail, bag and scarf made one knot on Pip's back. The tail now swings out to the side, the scarf shows its breadth, Pip has a gold rim. A white patch on the coat is gone.
6. The flare was hardly noticed. It now sends a wave of warm light over the pier. The stack breaks into planks. The finish camera steps back so that the dance can be seen.
7. Sparks trailed behind Pip, board seams glittered, a pole stood in the finish shot. Fixed. Two runners side by side checked.
8. Pip got a bit more light to stand out from across the room. A rope that hung in the air was taken off the stack.
9. Each obstacle alone at 30 m, in grey: the beam was lost among the lights behind it. It got a heavy dark bar and darker posts, and the haze no longer swallows obstacles. Now all three are known by shape (`far-30m.png`). The rail is the thinnest of them.

## Still open

- **The module loader refuses the folder.** `games/modules.mjs` accepts only files listed in `game.json`, 128 KB each at most, and `look/three.js` is 545 KB. Merged as it is, Lantern Run is left off the shelf. See the pull request for the one line that solves it.
- There is no score, lamp count or text in this painter yet. `scene.js` draws those.
- The finish shot moves the camera of `world.js` back along the boards, because Pip was cut off at the waist. Everything else uses that camera as it is.
- Only Market Pier exists. The other places, the wave and the tower from close by are the next step.
- The painter is an ES module. The TV page loads classic scripts, so the stage has to import it or it has to be bundled.
