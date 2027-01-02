# Shape Up: see yourself through the hole

Part 1: the camera's large picture on the TV, with numbers, and a sample film. The people in all of it are made figures in a made room.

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

### What isn't right yet

- The cut-out is made from the joints, so a little of the room shows beside an arm or the neck. The model can also give a true outline, which is in part 2.
- With "Outline only", or without the line, the hole is empty for now. The animals come in part 2.
- The TV shows the game in its frame with the title above. The whole screen comes in part 2. The film is what the painter draws.
- The rules still know nothing of the video's delay (`late`), and only walls 1, 5 and 10 are surely the same shape for both.
- If a phone's encoder keeps all the camera's pictures to itself, the camera stops. It happened here with the Mac's own encoder. The page notices within a few seconds, gives the line up until it's loaded again, and asks for one tap to turn the camera on. The game goes on.

## What only the real devices can show

On the mini with this branch, `HAFA_GAMES_STAGE=1080` and the camera's model, with the sound of the TV as it is. Do them in this order. 1 to 3 decide whether the way is good.

1. **The line opens.** On the iPhone: join at home, open Shape Up, be the camera, "Turn the camera on", start. You should be in the hole within 3 s of the first wall. If the hole is empty, use "Copy what the camera saw" on the camera page. Its last line says "Large picture to the Mac: never got through" when the two can't find each other. Safari may then be keeping its home address to itself: note the iOS version and send the report to the builder.
2. **Size and evenness.** Move a hand slowly from side to side for 20 s. It should be smooth, and a face sharp from the sofa. Then the same after ten minutes of play: the phone may be warm, but its report must still say at least 24 for "Looks a second" and at least 24 a second for the large picture, with 960 (or at least 720) as the smaller side of its size. "Given up" must not be there.
3. **How late the TV is.** Film the TV and a person in one shot with a second phone at 240 a second. Clap ten times. Count the pictures between the real hands meeting and the hands on the TV, times 4.2 ms. Good: 350 ms or less in the middle of the ten. If it's 350 to 450, `late` has to cover it. Above that, tell the builder before part 2 goes on.
4. **The hole is on the person.** Raise both arms fast and stop. The stars have to be on the hands while they move, not only when they stop.
5. **Two people**, side by side, one round. The left one on the sofa side is on the left of the TV.
6. **"Outline only"** in the middle of a wall: the person is gone from the TV at once, and the wall goes on. Turn it off again: they're back within 2 s.
7. **Somebody far away** plays from outside the home Wi-Fi: they never get a picture, and the camera phone taken off the Wi-Fi says that only home phones show one.
8. **The house's camera** (the iPad under the TV): steps 1, 2 and 6 again. It uses its own address (`/api/camera/live`).
9. **The mini itself**: half an hour of play with two people. The picture must move as evenly at the end as at the start, and the Mac's other work (films, music) must not stutter. After each round the server's log has `gamesShow:shapes:run`, where `fps10` should be near 600 (60 a second), and `gamesShow:shapes:tv:run`, where `delay` is the way from the stage to the TV's page in ms.

## How to run it

    node games/camera/fetch-model.mjs                       # the body model, once
    export P31_ASSETS=/somewhere                            # figures/, hdri/ and npm/three/, see below
    node evidence/p31-shape-up/ways.mjs clip.mjpeg --way live --line holes
    node evidence/p31-shape-up/evening.mjs --out one --film
    node evidence/p31-shape-up/evening.mjs --out two --film --two --seed 9 --miss 5
    node evidence/p31-shape-up/cut.mjs film.mp4 one:2.0:10.5 one:25.0:32.1 two:24.8:38.8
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

## The plan for part 2

Each slice can be looked at on its own. 1 to 3 make it a game, 4 and 5 make it good, 6 makes it true.

1. **One set of shapes for rules and picture.** The spots come from `rules.mjs`, and the painter only draws what it's told: a spot is a place on the body (hand, foot, chest, head) and lights when the rules say so. Both people always get the same shape at the same moment, in a mirror of each other only where the wall shows it. What stays from the tested rules: how the angles are judged, the patience with leans and with a phone that isn't level, the star for standing people only, and what happens when the camera is away. New tests: the same shape for both on all walls, and no star without the rules.
2. **Harder walls.** Walls 1 and 2 as now. Then, one new thing at a time and always shown once before it counts: the shape comes later, the shape turns to its mirror image, it changes to another one, one spot moves to a new place, less time. Never two of them at once before wall 8, and wall 10 is the golden one with all. Every pose keeps both feet on the floor and both hands between head and hips or above, no jump, no turn, no step back. Somebody seated gets the same walls without the feet. To be measured with made people from 5 to 85, standing and seated: everybody passes walls 1 to 3, and somebody good misses at least one of the last three.
3. **The whole screen, and the video's delay.** Title still, whole screen, `late` with the same verdicts at 0 and 300 ms, the sounds, and `screen.js` for a TV without the video. Two people get a big score each, a winner, and a kind word with a number for the other one ("Four perfect!"). One person gets their own best, kept as in Lantern Run.
4. **A true cut-out.** The body model can give a mask of the person besides the joints. Measure first what it costs the looks: under 24 a second it isn't worth it, and the edge is made from the joints, better than today. With it there's no room beside an arm any more, and hair and sleeves are right.
5. **"Outline only" with the animals.** The island's animal stands in the hole, in the pose of the person, with the same stars and the same rules. Also when the line is lost: after 900 ms the animal comes, and the person comes back between two walls, never in the middle of one.
6. **Real devices.** The steps above, then a round each with a child, somebody seated, and two people.

Before 1: move what both games use (water, wood, sky, lights, writing) from Lantern Run into one shared folder, so that `borrows` can go. Lantern Run's pictures have to stay the same, compared picture by picture.

**One open question:** with two people, should a wall that only one of them gets through go on for both (as now), or end the round at once as a duel? The plan keeps it going, so a child isn't out after one wall.
