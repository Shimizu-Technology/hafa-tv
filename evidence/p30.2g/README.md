# Hold a low MSE delay

An empty private `tv-stage.once` marker runs these four parts. The Stage still returns to photos within 60 seconds. Use the existing [marker instructions](../p30.2e/README.md) to run it.

| Resolution | Target | Burst pace | Hold |
| --- | ---: | ---: | ---: |
| 720p | 150 ms | 2× | 12 s |
| 720p | 150 ms | 1.25× | 10 s |
| 720p | 150 ms | 1.5× | 10 s |
| 1080p | 90 ms | 2× | 12 s |

For a custom MSE plan, `pace` accepts 1.1–2 and defaults to 2. `floor` is the minimum buffer reserve in milliseconds. It defaults to 35 ms or the target if that is lower. `seconds` accepts 2–50, subject to the Stage deadline. `catch: rate` uses timed bursts and returns to 1× between them. The controller waits for the rate change to settle and uses the observed overshoot to shorten the next burst. When the player waits for data, the controller moves up one target step and refills the buffer before resuming. After 20 seconds without waiting, it can move one step back toward the requested target.

Each `gamesStage:hold` line records the target, milliseconds to reach it and milliseconds spent in range. The phase's `head` and `e2e` give median, 95th percentile and maximum after reaching a target. Polled `e2e` still measures draw-to-poll time. The phase includes `waits`, `dropped`, `totalFrames` and `targetMs`. `counterStep` and `timeStep` are the observed median and maximum milliseconds between counter increases and in each media-time increment, respectively. MSE `freezes` and `gaps` measure stalled playback while new pieces arrive. Counter updates are used for frame totals.

In muted headless Chrome at 720p and 30 fps, the 150 ms target was reached in 2.03 seconds and held for 10.15 seconds. Median head lag was 170 ms and median draw-to-poll delay was 182 ms. The hold phase recorded zero waits and zero freezes. Physical TV verification is pending.
