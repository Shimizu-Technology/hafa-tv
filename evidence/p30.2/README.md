# Stage latency measurement

This one-shot check runs the transport and measurement before the live game integration. The signed TV browser displays H.264 from a private headless Chrome stage. If the stream fails, the check returns to photos. A live game will need to connect its ordinary frames and cues to the stage and resume local drawing at the same game state after a failure.

## On the mini

After installing the reviewed Games code, run the probe as the same account and with the same Node binary as the service. It starts an isolated Chrome profile, measures a brief H.264 loopback and removes the profile. It prints the installed Chrome version, CPU, RAM, ANGLE renderer, Chrome's video encode capability and the encoder evidence WebRTC exposes.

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

The stage runs the same moving scene at 720p and 1080p with 6, 10 and 15 Mbit/s caps. It includes Lantern Run when the installed Games code has its portable scene. The runner excerpt uses synthetic frames, obstacles and gestures. Its existing quality preset draws the world at 900p and is composited into the requested stream size. The stage reports the delivered dimensions and sampled bitrate so a lower resolution or a bitrate far below its cap is visible.

At the end, twenty small light pulses on the TV have matching clicks at the source machine. The clicks require an audible output on the mini. A 240 fps phone can film the screen and record those clicks as a physical check. The acoustic reference still includes the mini's audio output delay, sound travel and the phone's audio/video timing.

## Reading the results

- Each `gamesStage:pattern` or `gamesStage:lantern` row shows one resolution and bitrate cap after warm-up. `fps10=598` means 59.8 pictures per second. A freeze is a gap over 100 ms between observed pictures. `dropped` is the change in the browser's playback drop counter during the sampled window.
- Timing triples are median, p95 and maximum in milliseconds. `e2e` estimates draw-to-browser-presentation using the lowest observed data-channel round trip to align the clocks. `ack` measures draw-to-ack on the stage clock. `arrival` ends when the last RTP packet arrived, if the receiver supplies that timestamp. Sampled presentations and round-trip asymmetry affect the estimate. It does not measure panel scanout. [Video frame callback metadata](https://wicg.github.io/video-rvfc/)
- `encode`, `buffer` and `decode` summarize per-frame averages over getStats sampling windows. `frameDecode` uses individual frame metadata where available. `line` is half the ICE round trip and `kbps` reports sampled video payload bitrate. These measurements do not add up to an exact per-frame breakdown. Chrome can withhold encoder or decoder implementation evidence; `unknown` keeps that uncertainty visible. [WebRTC statistics](https://www.w3.org/TR/webrtc-stats/)
- Startup measures data-channel open to the first frame acknowledgement. The per-mode windows exclude startup and the first 450 ms after each change. The target is under 70 ms median and 100 ms p95, at least 58 shown pictures per second and no freeze over 100 ms. At 70–130 ms, compare the lower cap and 720p rows first. If encoding dominates, test smaller slices with an encoder that exposes slice control. Verify the negotiated baseline profile before testing B-frame or reordering settings. If playout dominates, compare low-latency MSE and a JPEG canvas stream independently. The TV's earlier check did not expose WebCodecs.

[Mac test picture](tv.png) shows the movie from the signed measurement path. Physical TV, mini service-account encoding, and hardware latency remain to be measured.

## Mac comparison

[Read the complete signed-run measurements](measurements.txt). This was a same-Mac test with separate Chrome and Chromium processes and the upstream Lantern scene at commit `99131b3a3bb6890ef663ef2c56fa0869d076d20c`. Chrome reported Metal and accelerated encode capability. The run logs browser-reported logical core counts; the mini probe also prints the local CPU model. The stream negotiated H.264, but neither browser exposed the implementation in the session's stats. The stage emitted 20 pulses and scheduled 20 clicks.

The native Mac ARM archive did not provide the checked Chromium 87 snapshot range. The receiver keeps its ES5 syntax and feature-detects the playout and frame callback APIs. Its actual Chromium 87 compatibility needs the physical TV check.
