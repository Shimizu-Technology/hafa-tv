# Stage playback plans

The latest Stage adds [frame-count polling, catch-up methods and recovery holds](../p30.2f/README.md). The marker commands below still apply.

The one-shot signed Stage check can read a private plan from `tv-stage.once`. Leaving it empty runs the built-in comparison. To try another plan on an installed version, create the marker as the service account with mode `0600` in its private state directory. Keep the JSON on one line. For example, with the standard deployment directory:

```sh
sudo -u _hafagames /bin/sh -c 'umask 077; set -C; cat > /private/var/db/hafa-games-state/tv-stage.once' <<'EOF_PLAN'
[{"path":"mse","height":720,"rate":6,"fps":60,"duration":"long","start":30,"walk":"on"},{"path":"rtc","codec":"vp9","height":720,"fps":60,"rate":5,"seconds":3}]
EOF_PLAN
```

Then select **Games** on the TV. The service consumes the marker once, accepts one to eight parts, and gives each part a fresh signed peer connection. Invalid content logs `gamesStage:plan:invalid` and runs the built-in plan. The check keeps its existing 60-second deadline and returns to photos. [Operator log and firewall commands](../p30.2/README.md)

| Key | Allowed values | Default |
| --- | --- | --- |
| `path` | `mse`, `rtc` | `mse` |
| `codec` | `baseline` or `high` for H.264, plus `vp8` and `vp9` for RTC | `baseline` |
| `height` | 360, 480, 540, 720, 1080 | 720 |
| `rate` | Integer 1–20 Mbit/s, shared across tiles | 6 |
| `fps` | 30 or 60 | 60 |
| `behind` | Requested MSE playhead lag, 20–1500 ms | 1000 |
| `start` | Minimum contiguous MSE pictures before calling play, 1–60 | 30 |
| `jump`, `steer` | `on`, `off` | Jump on, steer off |
| `duration` | `live` with unspecified duration, or `long` with a 120-second duration | `live` |
| `group` | Integer 1–8 MSE pictures per append | 1 |
| `tiles` | 1, 2 or 4 RTC tracks. Use height other than 480 for multiple tiles. | 1 |
| `seconds` | Integer 2–10 for the non-walk measurement after the first picture | 3 |
| `walk` | `on`, `off`. MSE only. | `off` |

The built-in plan starts with two 720p walks, one live and one long. The 1080p walk uses the duration that got to the smaller smooth target at 720p, using long if neither got there. The remaining parts try 720p VP9, 720p H.264 in four tiles, and 540p VP8. Each phase has a time budget so the walks leave time for later parts. A final non-walk phase can still run the 20 optical flashes and reference clicks when the plan leaves enough time. The installed service must opt in to audible output with `HAFA_SOUND=on`.

## Read the player and latency logs

- `gamesStage:player` gives snapshots after 1, 2 and 4 seconds of the data channel being open, as far as the phase gets. Each snapshot lists the checkpoint in ms, ready state, current time in ms, the end of the buffer minus the playhead in ms, total frames, and dropped frames. It also lists the first ten media events in order with ms since the receiver opened the phase and the numeric media error code. `play` records whether the explicit play call was refused, and `firstAppend` gives the time from the first append to the first picture, which may be a preview. Rate and walk measurements begin after the player reports `playing`. Tiled playback samples the first tile’s player and reports unmatched picture tags separately.
- For a walk, the player prebuffers enough to start about 1000 ms behind. The Stage measures that baseline, then 700, 450, 300, 200, 130, 80 and 50 ms in 1.5-second steps. With jumps enabled, each step can make one forward seek. With steering enabled, playback speed can catch up. There is no startup seek inside an already buffered range and no playback-rate correction before the first picture. Each `gamesStage:walk` row gives the requested target, observed report rate, median/p95/max draw-to-presentation, freezes and median actual lag. The walk stops on a freeze, a slow rate, a target it cannot reach, or the time budget. `walk-end` gives the smallest target that passed and the measured median lag at that target.
- The tiled path has a separate encoded stream and decoder per tile. It joins decoded tiles by visible frame tag and waits for a match before drawing. A missing or late tile can lower the assembled picture rate. Its latency ends at drawing the matching canvas; the single-stream path uses the media element’s presentation callback.
- WebRTC’s Chromium 87-era source sets VP8 and H.264 software decoder threads to one. VP9 can request two threads at 720p, scaling with resolution up to the core count when the resolution is known. Decoder selection and useful parallelism remain measurements on the physical set. [VP8 source](https://webrtc.googlesource.com/src/+/refs/branch-heads/4280/modules/video_coding/codecs/vp8/libvpx_vp8_decoder.cc#154), [VP9 source](https://webrtc.googlesource.com/src/+/refs/branch-heads/4280/modules/video_coding/codecs/vp9/vp9_impl.cc#1740), [H.264 source](https://webrtc.googlesource.com/src/+/refs/branch-heads/4280/modules/video_coding/codecs/h264/h264_decoder_impl.cc#195)

## Local coverage

The muted signed Chrome test exercised a live 720p walk, grouped long-duration High Profile AVC at 30 fps with jumps off, long-duration AVC at 1080p, VP9, four matching H.264 tiles, and two matching VP8 tiles. It also verified no-picture recovery to the next peer, Back, missing Chrome, and all 20 scheduled reference clicks while muted. The final local walk advanced from 1000 ms through 200 ms and reported a slow step at 130 ms. That shows the walk and stop report working. The smallest smooth delay on the TV remains to be measured.
