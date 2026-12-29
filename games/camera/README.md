# The camera page

A test, to find out whether playing with your body feels real. A phone stands in front of the TV, its camera sees somebody jump, and that is a press in Reef Run. Jump only, one person, no menu leads here.

`/camera` is off unless the server has `HAFA_GAMES_CAMERA`, the folder with the body model. Off, or with a wrong file in that folder, every address of it answers like any unknown one and the games go on. `games/deploy/README.md`, "The camera page", has the steps for the real server.

## On your own computer

```sh
node games/camera/fetch-model.mjs                     # once: 17 MB into games/camera/files, which Git ignores
node games/camera/measure.mjs video.mjpeg             # see "Measuring"
```

The library is MediaPipe Tasks Vision, exactly 0.10.35, with the model Pose Landmarker lite, both Apache-2.0. `model.sha256` has the checksum and size of the four files. The folder may hold nothing else, and no links. Don't update the library without reading what the new one sends: later versions report how they're used to their maker.

## What happens to the pictures

- `worker.js` gets a picture, runs the model on it on this device and closes it. Joints go back to the page, and `jump.mjs` turns them into "now they took off".
- A jump is one press through the ordinary thumb line (`/api/input`), the same as a tap. No picture, joint or number is sent. Nothing is recorded or stored, and there's no microphone.
- The page's own rule (`CAMERA_HEADERS` in `assets.mjs`) lets it and its worker talk to this server only. WebAssembly is allowed on these files and on no other page.
- The body model comes first, 17 MB that go packed as about 8, while somebody reads the page. The page says how far it is, and the camera opens after that. However slow the line is, it may take its time. It's given up when nothing comes for 20 s.
- The camera stops when the page is hidden, when somebody presses Stop, when the game or the room is over, when the seat is lost, and when the TV couldn't be reached for 10 s. It also stops when the body model or the camera gives nothing for 5 s, or doesn't start within 30 s. After those the page has a big button to start again. "Camera on" is at the top the whole time.
- The model is tried on the processor and on the graphics chip for about 3 s each, and the faster one is used. One that isn't done with that after 15 s is given up.
- The numbers and the browser's time marks are gone when the page that shows them is left. "Copy as text" copies those numbers and nothing else, and only when somebody presses it.

## What counts as a jump

`RULES` in `jump.mjs`, all measured in the person's own torso length, so a child and an adult go by the same numbers: hips and shoulders go up fast together, both feet leave the ground, and the hips are further from the ground than with straight legs. The page first needs about half a second of somebody standing. After that, a jump is over when they're down again.

It misses very small, quick hops without a rest between them, for example jumping jacks that barely leave the ground.

## Measuring

`measure.mjs` runs the whole way on one computer: the real server, a signed TV page, the real Reef Run and the camera page in a seat, with a video file as the camera. Chrome plays the file over and over, so it should start and end with somebody standing. An upright video, 30 pictures a second:

```sh
ffmpeg -i source.webm -vf "crop=1080:1440:0:300,scale=480:640,fps=30" -an -q:v 4 video.mjpeg
```

The clock starts when Chrome says the picture was taken and stops when the TV page has drawn the runner off the ground. **Not in it:** a real camera's own delay, a phone's speed, Wi-Fi, and the TV's browser and panel. Only a slow-motion film of the real thing has all of that. A jump while the runner is out of the run and rides the turtle has no such drawing, so it isn't timed.

The videos used, all of adults, from Wikimedia Commons. None is in Git, and family photos or videos are never used for this:

- "Performing jumping jacks near the ocean", THE BODY GUIDE, CC BY 3.0: <https://commons.wikimedia.org/wiki/File:Performing_jumping_jacks_near_the_ocean-2yKNwBzs3eU.webm>. Two hops were cut out of it, with a pause added after each
- "Overhead Lunge and Twist", CC BY-SA 4.0, and "Strength Training Circuit- Forward Lunge", public domain: nobody jumps in them

`recorded.json` has joints that the model saw in the first two, for the tests: numbers only, no picture.
