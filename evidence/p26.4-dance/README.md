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

The other two songs: disco [mirrored](disco-two-mirror.png) and [its last pose](disco-two-pose.png), party [in the middle](party-two.png) and [its last pose](party-two-pose.png). All 16 moves are on [one sheet](moves.png). [A whole round with its sound](round-party-two.mp4), two people, the one on the right sitting; its sound was put under the picture afterwards.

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
| Waves one hand | 4 (13 %) | 7 (19 %) | 7 (14 %) |
| Waves both quickly | 5 (16 %) | 5 (14 %) | 9 (18 %) |
| Flails both arms up and down | 4 (13 %) | 5 (14 %) | 21 (42 %) |
| Flails one after the other | 4 (13 %) | 5 (14 %) | 9 (18 %) |
| Hops about | 4 (13 %) | 5 (14 %) | 4 (8 %) |
| Dances well, or 350 ms behind | 39 (100 %) | 45 (100 %) | 63 (100 %) |
| On a chair, small movements | 34 (100 %) | 43 (100 %) | 58 (100 %) |
| A child of five | 22 (71 %) | 33 (92 %) | 43 (85 %) |
| Gets every second move | 22 (71 %) | 26 (72 %) | 43 (85 %) |

Flailing both arms gets two of the five stars in the party song, because the speed of that flailing happens to be the song's.
