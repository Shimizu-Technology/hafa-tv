# TV picture check

[The check at 1280 × 720](tv-check.png) shows the synthetic scene during the WebGL 1 effects run. The browser test disabled WebGL 2 for this picture to verify the WebGL 1 fallback.

On a Mac with Chromium installed, run the signed-TV fixture with Metal and print the measurement lines.

```sh
HAFA_TV_CHECK_GL=metal HAFA_TV_CHECK_NUMBERS=1 nice -n 5 node --test games/tv-check.test.mjs
```

The six 3D runs record animation-frame gaps and synchronous draw times separately. Draw time includes a one-pixel GPU readback. The first three frames are excluded. A setup turn over 1.5 seconds or a synced frame over 400 ms ends that workload and skips the remaining 3D workloads. The browser, video and connection checks run first.

The H.264 source ships as a fragmented MP4 so the check can append it with Media Source Extensions. It has 90 frames at 1920 × 1080 and 60 fps. To regenerate it from the synthetic pattern:

```sh
ffmpeg -f lavfi -i 'testsrc2=size=1920x1080:rate=60:duration=1.5' -an \
  -c:v libx264 -threads 2 -profile:v baseline -level 4.2 -pix_fmt yuv420p \
  -b:v 2200k -maxrate 3000k -bufsize 3000k -g 30 \
  -movflags +empty_moov+default_base_moof+frag_keyframe \
  -y games/screen/check/pattern.mp4
```
