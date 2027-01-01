# Measure MSE when the TV skips the frame callback

The one-shot Stage check still uses the private, signed `tv-stage.once` marker and returns to photos within 60 seconds. Leave the marker empty for the built-in plan: 720p rate walk, 720p jump walk, 1080p prefill and rate walk, and a final hold of up to 10 seconds at the smallest target that passed. The earlier [plan runbook](../p30.2e/README.md) has the marker command. The rules for file ownership, permissions and the eight-part limit still apply.

## The two clocks

MSE prefers `requestVideoFrameCallback`. If it has not fired within 300 ms of `playing`, the receiver switches to animation-frame polling and logs `clock=polled`. The polled count is the rise in `totalVideoFrames - droppedVideoFrames`. At each rise the receiver maps `currentTime`, rounded down to the picture on the media timeline, back to the draw timestamp.

That delay is an estimate from the draw to the player's poll observation. It skips the player's own path to the physical panel. The poll also cannot distinguish when individual pictures appeared within one batch. The cross-check reads the numbered strip once per step and reports `pixels=yes`, `black` or `error`. When it can read the number, `pixelMs` uses the time of that same read. A black or unavailable strip does not invalidate the counter path.

## Catch-up and recovery

New plan keys for MSE:

| Key | Values | Behavior |
| --- | --- | --- |
| `catch` | `rate`, `jump`, `prefill` | Rate uses up to 2× playback until near the target, then steers gently. Jump seeks once to a buffered key picture near the requested lag. Prefill encodes and sends the initial second as fast as the bounded pipeline allows, then uses rate catch-up. |
| `gap` | Integer 0–500 ms | One part may pause the feed after reaching the target. The phase logs how long it takes a picture drawn after the feed resumes to reach the player with lag back at the target. |

For example, to try grouped 1080p with accelerated prefill and a single 150 ms pause:

```json
[{"path":"mse","height":1080,"fps":60,"rate":10,"duration":"live","start":30,"behind":200,"catch":"prefill","gap":150,"seconds":8}]
```

The walk visits 1000, 700, 450, 300, 200, 130, 80, 50 and 35 ms. A step measures at least 1.5 seconds after reaching the target, subject to the absolute deadline. Each row gives the time to reach the target, reported fps, median/p95/max real lag, draw-to-poll delay, waiting events, drops and freezes (over 100 ms with no new picture). A slow step, waiting, drops, a freeze or a target it cannot reach stops the descent. If a previous step passed, the player backs up to it and tries a four-second hold. `walk-end` gives the candidate and the hold result. The final built-in part reuses a passing resolution and target for up to 10 seconds, depending on remaining time.

The phase logs `targetMs` from first measured playback to the first target, `fastDrops` for observed drops during 2× playback, `prefillMs` for sending the first second, and `gapRecovery` from feed resumption to a new picture at the target. `unknown` means the relevant measurement was unavailable or the action did not finish.
