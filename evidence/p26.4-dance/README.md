# Dance Along, evidence

Everything here is made with made-up joints in a headless Chrome. No camera, no person and no TV was involved, and nobody has judged the songs by ear.

| Step | One | Two |
| --- | --- | --- |
| The demonstration | [picture](one-1-ready.png) | [picture](two-1-ready.png) |
| Which camera | [picture](one-2-camera.png) | [picture](two-2-camera.png) |
| Meeting | [picture](one-3-meet.png) | [picture](two-3-meet.png) |
| Counting in | [picture](one-4-count.png) | [picture](two-4-count.png) |
| Dancing | [first](one-5-play.png), [second](one-6-play.png), [later](one-8-play.png) | [first](two-5-play.png), [second](two-6-play.png), [mirrored](two-8-play.png) |
| The phone is slow | [picture](one-7-still.png) | [picture](two-7-still.png) |
| The rest | [picture](one-9-rest.png) | [picture](two-9-rest.png) |

The other two songs: disco [mirrored](disco-two-mirror.png) and [its last pose](disco-two-pose.png), party [in the middle](party-two.png) and [its last pose](party-two-pose.png). All 16 moves are on [one sheet](moves.png). [A whole round with its sound](round-party-two.mp4), two people, the one on the right sitting and copying at half speed; its sound was put under the picture afterwards.

The phone at 320x568, 390x844 and 844x390: `phone-camera-*`, `phone-meet-*`, `phone-watch-*`, `phone-rest-*`.

## The songs

[Island](song-island.m4a), [disco](song-disco.m4a), [party](song-party.m4a), and [their spectrum](songs-spectrum.png). Rendered with `SONGS=<folder> node --test games/modules/dance/music.test.mjs`.

| | Tempo | Length | Peak | Loudness | Melody notes that don't sound as written |
| --- | ---: | ---: | ---: | ---: | ---: |
| Island | 90 | 74.7 s | -5.1 dBFS | -20.4 LUFS | 0 of 119 |
| Disco | 110 | 69.8 s | -5.6 dBFS | -19.2 LUFS | 0 of 119 |
| Party | 125 | 69.1 s | -4.9 dBFS | -18.3 LUFS | 0 of 154 |

## Who gets how many stars

`node games/modules/dance/bench.test.mjs numbers`, 30 looks a second. The part in brackets is how full the meter is.

| | Island (39) | Disco (45) | Party (63) |
| --- | ---: | ---: | ---: |
| Stands or sits still, arms held up or out | 0 | 0 | 0 |
| Stands still, and the camera gets one wrist wrong | 0 | 0 | 0 to 1 (2 %) |
| Waves one hand | 6 (19 %) | 8 (22 %) | 8 (16 %) |
| Waves both quickly, or flails both arms | 6 (19 %) | 8 (22 %) | 8 (16 %) |
| Hops about | 4 (13 %) | 7 (19 %) | 5 (10 %) |
| One move of the dancer for the whole song, the best of 16 | 9 (29 %) | 12 (33 %) | 12 (24 %) |
| Copies at half speed, on a chair | 8 (26 %) | 11 (31 %) | 16 (32 %) |
| A child of five | 24 (77 %) | 33 (92 %) | 43 (85 %) |
| Gets every second move | 21 (67 %) | 28 (78 %) | 47 (93 %) |
| On a chair, small movements | 34 (100 %) | 43 (100 %) | 59 (100 %) |
| Dances well, or 350 ms behind | 39 (100 %) | 45 (100 %) | 63 (100 %) |

With six pictures a second that tremble twice as much as recorded ones, one move for the whole song gets up to 44 %, and a wrong wrist up to 22 %.

## A TV that opens in the middle of a song

Drawing calls in its fullest picture, of 1,500: 871 for one person and 1,006 for two, in every song. It was up to 2,793 before the pictures were painted one by one.
