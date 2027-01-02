# Lantern Run has levels

Every picture and number here is made up: the names, the drawn joints that run, and the players of the table. The TV's pictures are 1280x720, drawn by the game's own painter, and the pages are the real TV and phone pages on one computer.

| | |
| --- | --- |
| [level-1.mp4](level-1.mp4), [level-12.mp4](level-12.mp4) | The first half minute of the first and of the last written level, both run by the same made-up player |
| [start-and-end.jpg](start-and-end.jpg) | The level and its one new thing in the count-in. At the end: which level is done, its best, and what's next. Alone and two side by side |
| [choosing-tv.jpg](choosing-tv.jpg) | The TV before a run, with the levels that somebody here has reached. All of them are in the settings |
| [choosing-phone.jpg](choosing-phone.jpg) | The same on a phone |
| [without-video.jpg](without-video.jpg) | The same words where the TV draws the game by itself |

## How hard each level is

Out of 400 runs of each made-up player, how many get home. `node evidence/p30.9/table.mjs` prints it again.

| level | new | adult | tries | loses at: pier · mangrove · storm · tower, % | on | good player | child | child, Gentle | adult after 3 lost | after 5 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 |  | 83 % | 1.2 | 0 · 4 · 4 · 10 | boom, crate | 99 % | 29 % | 89 % | 89 % | 95 % |
| 2 | barrel | 83 % | 1.2 | 0 · 4 · 7 · 7 | rail, crate | 99 % | 39 % | 86 % | 88 % | 91 % |
| 3 | squeeze | 83 % | 1.2 | 0 · 2 · 6 · 9 | crate, rail | 99 % | 34 % | 89 % | 88 % | 89 % |
| 4 | both | 74 % | 1.4 | 0 · 7 · 8 · 12 | rail, squeeze | 99 % | 22 % | 94 % | 78 % | 85 % |
| 5 | fork | 72 % | 1.4 | 1 · 10 · 5 · 14 | road, boom | 98 % | 11 % | 89 % | 77 % | 82 % |
| 6 | storm | 64 % | 1.5 | 1 · 11 · 10 · 14 | road, rail | 96 % | 7 % | 90 % | 73 % | 76 % |
| 7 |  | 51 % | 1.9 | 2 · 17 · 9 · 21 | both, road | 95 % | 4 % | 91 % | 61 % | 67 % |
| 8 | quick | 40 % | 2.3 | 2 · 20 · 9 · 30 | road, squeeze | 91 % | 1 % | 89 % | 62 % | 70 % |
| 9 | mixed | 27 % | 3.0 | 2 · 27 · 18 · 26 | mixed, road | 86 % | 0 % | 90 % | 44 % | 66 % |
| 10 | mist | 25 % | 3.4 | 2 · 34 · 16 · 24 | mixed, road | 83 % | 0 % | 84 % | 40 % | 45 % |
| 11 |  | 17 % | 4.1 | 2 · 41 · 25 · 16 | mixed, road | 75 % | 0 % | 80 % | 30 % | 45 % |
| 12 |  | 9 % | 6.2 | 11 · 59 · 8 · 13 | mixed, squeeze | 67 % | 0 % | 66 % | 18 % | 25 % |

"Tries" is how many an ordinary adult needs on average, with the help that comes after three and after five lost runs.

The same players on the courses from before, where every evening had another one of the same difficulty:

| pace | adult | good player | child |
| --- | --- | --- | --- |
| Gentle | 91 % | | 74 % |
| Regular | 59 % | 95 % | 7 % |
| Fast | 58 % | 94 % | |

## What the players are, and what they aren't

`games/modules/lantern/players.test.mjs`. Each sees a gate, needs a time to read it, and a time to step. They slip now and then, take a jump for a duck, don't look ahead enough, and are not always in the middle of a lane. The times are a guess from what is known about people, and not measured with anybody. So the order of the levels and the size of the steps are what the table says well, and the percentages are not a promise. No real person has run a level, and nothing was tried on a real TV.
