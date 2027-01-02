# Shape Up: see yourself through the hole

Part 1 was the camera's large picture on the TV, with numbers. Part 2a makes it a whole game that is never worse than the one before, so it can be tried with a real iPhone. Part 2b makes it hard enough to be fun. The people in all of it are made figures in a made room.

![One person, then two](shape-up.jpg)

## The way that was chosen

The camera phone makes H.264 of its picture with its own encoder (WebCodecs, in a worker) and sends it over a WebRTC data channel, straight to the page on the Mac that draws the game. Each picture carries the moment at which the camera took it. The joints that the body model finds in a picture go over a second channel with the same moment. The page on the Mac pairs the two, so the hole and the stars sit on the person in that very picture, not on one from a little earlier.

    phone: camera 1280 x 960 ─┬─ encoder ── pictures + moment ─┐
                              └─ body model ─ joints + moment ─┤ straight, home Wi-Fi only
                                                               └─ Mac: decode, pair, draw ── the game's video ── TV

The server only passes on the two descriptions by which phone and Mac find each other. It never gets a picture of this line.

## Three ways in numbers

`ways.mjs`, with the real camera page and the real body model, 1280 x 960 at 30 a second, on an M1 Max that was very busy with other work (load 165 to 324). The made-up Wi-Fi is `games/test-line.mjs`. Three numbers are middle / 95 % / worst. The last column is how far the moment that came with a picture was from the one at which the camera took it: with a moment that's right, the joints of that picture can be found.

| Way | Wi-Fi | Lines | Pictures a second | Camera to drawn, ms | Between two pictures, ms | Mbit/s | Its moment off by, ms |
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

An encoder can also give nothing back while the camera goes on. The page notices after about 2 s (6 s for an encoder's very first picture, which can take a phone long), leaves the camera as it is and takes the second encoder. Until pictures leave again, Pip stands in and the small picture may go to the TV. Tried on purpose in the middle of a round (`--mute 9`): 3.2 s without a picture, and all three walls of that round were Perfect.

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

## Part 2b: levels, and walls that make you think

![Level 4 begins, the round window, the shape in it, a flip, a miss with the star that was missing, and the end](part-2b.jpg)

A round is a level now: ten walls, always the same ones for that level, so that it can be learned. Get through 7 of them and the next level opens. Lose, and the same one is on again at once. There are twelve, and after them other walls every time, as hard as the twelfth.

What a wall can do on its way:

| | | New in level |
|---|---|---|
| Flip | the shape turns into its mirror image | 1 |
| Late | a round window in which you see yourself, and then the shape closes in from all around | 1 |
| One arm | one arm goes somewhere else | 3 |
| Switch | it's another shape | 5 |
| Golden | late, and then a switch | 7 |

How long before the wall that happens is what makes it hard, and nothing else: no pose got harder and the judge is the same. What's new in a level has half as much time again the first time. A word says what just happened ("Flip!"), the sparkles come from the rim and never cover a face, and a wall that has no shape yet tells nobody what it will be.

Two pairs of poses are new, **Slide** (both arms in one slanting line) and **Disco** (one up, one low), because a flip is most fun when left and right differ. Hands stay above the hips and both feet on the floor.

### It follows the player, quietly

- Two misses in a row, and the next shapes come half as much earlier for that player. Three Perfects in a row, and they come a quarter later. With two, every two shapes that somebody is behind also count as a step. Both have the same shape on the same wall. Nothing says it.
- With two, one step at most goes on into the next round of the evening. In a first try without that and the step before it, a child of 5 beside an adult lost 76 of 100 rounds. As it is now they win or draw 19 of 36 on level 3 (`rules.test.mjs` plays these).
- Alone it goes one step either way, because there the level is what makes it harder. After three losses in a row on a level there's a little more time, until it's done.
- With two, one hole may turn up to a second before the other. **That's the quiet help itself:** the shape, the wall's speed and the moment it arrives are the same for both, and only the time to get into the shape differs. So it stays. When both do equally well, both holes turn at once. Somebody who looks closely can see it.

### Who gets through how many

Made-up people (`games/test-shape-people.mjs`) who see the TV 300 ms late, need time to see what a shape wants and then to get there, take left for right, miss one altogether, are never exact, and put an arm right when its star stays dark. 100 rounds for each number: walls they get through, Perfect ones in brackets, and how often it's enough for the next level. Regular pace:

| Level | 1 | 2 | 4 | 6 | 8 | 10 | 12 |
|---|---|---|---|---|---|---|---|
| child of 5 | 7.1 (4.9), 74 % | 6.1 (3.9), 29 % | 5.8 (3.8), 29 % | 4.4 (3.0), 1 % | 3.4 (1.7), 0 % | 2.8 (1.3), 0 % | 1.9 (1.1), 0 % |
| child of 9 | 8.2 (5.7), 98 % | 7.8 (4.3), 94 % | 6.9 (4.2), 65 % | 6.1 (3.3), 36 % | 5.3 (2.1), 12 % | 4.4 (1.3), 4 % | 2.9 (1.2), 0 % |
| adult, first evening | 8.8 (6.5), 100 % | 8.5 (5.0), 100 % | 8.0 (4.4), 92 % | 7.0 (3.6), 68 % | 6.3 (2.5), 38 % | 5.5 (1.5), 21 % | 4.1 (1.3), 3 % |
| adult, good at it | 9.8 (8.6), 100 % | 9.8 (6.9), 100 % | 9.6 (5.9), 99 % | 8.7 (4.2), 99 % | 9.4 (3.1), 100 % | 8.2 (1.7), 96 % | 7.3 (1.5), 87 % |
| adult, seated | 8.8 (6.4), 99 % | 8.2 (5.1), 98 % | 7.7 (4.4), 87 % | 7.0 (3.7), 76 % | 6.2 (2.5), 32 % | 5.4 (1.8), 22 % | 3.8 (1.2), 1 % |
| grandparent of 75 | 7.5 (5.1), 84 % | 6.6 (4.0), 52 % | 6.2 (3.9), 43 % | 4.8 (3.0), 2 % | 4.0 (1.8), 0 % | 3.2 (1.1), 0 % | 2.1 (1.2), 0 % |
| grandparent of 85, seated | 6.7 (4.4), 55 % | 6.2 (3.7), 33 % | 5.4 (3.5), 9 % | 4.5 (2.5), 0 % | 2.8 (1.7), 0 % | 2.1 (0.9), 0 % | 1.7 (1.0), 0 % |

How often it's enough at the other two paces:

| Gentle, level | 1 | 2 | 4 | 6 | 8 | 10 | 12 |
|---|---|---|---|---|---|---|---|
| child of 5 | 96 % | 88 % | 69 % | 41 % | 9 % | 4 % | 1 % |
| grandparent of 75 | 98 % | 98 % | 87 % | 61 % | 32 % | 9 % | 1 % |
| grandparent of 85, seated | 97 % | 89 % | 55 % | 39 % | 6 % | 4 % | 0 % |
| adult, first evening, Fast | 95 % | 91 % | 75 % | 30 % | 3 % | 3 % | 0 % |
| adult, good at it, Fast | 100 % | 100 % | 100 % | 98 % | 96 % | 74 % | 42 % |

The first three walls of level 1 are for everybody: 95 % and more. The goal for an ordinary adult, about 7 of 10 and 3 or 4 Perfect, is what level 6 gives. Level 1 is easier on purpose. **What these people are like is a guess.** An evening with real ones says better, and then the numbers in `tuning.mjs` are the only thing to change: `gamesShapesRound` has for each wall how long before it the shape came, and when they had it.

### What changed in the rules

- **A Perfect is also in time.** Whoever gets there after the wall is through, not Perfect. If the camera lost them at that very moment and sees them in the shape afterwards, it still counts as Perfect.
- After a pause everything a wall still has to do comes with its whole time.
- A level has its own dice, so that its walls are the same for everybody. Only a star becomes another shape where somebody sits.
- It goes on from level to level. There's no last round after six any more.
- **How far somebody is stays from one evening to the next,** with the same code as Lantern Run's (`games/levels.mjs`): for each person of the house, or for the house where nobody said who plays. Gentle counts apart, and Regular and Fast are one. The row "Level" on the phone goes on by itself, or offers the levels that somebody who's in has reached.
- A round counts as lost only for somebody who was seen, was there until the end and bonked at least four walls. If the camera lost them on walls that could have been enough, or they walked off, nothing changes. What was done by then counts, and no round takes a level away.

### The film

117 s: the first six walls of level 1 with one, then level 7 with two, where the one on the right misses three. Since then the level's sign has become smaller for one player, so that it doesn't cover their head. The Mac had far too much to do during these takes (a load of 60 to 90), so the delays in their logs say nothing about the game.

### What isn't there yet

- **The steps aren't even yet.** An ordinary adult in the model is through levels 1 to 6 on the first or second try, 8 takes about three, 10 about five, and 12 is for somebody good. A child of 5 and somebody of 85 stay around level 3 to 5 at the regular pace. These made people don't learn a level's walls from one try to the next, real ones will.
- With two, the level belongs to the lower one, so whoever is further plays an easier one again.

## What only the real devices can show

On the mini with this branch, `HAFA_GAMES_STAGE=1080` and the camera's model. Just play. Steps 1, 2 and most of 3 can then be read in the service's log. It has whole numbers only and nothing about anybody. In it "10" means ten times as many as in a second, and "End" is the last ten seconds of the round.

After every round there are four lines:

| Line | What to look at |
|---|---|
| `gamesCamera:shapes:round` (from the phone) | `line=open`, or why not: `refused` (the Mac has no stage), `no-way` (the two can't find each other), `ended`, `encoder-failed`, `camera-stood-still`, `outline-only`, `not-at-home`. `openShare` is how much of the round it was open, in %. `looks10` and `looks10End`: 240 or more. `model` and `modelEnd` in ms: the same at the end as at the start, or the phone gets warm. `pictures10End`: 240 or more. `high`: 960, at least 720. `stoodStill`: 0. `encoder`: 1, or 2 after a freeze. |
| `gamesShow:shapes:camera` (from the stage) | `age`: ms from the camera to the drawing, half of them (`ageStart`, `ageEnd` too). `without`: pictures of the game without one of the camera. `lost`: 0. |
| `gamesShow:shapes:tv:run` (from the TV) | `delay`: ms from the stage to the TV's page. `age` + `delay` is how late somebody sees themselves: 350 or less. |
| `gamesShapesRound` | How late the video was, the level, the pace (0 Gentle, 1 Regular, 2 Fast), then for each player every wall: shape, outcome (1 nobody seen, 2 bonk, 3 through, 4 Perfect), what was missing (1 left arm, 2 right arm, 4 lean or legs), and when they had it, in ms before (-) or after the wall was there, and how long before the wall its shape came (0: it was there from the beginning). |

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
    node evidence/p31-shape-up/evening.mjs --out still --for 22 --shots --still 9    # the camera stops. Also --mute 9 (the encoder gives nothing back), --outline 9, --gone 9 and --no-stage
    node evidence/p31-shape-up/evening.mjs --out seven --film --two --level 7 --pace standard --miss 3,7,9
    node evidence/p31-shape-up/cut.mjs film.mp4 two:0:74 one:0:74
    node games/test-shape-people.mjs --rounds 100 --pace easy   # the table of made people, needs none of the above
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

1. **Tune the times** after the first real evening.
2. **A true cut-out.** The body model can give a mask of the person besides the joints. Measure first what it costs the looks: under 24 a second it isn't worth it.
3. **Sounds of its own.**
4. **Real devices.** The steps above, then a round each with a child, somebody seated, and two people.

With two people a wall that only one gets through goes on for both, so a child isn't out after one wall.
