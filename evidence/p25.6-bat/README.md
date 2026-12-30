# Fruit Bat browser evidence

The [full flight recording](flight.webm) runs from the countdown to the end of the round. The TV captures are 1280 × 720. The body inputs are generated joints. The two-person fixture supplies two sets of joints, and Fruit Bat keeps one flying position.

| Step | One set of joints | Two sets of joints |
| --- | --- | --- |
| Ready | [Glide, flap, lean](one-1-ready.png) | [Ready](two-1-ready.png) |
| Camera setup | [Choose the camera](one-2-camera.png) | [Choose the camera](two-2-camera.png) |
| Meet | [Find your place](one-3-meet.png) | [One flying position](two-3-meet.png) |
| Countdown | [Countdown](one-4-count.png) | [Countdown](two-4-count.png) |
| Flight | [First mangoes](one-5-play.png), [palm](one-6-play.png) | [First mangoes](two-5-play.png), [palm](two-6-play.png), [tumble and dropped fruit](two-10-palm-contact.png) |
| Camera interruption | [Pause](one-7-still.png), [resume](one-8-play.png) | [Pause](two-7-still.png), [resume](two-8-play.png) |
| Rest | [Results](one-9-rest.png) | [Results](two-9-rest.png) |

Later in the flight, the bat meets the [fireflies](one-10-fireflies.png), [owl](one-11-owl.png) and [cliff](one-12-cliff.png). The [moon](one-13-moon.png) is up when [the swarm arrives](one-14-fly-home.png) to fly to [the big tree](one-15-big-tree.png).

Phone captures in Chrome:

| Step | 320 × 568 | 390 × 844 | 844 × 390 |
| --- | --- | --- | --- |
| Camera choice | [Small](phone-camera-320x568.png) | [Portrait](phone-camera-390x844.png) | [Landscape](phone-camera-844x390.png) |
| Meet | [Small](phone-meet-320x568.png) | [Portrait](phone-meet-390x844.png) | [Landscape](phone-meet-844x390.png) |
| Watch | [Small](phone-watch-320x568.png) | [Portrait](phone-watch-390x844.png) | [Landscape](phone-watch-844x390.png) |
| Thumb | [Small](phone-flight-320x568.png) | [Portrait](phone-flight-390x844.png) | [Landscape](phone-flight-844x390.png) |
| Rest | [Small](phone-rest-320x568.png) | [Portrait](phone-rest-390x844.png) | [Landscape](phone-rest-844x390.png) |

The Flap button top and height in CSS pixels were 458 and 100, 706 and 128, and 52 and 334. Each had zero horizontal overflow. Sliding moved the bat right and two taps at the same position both raised it.

The seated rules fixture took 33 fruit, cleared both rings and spent 34 seconds with its arms down. The largest frame was 347 bytes, with 195 bytes of game state. The fullest draw used 603 canvas calls. All 160 room simulations ended across 1, 2, 5 and 8 seats.

A real phone camera and TV were outside this run.
