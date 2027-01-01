# Stage media-element comparison

The signed one-shot check compares H.264 through the TV’s media element with two smaller WebRTC video streams. Each phase uses a fresh peer connection so queued data from one phase cannot carry into the next. The check ends within the existing 60-second window and returns to photos. A failed phase logs its result and advances while there is time. The same marker, signed HTTPS exchange, host-only UDP and cleanup rules apply. [Operator commands and firewall details](../p30.2/README.md)

| Path | Size | Requested Mbit/s |
| --- | --- | ---: |
| MSE over the data channel | 1280 × 720 | 6 |
| MSE over the data channel | 1920 × 1080 | 8 |
| MSE over the data channel | 1920 × 1080 | 12 |
| WebRTC constrained baseline | 960 × 540 | 4 |
| WebRTC constrained baseline | 854 × 480 | 3 |

The stage draws the same scene at 60 fps for each phase. It uses Lantern Run when available and a moving pattern otherwise. The MSE path requests realtime AVC from WebCodecs with the platform encoder preference. It checks each sample for B pictures and non-monotone timestamps. It verifies or rewrites the baseline SPS to use zero reorder frames and a decoded picture buffer sized to the reference count. The video-only fMP4 stream has zero movie and fragment durations. Chromium 87 treats that combination as a live stream and uses a one-frame renderer preroll when low-delay live rendering is enabled. [Chromium 87 MP4 parser](https://chromium.googlesource.com/chromium/src/+/refs/tags/87.0.4280.144/media/formats/mp4/mp4_stream_parser.cc#594), [Chromium 87 video renderer](https://chromium.googlesource.com/chromium/src/+/refs/tags/87.0.4280.144/media/renderers/video_renderer_impl.cc#186)

The sender breaks each fragment into bounded data-channel messages. The TV assembles each picture, then appends it once. After a missing picture, the TV skips dependent pictures and requests a fresh key picture. The player makes small playback-rate corrections and seeks when it falls about 80 ms behind the buffered edge or the new picture starts a different buffered range. It discards old video at intervals. Sound stays separate. The first phase with enough pictures to measure sends 20 small flashes, 400 ms apart, with simultaneous clicks at the source for a high-speed recording.

Stage Chrome launches muted by default. Set `HAFA_SOUND=on` in the Games service environment for an audible optical recording. The local regression stays muted and verifies that all 20 reference clicks are scheduled.

## Reading the results

- `startup` is the interval from the phase’s data channels opening to the first picture report. The first encoder can take several seconds to start. A successful phase measures the next 3.3 seconds, with its first 400 ms excluded from the rate and latency samples. `steady` is the time from connection to the end of the first second at 58 fps or more without a gap over 100 ms. A phase with no picture logs the full attempted draw span.
- `presentedFps10` uses the browser’s presented-frame counter. `fps10` counts reports that reached the stage. `dropped` uses the TV’s playback-quality counter. The MSE path matches frame timestamps to source draws with zero canvas reads. The WebRTC path reads a one-pixel-high strip every fourth callback, or every eighth after a read takes more than 5 ms.
- `appendFrames10` is median, p95 and maximum from the start of append to browser presentation, in tenths of a 60 Hz frame. `head` is the playhead lag behind the newest assembled picture in milliseconds. `jumps` counts seeks. `jumpGap` records the time from the last presentation to the first after a seek. `e2e` estimates source draw to browser presentation from the fastest observed data-channel clock exchange. The 20 flashes and clicks measure the physical panel separately.
- `reorder`, `dpb` and `spsRewritten` describe the SPS sent in the MSE init fragment. `encode` measures WebCodecs submission to output for MSE, and the existing encoder stats for WebRTC. `kbps` measures encoded AVC payload for MSE and RTP video payload for WebRTC. The target rate is a cap or encoder target depending on the path.
- The MSE receiver reports decoder implementation as `unknown`. Compare the 720p and 1080p append-to-presentation delay and browser rate, then use the optical check to measure panel delay. Smooth playback and short delay show whether the path is usable. They cannot on their own identify the decoder implementation.

## Process priority on the mini

The Stage inherits the Games service’s Interactive launchd class. Its Chrome process disables background timer throttling and renderer backgrounding. Realtime encoding and bounded buffers keep the Stage from spending CPU on queued pictures it can no longer show in time. The phase log separates draw rate, encoder delay, line delay and playback delay so an overloaded run can be compared with a quieter one. Interactive scheduling gives the Stage no reserved cores. Run the check when competing work allows it, and keep the measurements from a loaded run so the difference is visible.

## Local measurements

This muted signed run used two Chrome 159.0.8154.113 processes on the same Mac and the Lantern Run fixture from commit `05e25afde1dba6bc8c15ebf10b39355f106550d8`. The three MSE phases had append-to-presentation p95 between 0.9 and 1.5 frames, with zero measured freezes over 100 ms. The cold first phase took 3.94 seconds to its first acknowledged picture. The run drew 20 flashes and scheduled 20 clicks. [Measurements](measurements.txt), [TV test picture](tv.png).

| Phase | Presented fps | Draw to presentation p95 | Playback drops |
| --- | ---: | ---: | ---: |
| MSE 720p at 6 Mbit/s | 60.0 | 29 ms | 6 |
| MSE 1080p at 8 Mbit/s | 60.0 | 29 ms | 5 |
| MSE 1080p at 12 Mbit/s | 59.3 | 45 ms | 7 |
| WebRTC 540p at 4 Mbit/s | 57.9 | 29 ms | 6 |
| WebRTC 480p at 3 Mbit/s | 58.3 | 29 ms | 5 |

A separate test denied the first MediaSource, received the next phase over a fresh connection, and used Back to return to photos. The isolated Chromium 87.0.4280.0 snapshot loaded the receiver scripts and exposed the video frame callback. It lacked H.264 support through both MSE and WebRTC. Playback compatibility, decoder implementation and panel delay remain open on the physical TV.
