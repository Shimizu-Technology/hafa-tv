# Lantern Run try-out

The world and controls are working in the live-game fixture. The TV currently shows a controls panel. Course rendering and physical timing are the next checks.

## Fixed-course bots

Each cell is cleared share of judged gates, then losses out of 36 runs. The bots use a 15-look/s fixture, sampled capture ages of 115–155 ms, a read delay, missed cues, timing jitter, and slower responses near the end. The rules apply the same pose window and damage rules to all three.

| Pace | Clumsy | Ordinary | Good |
| --- | --- | --- | --- |
| Gentle | 77%, 34/36 | 94%, 1/36 | 98%, 1/36 |
| Regular | 78%, 35/36 | 91%, 19/36 | 98%, 2/36 |
| Fast | 76%, 36/36 | 93%, 21/36 | 98%, 0/36 |

All 19 ordinary Regular losses were after 40 s, with a median loss at 48 s. The ordinary Fast median loss was 45 s. The idle runner lost before 19 s from Go, and the moving runner beside them finished. The good bot still clears Fast reliably. Confirm how much headroom the household wants above Regular once the route look-ahead is visible.

Course checks walk 500 seeds through each pace and verify adjacent-lane reachability, time to recover and scheduled warning limits. The fixed Regular schedule has no gap above two seconds once the second section begins, with late demands 1.3–1.8 s apart before the finish. The body bench verifies uncertain contacts keep their pip, a charged flare absorbs one hit, and the two camera places can run from one phone seat.

## Inputs and retry

The real localhost game pages received arrow key and swipe starts on the TV's event stream before advancing the manual server clock. The pose bench verified that a fresh camera gesture can do the same for either runner. The real camera page also sent a cue from a synthetic body to the TV page. A late pose, repeated cue, or other seat cannot send a preview. Scoring still waits for the authoritative pose. Camera inputs keep the existing 69-number pose. Two normally unused controller axes hold the optional discrete codes, and the TV hears the codes without receiving another body outline.

The loopback thumb test lost and started moving again within four simulated seconds. It also checks 44 px controls and horizontal fit at 320×568, 390×844, and 844×390. A real device film is still needed for physical response, frame gaps, and loss to playable retry at normal speed.

Reproduce the focused checks from the worktree:

```sh
nice -n 5 node --test --test-concurrency=1 games/modules/lantern/{rules,pages}.test.mjs games/camera/intent.test.mjs
nice -n 5 node --test --test-concurrency=1 --test-name-pattern='lantern' games/try/each.test.mjs
```

For the picture phase, test whether the cue is visible on the first available draw under the TV's measured frame budget. Then film the same routes with deliberate late jumps and missing looks. The seeded and fixed courses stay available side by side. Named participants and couch turns are separate room work.
