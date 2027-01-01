# Stage latency measurement

The current one-shot marker runs the [media-element comparison](../p30.2c/README.md). The operator commands below still apply. The original WebRTC measurements remain here for comparison.

This one-shot check runs the transport and measurement before the live game integration. The signed TV browser displays H.264 from a private headless Chrome stage. If the stream fails, the check returns to photos. A live game will need to connect its ordinary frames and cues to the stage and resume local drawing at the same game state after a failure.

## On the mini

After installing the reviewed Games code, run the probe as the same account and with the same Node binary as the service. It starts isolated Chrome profiles, measures a brief H.264 loopback and removes the profiles. It prints the installed Chrome version, CPU, RAM, ANGLE renderer, Chrome's video encode capability and the encoder evidence WebRTC exposes. The command runs from your login session as the Games user and streams to the mini's own address. The signed TV run exercises the launchd session and the LAN path.

```sh
sudo -u _hafagames "$(/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:0' /Library/LaunchDaemons/com.shimizu.hafa-games.plist)" /usr/local/lib/hafa-games/games/stage.mjs --probe "$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:HAFA_GAMES_INTERFACE' /Library/LaunchDaemons/com.shimizu.hafa-games.plist)"
```

Then arm the check once and choose **Games** on the TV. The Games service needs its configured private state directory. The standard house-camera installation already provisions this directory.

```sh
sudo -u _hafagames /bin/sh -c 'umask 077; set -C; : > /private/var/db/hafa-games-state/tv-stage.once'
```

```sh
sudo tail -n 0 -F /private/var/log/hafa-games.log | awk '/^gamesStage:/ { print; fflush() }'
```

The stage serves its page on an ephemeral loopback port. Signalling uses the existing signed TV HTTPS port, with host UDP ICE restricted to the two known LAN peers. The media uses dynamic UDP ports: allow the Games Chrome process to send UDP to the TV on the LAN and allow stateful replies. The app needs no router forwarding, public listener, fixed inbound media port, STUN server or TURN server. A network that blocks direct peer traffic will fail this check. The mini and TV still need to verify the actual firewall and interface behavior. [RFC 8445](https://www.rfc-editor.org/rfc/rfc8445.html)

The stage runs the same moving scene at 720p with caps of 6 and 10 Mbit/s, and at 1080p with caps of 6, 10 and 15 Mbit/s. It includes Lantern Run when the installed Games code has its portable scene. The runner excerpt uses synthetic frames, obstacles and gestures. Its existing quality preset draws the world at 900p and is composited into the requested stream size. One more 1080p/10 Mbit/s phase reads every fourth presented picture on the TV. This comparison uses Lantern Run when available and Pattern otherwise. Pattern on its own may use far less than the cap. Check the sampled bitrate before drawing conclusions about 15 Mbit/s.

At the end, twenty small light pulses on the TV have matching clicks at the source machine. The clicks require an audible output on the mini. A 240 fps phone can film the screen and record those clicks as a physical check. The acoustic reference still includes the mini's audio output delay, sound travel and the phone's audio/video timing.

## Reading the results

- Each `gamesStage:pattern` or `gamesStage:lantern` row logs about 300 ms after its phase ends and stays in the log if the TV leaves. The signed TV reports `gamesStage:tv:back`, `stall`, `no-picture`, `late` or `done`. The service also logs `late` at the 60-second cutoff if the TV cannot report it.
- `fps10=598` means the stage heard about 59.8 pictures per second across the full sent window. Lost data-channel reports lower this rate. Gaps over 100 ms count as freezes, including the leading and trailing gaps between sent and observed video. `size` is the last delivered size and `minSize` is the minimum observed size. `dropped` is the change in the browser's playback drop counter during the sampled window.
- `presentedFps10` uses the browser's cumulative presented-frame count, where available. `reads` counts frame-number readbacks and `read` gives their cost. The TV reduces reads to one in four if three consecutive reads take more than 5 ms. Compare `reads` with `shown` to tell whether it reduced sampling before the planned `stride=4` phase. Browsers without the video frame callback need a readback to identify a new picture. Sparse timing samples use the most recent frame tag to place unread callbacks in a phase, so a few near the boundary may be assigned to the adjacent phase. [Video frame callback metadata](https://wicg.github.io/video-rvfc/)
- Timing triples are median, p95 and maximum in milliseconds. `e2e` estimates draw-to-browser-presentation using the lowest observed data-channel round trip to align the clocks. `ack` measures draw-to-ack on the stage clock. `arrival` ends when the last RTP packet arrived, if the receiver supplies that timestamp. Sampled presentations and round-trip asymmetry affect the estimate. Panel scanout requires the optical check.
- `encode`, `buffer` and `decode` summarize per-frame averages over getStats sampling windows. `frameDecode` uses individual frame metadata where available. `line` is half the ICE round trip and `kbps` reports sampled video payload bitrate. These averages come from different samples. The receiver checks Chromium 87's video track for jitter counters and recognizes its external decoder and software fallback. Chrome can withhold implementation evidence, reported as `unknown`. [WebRTC statistics](https://www.w3.org/TR/webrtc-stats/), [Chromium 87 decoder adapter](https://chromium.googlesource.com/chromium/src/+/refs/tags/87.0.4280.144/third_party/blink/renderer/platform/peerconnection/rtc_video_decoder_adapter.cc), [WebRTC 4280 stats collector](https://webrtc.googlesource.com/src/+/refs/branch-heads/4280/pc/rtc_stats_collector.cc)
- Startup measures data-channel open to the first frame acknowledgement, with up to 14 seconds on the stage and 18 seconds from the start of the TV receiver. Each phase lasts 2.5 seconds and the rate excludes its first 450 ms. `steady` is the time since the settings changed when the first full second at 58 fps or higher without a gap over 100 ms finished. `worstAt` gives the time since the check opened when the largest gap began. The end line also gives the largest gap across the run.
- The target is under 70 ms median and 100 ms p95, at least 58 shown pictures per second and no freeze over 100 ms. At 70–130 ms, compare the lower cap and 720p rows first. If encoding dominates, test smaller slices with an encoder that exposes slice control. Verify the negotiated baseline profile before testing B-frame or reordering settings. If playout dominates, compare low-latency MSE and a JPEG canvas stream independently. The TV's earlier check did not expose WebCodecs.

[Mac test picture](tv.png) shows the stream from the signed measurement path. The mini's Games-account probe exercised local H.264. The signed run on the physical TV and panel latency remain to be measured.

## Mac comparison

[Read the complete signed-run measurements](measurements.txt). This was a same-Mac test with separate Chrome and Chromium processes and the upstream Lantern scene at commit `99131b3a3bb6890ef663ef2c56fa0869d076d20c`. Chrome reported Metal and accelerated encode capability. The run logs browser-reported logical core counts; the mini probe also prints the local CPU model. The stream negotiated H.264, but neither browser exposed the implementation in the session's stats. The stage emitted 20 pulses and scheduled 20 clicks.

The native Mac ARM archive did not provide the checked Chromium 87 snapshot range. The receiver keeps its ES5 syntax and feature-detects the playout and frame callback APIs. Its actual Chromium 87 compatibility needs the physical TV check.
