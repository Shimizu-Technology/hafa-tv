# The camera page

The page of the phone or iPad under the TV: the house's camera (below), or a player's phone for one game. The page shows the picture while it gets ready. Choose Front, Back, or Wide when the phone exposes an ultrawide camera, then lay the device on its side under the TV and step back. Upright works too. If the phone keeps the picture sideways, the model tries quarter turns until it sees an upright player. Once confirmed, the angle stays put through brief gaps and leans. After three seconds without an upright body, or a second of clearly sideways or upside-down bodies, the model checks the other angles and still gives most looks to the confirmed one. At the browser’s angle, an upright player at least three quarters the largest body’s size can hold the angle. At a turned angle, a clearly sideways player that size can reopen the search. The game keeps the same camera seat when you change lenses. The phone remembers the lens and each lens’s last upright picture direction. Open `/camera` without `#now` to wait for a tap.

`/camera` needs `HAFA_GAMES_CAMERA`, the folder with the body model. If the folder is unset or a file is wrong, the camera routes return 404 and Pier Run offers thumb play. "The camera page" in `games/deploy/README.md` has the install steps. The original jumping trial is at `/camera/test`, including its Reef Run and counting tests.

## On your own computer

```sh
node games/camera/fetch-model.mjs                     # once: 17 MB into games/camera/files, which Git ignores
node games/camera/measure.mjs video.mjpeg             # see "Measuring"
```

The library is MediaPipe Tasks Vision, exactly 0.10.35, with the model Pose Landmarker lite, both Apache-2.0. `model.sha256` has the checksum and size of the four files. The folder may hold nothing else, and no links. Don't update the library without reading what the new one sends: later versions report how they're used to their maker.

## What happens to the pictures

- The video element shows the picture on the phone. The worker reads and closes each picture, and `moves.mjs` turns the joints into moves and a small outline. Both cameras show a mirror image. The outline, width, preview and TV picture use the same quarter turn. There is no recording or microphone.
- `picture.mjs` and `picture-worker.js` make a small JPEG of the camera's picture for the TV at home, so whoever plays sees themselves there: one at a time, up to ten a second, about six a second in a run, and none while the line takes over 150 ms. The server keeps only the newest one, in memory ("The camera's picture on the TV" in `games/README.md`). "Outline only" on the page takes it away at once and is remembered on the device. When the server answers `home-only`, the page explains how to get the picture onto the TV at home. The outline keeps going.
- `live-picture.mjs` and `live-picture-worker.js` send the large, moving picture for a game with `"mirror": "live"`: 960 lines, up to 30 a second, made by the device's own encoder and sent straight to the page on the Mac that draws the game. It never waits for the body model, nor the model for it. Where the Wi-Fi has less room it gets coarser, then fewer. If the encoder holds on to the camera's pictures and none comes any more, the page notices after about 1.7 s, opens the camera again by itself and as it was, and the next line uses the other kind of encoder, on the processor. If that one does it too, the line stays off while the page is open, and the game goes on without the picture. After each round the page sends the Mac whole numbers about the line, the camera and the body model for its log (`ROUND_NUMBERS` in `games/camera-line.mjs`). While there's a line no small pictures go out. "Outline only" ends it.
- Only the camera seat sends body input. In Pier Run's practice, run and rest, `/api/input` carries the jump press, the sign, side, crouch, lean, both arm heights, picture age and picture width as a percent of height. When it sees a player it adds 13 pairs of whole percentages for the TV outline. Standing side movement is measured from the picture center. In Pier Run, seated play finds the player’s settled spot during the hello. Moving the seat during the hello takes 1.5 seconds of upright sitting at the new spot. The seated middle stays fixed through play and rest. Raising both arms for half a second while sitting upright sets a new seated middle during a rest. The model's full joints stay on the phone. Three poses can be on the way while a fourth place is kept for a jump. Each request is given up after 900 ms. The next pose uses the newest look, and the server ignores a packet that arrives behind a newer one. An `old-round` reply pauses pose sends until the room sends the next view. Body games with the shared camera panel send a 69-number pose instead. It includes each player’s jumps and outline, and sends a zero for the button. In games with `sit: true`, the jump count records raising both arms instead of jumping. Side is always relative to the picture center or a player’s half. The game handles the seated offset. With two players, each keeps their TV place through a crossing or a tracking gap shorter than 1.2 s. During the hello, players who stand apart in each other’s halves for 0.7 seconds swap places. The model tries up to three detections in this mode so it can keep both players when an extra body appears. After a median look over 45 ms it uses two detections. The trial sends just the Reef Run jump press.
- The page's own rule (`CAMERA_HEADERS` in `assets.mjs`) lets it and its worker talk to this server only. WebAssembly is allowed on these files and on no other page.
- The body model is 17 MB, or about 8 MB packed. The page starts getting it while somebody reads and opens the video as soon as they turn the camera on. It asks for 60 pictures a second to help with blur. The game looks at most about 30 times a second, even with a faster camera. It gives up on the model download when nothing comes for 20 s.
- The camera stops when the page is hidden, when somebody presses Stop, when the game or the room is over, when the seat is lost, and when the TV couldn't be reached for 10 s. It also stops when the body model or the camera gives nothing for 5 s, or doesn't start within 30 s. After those the page has a big button to start again. "Camera on" is at the top the whole time.
- The model is tried on the processor and on the graphics chip for about 3 s each, and the faster one is used. One that isn't done with that after 15 s is given up. Pier Run keeps only the chosen chip's name in this tab for the visit. There the phone stands under the TV with nobody near it, so it doesn't try the graphics chip when the processor needs 30 ms or less, and it starts once more by itself when the chosen one doesn't start within 30 s.
- When round trips stay over 180 ms for 3 s or two requests go unanswered, the phone asks for home Wi-Fi. It measures the line even before the camera is on. A lone player who turns away hears to face the phone and cannot steer until the camera sees them facing it. After three seconds of fresh looks with nobody found, the phone suggests more light in front of the player.
- "Copy what the camera saw" is available after Stop and under the info button during play. It reports the capture rate the page asked for and got, gaps between looks, the longest stretch of fresh looks with no body, rejected bodies, light and connection. Pose and heartbeat refusals have separate counts by server reason or HTTP status. The page keeps the report in memory and copies it only when asked. It has no image, joints, address or personal name. The lens, picture direction and "Outline only" are the settings kept between visits.

## The house camera

One phone or iPad that stands under the TV. It's added once and stays the camera through games, rooms, evenings, a restart and an install, until somebody changes or removes it. `games/house-camera.mjs` is the only owner of its state. Everything else asks there.

**What's kept.** A random key in a cookie only that device has (`__Host-hafacamera`). The server keeps the key's digest and a plain name, "iPad", "iPhone", "tablet" or "phone", in one file in `HAFA_GAMES_STATE` (mode 600). Without that folder it's remembered until the server stops, and its page says so. Adding, changing and removing count once the file says so. If the old file can't be replaced or taken away, nothing changes and whoever asked hears it. The lens, its direction and "Outline only" stay on the device. No picture, address or time is kept.

**Which one.** `rev`, eight letters made from the digest, says which camera is meant, the same after a restart. It's no secret and opens nothing. A request to change or remove the camera names the one its page shows, and if it's another one by now the answer is 409 `changed`. What a device remembers about itself ("this phone is the camera") only counts while the server names the same `rev`.

**It isn't a player.** It has no seat, animal or place, and can't choose or press anything: it turns itself on and off, and both arms up in front of it go on after a rest. Whoever stands in front of it counts as one for what can be played, also without any phone. Outside a game it never turns on by itself. A phone may be both: its seat and its camera know nothing of each other on the server. The page keeps such a phone's own seat connected while it's the camera. "Pick a game" leads to the games, and from there the phone goes back to being the camera by itself when a camera game waits, on the play page and on the family page.

| State | How it gets there | The TV, in a camera game | Its own page | The lists |
|---|---|---|---|---|
| none | never added, or removed | the pictures for setting up, and a code to scan | | Add a camera |
| asleep | its page is closed, hidden or silent for 6 s, or its line was gone for 4 s | "Open Hafa TV on the iPad" | | Asleep. Open Hafa TV on it |
| tap | its page is open, but the browser would ask first | "Tap the iPad" | "Tap once" and a button. The first time, how to stand it, and "Allow the camera" | Tap it once |
| stuck | the browser said no, or another app has the camera | "Look at the iPad" | what to do, and "Try again" | Can't turn on. Look at it |
| ready | its page is open and may use the camera | "The iPad is turning on", for a moment. The first time, the pictures for setting up | "I'm the camera. Leave me under the TV", dark and awake. Allowed from the start, it shows how to stand it once, in its first camera game: for 10 s, or until "I'm in my place" | Ready under the TV |
| on | a camera game is on | "I see you!" and the game | the picture | On now |

**Who may do what**

| | See it | Add | Change, remove | Be it |
|---|---|---|---|---|
| Family page, with the right to start games | yes | yes | yes | with a code |
| The phone that chooses the games | yes | yes | yes | with a code |
| Another player at home | in a camera game | while a camera game waits and there's none | no | with a code |
| The camera itself | yes | | only stop being it | yes |
| Somebody far away, or over Tailscale | no | no | no | never |

- **A code** is 72 random bits, for one device, for five minutes, only in memory. The newest one is on the screens, and one from just before stays good for as long as its page was told. It exists because somebody from the table asked for it, or while a camera game waits and there's no camera. While there is one, only Change makes a code, and the old camera stays until the new one is in. Used, changed, removed or too old, it's worth nothing.
- **Every request of the camera** is held against the digest as it is now. A removed device can send nothing from that moment on: its line is closed, its picture leaves memory and the round it was in ends with what they have.
- **A thumb always may.** Whoever wants to play with a thumb takes the game from the waiting camera, which goes back to waiting.

**What happens on a loss**

| Lost | What happens |
|---|---|
| The page, in a round | after 4 s, so that it can load again, the round ends with what they have, in Pier Run too, and the TV says "Open Hafa TV on the iPad". Open again, it turns on by itself |
| The Wi-Fi for a moment | under 4 s nobody sees anything |
| The page, in a rest | the TV says "The camera is away", and the phones offer "My turn!" and "Choose the camera again" |
| The server restarts | the page keeps trying, and is the camera again |
| The server goes back a version | the page loads itself again, and that version's own page has the way through a player's seat |
| A page from before this one | the way through a player's seat, as long as there's no house camera |
| The device | Change, or Remove, on the family page or the phone that chooses |
| The file | the server starts without a camera and says so in its log |
| A folder nobody can write to | the server says so in its log as it starts, and whoever adds a camera reads that it has to be added again after a restart |
| A player's phone was the camera first | it stays for this game, also when the house gets one meanwhile. When it turns off, the house's takes over |

**The browser's question.** Safari forgets that it may use the camera one minute after the last picture on an iPhone, ten on a Mac or an iPad that acts like one (`UserMediaPermissionRequestManagerProxy` in WebKit), and with the page. So after a game the page keeps the camera's track open for up to 30 minutes, switched off: nothing reads it, the page says so, and the device's own camera sign may stay on. After that the state is "tap". With Website Settings, Camera, Allow, Safari never asks, and the track closes with the game. Chrome remembers by itself.

## What counts as a jump

`RULES` in `jump.mjs`, all measured in the person's own torso length, so a child and an adult go by the same numbers: hips and shoulders go up fast together, both feet leave the ground, and the hips are further from the ground than with straight legs. The page first needs about half a second of somebody standing. After that, a jump is over when they're down again.

It misses very small, quick hops without a rest between them, for example jumping jacks that barely leave the ground.

## Measuring

`measure.mjs` runs the trial through the real server, a signed TV page and Reef Run. The Pier Run camera test uses the real camera page and HTTP routes with a stand-in for Pier Run's phone view and taps. Chrome plays the video over and over, so it should start and end with somebody standing. An upright video, 30 pictures a second:

```sh
ffmpeg -i source.webm -vf "crop=1080:1440:0:300,scale=480:640,fps=30" -an -q:v 4 video.mjpeg
```

Use the real model files from above to test the Pier Run page with that video. The test saves layout pictures and a summary of the browser's network log. Keep the video and model files outside Git.

```sh
HAFA_CAMERA_TEST_VIDEO="$PWD/video.mjpeg" HAFA_CAMERA_TEST_EVIDENCE=/tmp/pier-camera-evidence \
  node --test games/camera/pier.test.mjs
```

The clock starts when Chrome says the picture was taken and stops when the TV page has drawn the runner off the ground. **Not in it:** a real camera's own delay, a phone's speed, Wi-Fi, and the TV's browser and panel. Only a slow-motion film of the real thing has all of that. A jump while the runner is out of the run and rides the turtle has no such drawing, so it isn't timed.

The videos used, all of adults, from Wikimedia Commons. None is in Git, and family photos or videos are never used for this:

- "Performing jumping jacks near the ocean", THE BODY GUIDE, CC BY 3.0: <https://commons.wikimedia.org/wiki/File:Performing_jumping_jacks_near_the_ocean-2yKNwBzs3eU.webm>. Two hops were cut out of it, with a pause added after each
- "Overhead Lunge and Twist", CC BY-SA 4.0, and "Strength Training Circuit- Forward Lunge", public domain: nobody jumps in them

`recorded.json` has joints that the model saw in the first two, for the tests: numbers only, no picture.
