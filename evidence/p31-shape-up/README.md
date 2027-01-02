# Shape Up: see yourself through the hole

Part 1 was the camera's large picture on the TV, with numbers. Part 2a makes it a whole game that is never worse than the one before, so it can be tried with a real iPhone. The people in all of it are made figures in a made room.

![One person, then two](shape-up.jpg)

## The way that was chosen

The camera phone makes H.264 of its picture with its own encoder (WebCodecs, in a worker) and sends it over a WebRTC data channel, straight to the page on the Mac that draws the game. Each picture carries the moment at which the camera took it. The joints that the body model finds in a picture go over a second channel with the same moment. The page on the Mac pairs the two, so the hole and the stars sit on the person in that very picture, not on one from a little earlier.

    phone: camera 1280 x 960 ─┬─ encoder ── pictures + moment ─┐
                              └─ body model ─ joints + moment ─┤ straight, home Wi-Fi only
                                                               └─ Mac: decode, pair, draw ── the game's video ── TV

The server only passes on the two descriptions by which phone and Mac find each other. It never gets a picture of this line.

## Three ways in numbers

`ways.mjs`, with the real camera page and the real body model, 1280 x 960 at 30 a second, on an M1 Max that was very busy with other work (load 165 to 324). The made-up Wi-Fi is `games/test-line.mjs`. Three numbers are middle / 95 % / worst.

| Way | Wi-Fi | Lines | Pictures a second | Camera to drawn, ms | Between two pictures, ms | Mbit/s | Joints and picture apart, ms |
|---|---|---:|---:|---:|---:|---:|---:|
| **H.264 with its moment (chosen)** | clean | 960 | 29.9 | 48 / 77 / 95 | 33 / 50 / 67 | 4.3 | 0 |
| | hops | 960 | 28.4 | 64 / 79 / 133 | 33 / 50 / 101 | 4.2 | 0 |
| | holes | 960 | 24.4 | 63 / 128 / 244 | 33 / 100 / 216 | 2.6 | 0 |
| | worse | 960 | 24.2 | 67 / 150 / 235 | 33 / 117 / 233 | 2.6 | 0 |
| More and larger JPEGs | clean | 960 | 29.8 | 28 / 46 / 62 | 33 / 50 / 67 | 28.0 | 0 |
| | hops | 960 | 26.8 | 55 / 87 / 152 | 33 / 67 / 117 | 25.3 | 0 |
| | holes | 960 | 11.5 | 152 / 182 / 198 | 83 / 117 / 234 | 10.8 | 0 |
| | worse | 960 | 8.1 | 238 / 271 / 304 | 117 / 150 / 200 | 7.6 | 0 |
| The browser's own video (WebRTC) | clean, first seconds | 480, later 720 | 26.8 | 52 / 257 / 258 | 33 / 50 / 83 | 1.0 | 0.8 / 2 / 2.2 |
| | clean, after 12 s | 960 | 29.6 | 65 / 70 / 99 | 33 / 34 / 67 | 4.4 | 1.5 / 4 / 5 |
| | hops, after 12 s | 960 | 28.6 | 75 / 78 / 131 | 33 / 34 / 133 | 4.4 | 0.6 / 1.1 / 2 |
| | holes, after 12 s | 960 | 17.6 | 172 / 177 / 206 | 33 / 67 / 3,234 | 3.5 | 0.8 / 31 / 32 |

- **JPEGs** are quickest on a perfect line. They need six times the room, and where the Wi-Fi has gaps they drop to 8 to 12 a second. Their test was kinder than real life: the made-up line only slowed them and lost nothing.
- **The browser's own video** starts small, needs about 12 s to get sharp, and stood still for over 3 s on the line with holes. Pairing it with the joints needs `captureTime`, which was there in Chrome. Nobody has tried it in Safari here.
- **The chosen way** is large from its first picture, keeps 24 a second on the worst line, and the pairing is exact.

**The body model keeps its looks.** Without any picture going out it had 30 a second, 28 ms each (95 %: 32 ms). With the chosen way it had 29.8 to 30 a second, 29 ms each (95 %: 33 ms). This is the Mac's processor. A phone has to show the same: see below.

## The whole way, from the camera to the TV's page

`evening.mjs` plays a round with everything real but the people, the phone, the Wi-Fi and the TV: the server, the signed TV page, the phone's page, the model, the line, the rules, the painter and the video. These are the two runs in the film.

| | One person | Two people | Goal |
|---|---:|---:|---:|
| Camera's pictures on the stage, a second | 29.8 | 26.2 | 24 to 30 |
| Lines | 960 | 960 | about 720 |
| Camera to the stage's first picture with it, ms (middle / 95 % / worst) | 47 / 63 / 113 | 55 / 71 / 121 | |
| **Camera to the TV's page, ms (middle / 95 %)** | **250 / 299** | **283 / 349** | 350 |
| The stage's own pictures a second | 60 | 60 | 60 |
| Pictures with the joints of exactly their moment | 1,365 of 1,366 | 1,490 of 1,517 | |
| Pictures lost | 0 | 0 | |

- The last step, the TV's own screen, isn't in it. Two people on a very busy Mac are just inside the goal, so the real TV can go past it. Runs while the Mac was busier (load 200 to 760) took 270 to 335 ms in the middle and 337 to 520 ms at 95 %.
- With two people the model needs longer. 20 pictures had their joints from the looks before and after, and 7 had only the last ones.

## Privacy

- Home Wi-Fi only. The server answers a phone from elsewhere with `home-only`, and the description it passes on leads to the address of the device that asked, and to no other. No server of anybody else is used to find the way.
- Only the newest pictures are kept, in the memory of the page that draws: the one on the screen and at most four on their way. Nothing goes to a file, a log, a report, the room's state or a view.
- Better than before: the large picture doesn't pass the server at all.
- "Outline only" ends the line and the page forgets the picture at once. The camera's own choice stays remembered on the device, as it was.
- Only the device that is this game's camera gets a line, only in a game with `"mirror": "live"`, and the line ends with its seat, its connection or the game.

## The film

About 30 s, 1920 x 1080 at 60. It isn't in Git because of its size. It is cut from two takes without changing a picture: one person at walls 1 and 4, then two people at walls 4 and 5. The stars, scores and misses are what the rules said about those people.

What changed between the rounds of looking:

1. **Stills in the studio, four passes.** Less glare on the wall, the shape as in a mirror, the wall turns from one shape to the next without crossing itself, stars that stay on the hand when it reaches too far.
2. **First film.** The stars didn't light (the joints weren't mirrored), and the feet were cut off. Both put right.
3. **Second film.** The light of the rope washed out the person. Less glow, fewer sparkles, and the person larger.
4. **Third film, with two.** The two people were on each other's side. Three stars were lit and then it was a bonk, because the picture and the rules each judged for themselves: now only the rules light a star. The word went lower, off the face.
5. **Fourth film.** The flash of a bonk was too bright, a star left the picture as the wall came close, and the made people leaned too little. The film shown is the one after this.

Next to Lantern Run's films: the same water, wood, sky, lights and writing, from the same files. The people are photographed and the world is painted. A light edge, the evening's colour and a shadow on the planks bring them together.

## Part 2a

![Two people, then one](part-2a.jpg)

| What | How it is now |
|---|---|
| One set of shapes | `look/shapes.js` has the shapes, what counts in each, and where its stars hang. The rules measure them and the painter cuts them. A star lights only when the rules say so. |
| The same for both | Both have the same shape at the same moment on all ten walls, also when the eighth one changes. A star only comes when everybody there stands. |
| Never an empty hole | Pip is in the hole with "Outline only", without a line, and when the line is lost: in the very next picture. The hole is cut for Pip then, and the shape's name is under it. The person comes back between two walls, never in the middle of one. |
| The whole screen | Title, hello, round and end are the painter's. Two people get a big score each, a winner, and a kind word with a number. One person gets their own best of the evening. |
| The video's delay | The rules judge by what was on the glass (`late`). Made people got the same verdicts on 240 walls at 0, 150 and 300 ms. Without it 33 of them changed. |
| A miss can be understood | The star that was missing stays in red where the hand should have been, and its name is there: "Right arm". |
| A TV without the stage | Plays as it did: its own drawing, in its own frame. |
| The camera comes back | See below. |
| The walls | Invented fairground paint: rays, water, bubbles, stripes, confetti. Nothing in it is taken from a weaving or a tapa. |

Lantern Run's pictures are the same as before the shared files moved to `games/painting/`: ten stills, nine of them to the byte. The tenth differs by 1 of 255 in a handful of pixels, and comes out to the byte in another run.

### When the phone's encoder keeps the camera's pictures

The page notices after about 1.7 s. It ends the line, opens the camera again with the same lens and size, and the next line uses the other kind of encoder, on the processor. Nobody has to tap. Stopped on purpose in the middle of a round, the person was back on the stage after 3.0 s, and Pip played on in between. If the second encoder does it too, the line stays off for as long as the page is open and the game goes on with Pip. Only when the browser refuses to open the camera does the page ask for a tap.

The Mac's own encoder (`evening.mjs --hardware`) does this by itself, so it has also been seen for real: the camera stood still once, was opened again, and the second encoder carried the rest of the round (0.6 Mbit/s, 15 ms a picture). About 4 seconds had no picture of the person, with Pip in their place, and nothing went wrong on any of the three pages.

### What changed in the rules, and why

- Both lanes have one shape. Two different ones side by side can't be compared, and nobody can look at the other.
- Everything is judged in the time of the picture on the TV (`late`). The wall itself never waits.
- A wall that stood still on the TV can't be a miss.
- The mask stays at the best of what somebody did, so the missing star is the true one.
- **A lean that is held stays a lean.** The rules take out the tilt of a phone that isn't level, and they learn it from the hips. But whoever leans tilts the hips too, so after a second of holding it half the lean was gone, and somebody who was there early missed. Now the phone's tilt isn't learned while the wall asks for a lean. The film's people showed it: three of five leans were missed or only just through, and now all are through.
- All numbers that say how hard it is are in `games/modules/shapes/tuning.mjs`.

### The film

148 s: a whole round with two, then a whole round with one, as they were played and with nothing cut out. 30 pictures a second from the camera and 250 to 300 looks in ten seconds, on a busy Mac. Camera to the TV's page: 277 / 376 ms with one, 300 / 416 ms with two (middle / 95 %), with a load of 25 to 60.

### What isn't right yet

- The cut-out is made from the joints, so a little of the room shows beside an arm or the neck. A true outline comes later.
- The camera's picture has only been tried with made people and the Mac's Chrome. Whether Safari's processor encoder exists and is quick enough, only the iPhone can say. The log has it.
- No sounds of its own yet. It has the ones the game had.

## What only the real devices can show

On the mini with this branch, `HAFA_GAMES_STAGE=1080` and the camera's model. Just play. Steps 1, 2 and most of 3 can then be read in the service's log. It has whole numbers only and nothing about anybody. In it "10" means ten times as many as in a second, and "End" is the last ten seconds of the round.

After every round there are four lines:

| Line | What to look at |
|---|---|
| `gamesCamera:shapes:round` (from the phone) | `line=open`, or why not: `refused` (the Mac has no stage), `no-way` (the two can't find each other), `ended`, `encoder-failed`, `camera-stood-still`, `outline-only`, `not-at-home`. `openShare` is how much of the round it was open, in %. `looks10` and `looks10End`: 240 or more. `model` and `modelEnd` in ms: the same at the end as at the start, or the phone gets warm. `pictures10End`: 240 or more. `high`: 960, at least 720. `stoodStill`: 0. `encoder`: 1, or 2 after a freeze. |
| `gamesShow:shapes:camera` (from the stage) | `age`: ms from the camera to the drawing, half of them (`ageStart`, `ageEnd` too). `without`: pictures of the game without one of the camera. `lost`: 0. |
| `gamesShow:shapes:tv:run` (from the TV) | `delay`: ms from the stage to the TV's page. `age` + `delay` is how late somebody sees themselves: 350 or less. |
| `gamesShapesRound` | How late the video was, then for each player every wall: shape, outcome (1 nobody seen, 2 bonk, 3 through, 4 Perfect), what was missing (1 left arm, 2 right arm, 4 lean or legs), and when they had it, in ms before (-) or after the wall was there. |

1. **The line opens.** On the iPhone: join at home, open Shape Up, be the camera, start. You should be in the hole within 3 s of the first wall. If Pip is there instead, `line=` says why.
2. **Evenness and a warm phone.** Play for ten minutes, and compare the first round's numbers with the last one's.
3. **How late the TV is.** The log has all but the last step, the screen itself. For that, film the TV and a person in one shot with a second phone at 240 a second. Clap ten times. Count the pictures between the real hands meeting and the hands on the TV, times 4.2 ms. Good: 350 ms or less in the middle of the ten. From 350 to 450 the rules make up for it (`late`, up to 500 ms), but it feels slow. Above that, tell the builder.
4. **The hole is on the person.** Raise both arms fast and stop. The stars have to be on the hands while they move, not only when they stop.
5. **Two people**, side by side, one round. The left one on the sofa side is on the left of the TV.
6. **"Outline only"** in the middle of a wall: the person is gone from the TV at once, Pip is there, and the wall goes on. Turn it off again: they're back for the next wall.
7. **Somebody far away** plays from outside the home Wi-Fi: they never get a picture, and the camera phone taken off the Wi-Fi says that only home phones show one.
8. **The house's camera** (the iPad under the TV): steps 1, 2 and 6 again. It uses its own address (`/api/camera/live`).
9. **The mini itself**: half an hour of play with two people. The picture must move as evenly at the end as at the start, and the Mac's other work (films, music) must not stutter. After each round the server's log has `gamesShow:shapes:run`, where `fps10` should be near 600 (60 a second), and `gamesShow:shapes:tv:run`, where `delay` is the way from the stage to the TV's page in ms.

### A demo without anybody

The stage's marker takes `[{"show":"shapes","people":2}]`, as for Lantern Run: the next time the TV opens, two made people play a whole round on it, and the photos come back. **It shows Pip and not a person.** A made person's picture would mean putting the figures (80 MB, and a 3D program) on the family's Mac, so that isn't shipped. So the demo shows how the game looks, runs and sounds on the real TV, and how late the video is. The camera's picture needs somebody in front of a phone.

## How to run it

    node games/camera/fetch-model.mjs                       # the body model, once
    export P31_ASSETS=/somewhere                            # figures/, hdri/ and npm/three/, see below
    node evidence/p31-shape-up/ways.mjs clip.mjpeg --way live --line holes
    node evidence/p31-shape-up/evening.mjs --out one --film --seed 5 --miss 4
    node evidence/p31-shape-up/evening.mjs --out two --film --two --seed 11 --miss 3,7
    node evidence/p31-shape-up/evening.mjs --out still --for 22 --shots --still 9    # the camera stops. Also --outline 9, --gone 9 and --no-stage
    node evidence/p31-shape-up/cut.mjs film.mp4 two:0:74 one:0:74
    node evidence/p31-shape-up/look.mjs                     # single stills, see its first lines

All of it is silent, hidden and stays on the computer. The phone's page uses the browser's own encoder in `evening.mjs`; `--hardware` takes the Mac's.

`clip.mjpeg` is 300 pictures at 1280 x 960 with each one's number in 18 black and white cells of 32 pixels along the top. The first cell is black and the second white. The other 16 are the number, highest first:

    BAND="nullsrc=s=576x32:r=30,format=gray,geq=lum='if(eq(floor(X/32),0),0,if(eq(floor(X/32),1),255,255*mod(floor(N/pow(2,17-floor(X/32))),2)))'"
    ffmpeg -ss 12.5 -t 10 -i jump.webm -loop 1 -i room.png -f lavfi -t 10 -i "$BAND" -filter_complex \
      "[0]fps=30,crop=1440:1080:240:0,scale=1280:960,format=gbrp[p];[1]format=gbrp[r];[p][r]blend=all_mode=multiply:shortest=1,noise=alls=7:allf=t,format=yuvj420p[m];[m][2]overlay=0:0:shortest=1" \
      -frames:v 300 -q:v 3 clip.mjpeg

None of these are in Git:

| What | From | Licence |
|---|---|---|
| The made people: Female_Adult_01, Male_Adult_01, Male_Child_01, Female_Child_01 | github.com/microsoft/Microsoft-Rocketbox | MIT, © 2020 Microsoft |
| Their room: Lythwood Lounge | polyhaven.com/a/lythwood_lounge | CC0 |
| three.js 0.188 | npm | MIT |
| The clip for `ways.mjs` only, never shown: "Conditioning Drill 1- Power Jump", US Army | commons.wikimedia.org | public domain |
| The room behind that clip: Lythwood Room | polyhaven.com/a/lythwood_room | CC0 |

## What comes next

1. **Harder walls, and a game that follows the player** (2b): the shape comes later, turns to its mirror image, changes, one spot moves, one new thing at a time and always shown once before it counts. Three paces as in Lantern Run. After two misses in a row that player gets more time, after three Perfects less. To be measured with made people from a small child to somebody seated, with human mistakes and the video's delay in.
2. **A true cut-out.** The body model can give a mask of the person besides the joints. Measure first what it costs the looks: under 24 a second it isn't worth it.
3. **Sounds of its own.**
4. **Real devices.** The steps above, then a round each with a child, somebody seated, and two people.

With two people a wall that only one gets through goes on for both, so a child isn't out after one wall.
