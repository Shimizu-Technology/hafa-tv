# Stage media-element comparison

The current marker accepts [playback plans and latency walks](../p30.2e/README.md). This page records the comparison that preceded those controls.

The signed one-shot check compares H.264 through the TV’s media element with two smaller WebRTC video streams. Each phase uses a fresh peer connection so queued data from one phase cannot carry into the next. The check ends within the existing 60-second window and returns to photos. A failed phase logs its result and advances while there is time. The same marker, signed HTTPS exchange, host-only UDP and cleanup rules apply. [Operator commands and firewall details](../p30.2/README.md)

| Path | Size | Requested Mbit/s |
| --- | --- | ---: |
| MSE over the data channel | 1280 × 720 | 6 |
| MSE over the data channel | 1920 × 1080 | 8 |
| MSE over the data channel | 1920 × 1080 | 12 |
| WebRTC constrained baseline | 960 × 540 | 4 |
| WebRTC constrained baseline | 854 × 480 | 3 |

The stage draws the same scene at 60 fps for each phase. It uses Lantern Run when available and a moving pattern otherwise. The MSE path requests realtime AVC from WebCodecs with the platform encoder preference. It checks each sample for B pictures and non-monotone timestamps. It verifies or rewrites the baseline SPS to use zero reorder frames and a decoded picture buffer sized to the reference count. The video-only fMP4 stream has zero movie and fragment durations. Chromium 87 treats that combination as a live stream and uses a one-frame renderer preroll when low-delay live rendering is enabled. [Chromium 87 MP4 parser](https://chromium.googlesource.com/chromium/src/+/refs/tags/87.0.4280.144/media/formats/mp4/mp4_stream_parser.cc#594), [Chromium 87 video renderer](https://chromium.googlesource.com/chromium/src/+/refs/tags/87.0.4280.144/media/renderers/video_renderer_impl.cc#186)

The sender breaks each fragment into bounded data-channel messages and allows up to two retransmissions. The TV assembles each picture, then appends it once. Encoder skips leave the fragment timeline consecutive. After transport loss, the TV skips dependent pictures and requests a fresh key picture. Playback makes small rate corrections and only seeks to a fresh key picture near the buffered edge. The initial lag limit is 80 ms. Repeated jumps within 2.5 seconds raise the limit by 40 ms at a time, up to 250 ms, so a consistently late decoder has room to keep playing. The 18-second inactivity timer follows picture presentations. The 57-second receiver and 60-second service limits still bound the run.

The player discards old video at intervals. Sound stays separate. The first phase with enough pictures to measure sends 20 small flashes, 400 ms apart, with simultaneous clicks at the source for a high-speed recording.

Stage Chrome launches muted by default. Set `HAFA_SOUND=on` in the Games service environment for an audible optical recording. The local regression stays muted and verifies that all 20 reference clicks are scheduled.

## Reading the results

- `startup` is the interval from the phase’s data channels opening to the first picture report. The first encoder can take several seconds to start. A successful phase measures the next 3.3 seconds, with its first 400 ms excluded from the rate and latency samples. `steady` is the time from connection to the end of the first second at 58 fps or more without a gap over 100 ms. A phase with no picture logs the full attempted draw span.
- `shown` counts picture reports that reached the stage. `sent` counts source draws in the measured interval, including inputs the encoder skipped. `fps10` is the reported pictures per second in tenths, calculated over that draw interval. Lost reports reduce this rate. `dropped` uses the TV’s playback-quality counter. The MSE path matches frame timestamps to source draws with zero canvas reads. The WebRTC path reads a one-pixel-high strip every fourth callback, or every eighth after a read takes more than 5 ms.
- `appendFrames10` is median, p95 and maximum from the start of append to browser presentation, in tenths of a 60 Hz frame. `decoderFrames10` uses the browser’s encoded-packet submission to decoded-frame-ready interval in the same units. When frame timing is absent, WebRTC can supply its average decoder time. The log says `unknown` when the browser exposes neither. [Video frame callback metadata](https://wicg.github.io/video-rvfc/#dom-videoframecallbackmetadata-processingduration)
- `head` is the playhead lag behind the newest assembled picture in milliseconds. `jumps` counts seeks, `seekLimit` is the final lag threshold in milliseconds, and `rateChanges` counts changes to playback speed. `jumpGap` records the time from the last presentation to the first after a seek. `clockRtt` is the fastest observed data-channel clock round trip in that phase. `e2e` uses it to estimate source draw to browser presentation. The 20 flashes and clicks measure the physical panel separately.
- `reorder`, `dpb` and `spsRewritten` describe the SPS sent in the MSE init fragment. `encode` measures WebCodecs submission to output for MSE, and the existing encoder stats for WebRTC. `kbps` measures encoded AVC payload for MSE and RTP video payload for WebRTC. The target rate is a cap or encoder target depending on the path.
- The MSE receiver reports decoder implementation as `unknown`. Compare the 720p and 1080p append-to-presentation delay and browser rate, then use the optical check to measure panel delay. Smooth playback and short delay show whether the path is usable. They cannot on their own identify the decoder implementation.

## Process priority on the mini

The Stage inherits the Games service’s Interactive launchd class. Its Chrome process disables background timer throttling and renderer backgrounding. Realtime encoding and bounded buffers keep the Stage from spending CPU on queued pictures it can no longer show in time. The phase log separates draw rate, encoder delay, line delay and playback delay so an overloaded run can be compared with a quieter one. Interactive scheduling gives the Stage no reserved cores. Run the check when competing work allows it, and keep the measurements from a loaded run so the difference is visible.

## Local measurements

The earlier muted signed run at `789c530` used two Chrome 159.0.8154.113 processes on the same Mac and the Lantern Run fixture from commit `05e25afde1dba6bc8c15ebf10b39355f106550d8`. The three MSE phases had append-to-presentation p95 between 0.9 and 1.5 frames, with zero measured freezes over 100 ms. The cold first phase took 3.94 seconds to its first acknowledged picture. The run drew 20 flashes and scheduled 20 clicks. The historical log’s `presentedFps10` can overcount after seeks and was removed. The table uses `shown`, `sent` and `fps10`. [Original log](measurements.txt), [TV test picture](tv.png).

| Phase | Shown / sent | Reported fps | Draw to presentation p95 | Playback drops |
| --- | ---: | ---: | ---: | ---: |
| MSE 720p at 6 Mbit/s | 170 / 174 | 58.6 | 29 ms | 6 |
| MSE 1080p at 8 Mbit/s | 168 / 174 | 57.9 | 29 ms | 5 |
| MSE 1080p at 12 Mbit/s | 163 / 174 | 56.2 | 45 ms | 7 |
| WebRTC 540p at 4 Mbit/s | 168 / 174 | 57.9 | 29 ms | 6 |
| WebRTC 480p at 3 Mbit/s | 168 / 174 | 57.9 | 29 ms | 5 |

A separate test denied the first MediaSource, received the next phase over a fresh connection, and used Back to return to photos. The isolated Chromium 87.0.4280.0 snapshot loaded the receiver scripts and exposed the video frame callback. It lacked H.264 support through both MSE and WebRTC. Playback compatibility, decoder implementation and panel delay remain open on the physical TV.

The review fix passed the simulated inactivity and slow-decoder tests. The slow decoder sought to three fresh key pictures, raised its limit to 160 ms, and continued presenting. A muted Chrome rerun on the loaded Mac lost its signed TV heartbeat before the first offer. It produced no new video timings.
