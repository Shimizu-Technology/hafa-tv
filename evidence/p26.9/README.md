# Foggy Photo

Real TV and phone pages in Chromium with made-up people, drawn photos and made-up names. No camera and no family photo was used.

## TV, 1280 × 720

| Step | One | Two, one on a chair |
| --- | --- | --- |
| Ready, with the demonstration | [one](one-1-ready.png) | [two](two-1-ready.png) |
| Pick the camera | [one](one-2-camera.png) | [two](two-2-camera.png) |
| Find your place | [one](one-3-meet.png) | [two](two-3-meet.png) |
| 3, 2, 1 | [one](one-4-count.png) | [two](two-4-count.png) |
| A fogged window | [one](one-a-fog.png) | [two](two-a-fog.png) |
| Wiping | [one](one-b-wipe.png) | [two](two-b-wipe.png) |
| Two names hang there | [one](one-c-names.png) | [two](two-c-names.png) |
| A lean fills one of them | [one](one-d-lean.png) | [two](two-d-lean.png) |
| The wiper | [one](one-e-wiper.png) | [two](two-e-wiper.png) |
| The photo and its name | [one](one-f-name.png) | [two](two-f-name.png) |
| The other name was right | [one](one-g-wrong.png) | [two](two-g-wrong.png) |
| A gecko on the glass | [one](one-h-gecko.png) | [two](two-h-gecko.png) |
| No pictures for a moment | [one](one-7-still.png) | [two](two-7-still.png) |
| All six in a row | [one](one-i-row.png) | [two](two-i-row.png) |
| Rest | [one](one-9-rest.png) | [two](two-9-rest.png) |

With less motion: [a lean](still-two-lean.png), [the answer](still-two-answer.png).

## Phone, picking the camera

[320 × 568](phone-choose-320x568.png) · [390 × 844](phone-choose-390x844.png) · [844 × 390](phone-choose-844x390.png). Nothing overflows, and the smallest button is 44 px high.

## Do real movements count?

`natural.test.mjs` moves people in three dimensions in front of a phone and sends their joints through the camera page's own code, with the trembling recorded from a real camera, one picture in twelve missing and 200 to 260 ms late. Share of answers that count within 2.8 s, at 30 / 15 / 10 / 6 pictures a second, on seeds that were never tuned on (`SEEDS=501,33000,7700021`), 24 tries each:

| | leans | leans a little | steps | points to the side | points down to the name | points, arm bent |
| --- | --- | --- | --- | --- | --- | --- |
| Adult | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 |
| Small, wild child | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 | 96/96/96/100 | 96/92/96/96 | 96/96/96/96 |
| Slow senior | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 | 100/100/96/92 | 92/96/96/92 | 96/96/96/92 |
| On a chair | 100/100/100/100 | 100/100/100/100 | | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 |
| On a sofa, no hips seen | 100/100/100/100 | 100/100/100/100 | | 100/100/92/96 | 92/96/88/88 | 96/100/92/96 |
| One arm in a sling | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 |
| One arm never seen | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 |
| Very near the phone | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 | 100/100/100/100 |

Leaning with both hands on the thighs, or with an arm on an armrest: 100 %. With a phone that stands upright the pointing hand is out of the picture: 92 to 100 %. On two other sets of seeds the lowest of these were the small child who points down to the name, 83 % at 10 and 75 % at 6 pictures a second, and the sofa, 83 % at 6.

The same three ways to point with news as slow and as late as it gets (24, 15, 8 or 6 pictures a second, 250 or 500 ms late), 144 tries each, on the same seeds. "Trembles more" is a quarter more than recorded. The time is from when the arm begins to move, without the time the news is on its way:

| | counts | at 6 a second | trembles more | at 6 a second | taken after |
| --- | --- | --- | --- | --- | --- |
| Adult | 100 % | 100 % | 100 % | 100 % | 1.9 s |
| Small, wild child | 96 % | 92 % | 94 % | 83 % | 2.0 s |
| Slow senior, whose arm needs 0.9 s to get there | 100 % | 100 % | 98 % | 92 % | 2.5 s |
| On a chair | 100 % | 100 % | 100 % | 100 % | 1.9 s |
| On a sofa | 98 % | 81 % | 94 % | 86 % | 2.1 s |

Half of all of them are taken within 2.1 s.

What must not answer: wiping on with both hands while the names hang there 0 of 384. Wiping with one hand, at each one's own pace and a fifth slower: 2 of 576. Clapping at the belly: 0 of 288.

And with that slow and late news, on four sets of seeds together, everybody with a rhythm and a spot of their own:

| | before | now |
| --- | --- | --- |
| One hand, 0.8 as fast | 19 of 1,152 | 2 of 1,152 |
| One hand, 0.6 as fast | 97 of 1,152 | 25 of 1,152 (2.2 %) |
| One hand, half as fast | 219 of 1,152 | 96 of 1,152 (8.3 %) |
| One hand that rubs a spot right beside a sign, for a grown-up 10 to 20 cm to each side | 887 of 1,152 | 156 of 1,152 (13.5 %) |

All three slow ones together: 3.6 %. Most of those are a senior and somebody on a sofa, and half of the rubbing ones the small child, whose spot is only 6 to 13 cm and who is small in the picture. Asking for a stiller hand would bring the rubbing to about 10 %, and then fewer than nine of ten children who point are understood.

Whoever points has to stay in one place for the last 1.5 s, a little less strictly when they're small in the picture. A hand that points further out than it ever wiped fills at full speed, and any other one more slowly the slower it wiped before.

## Can they win?

Six photos each, 12 rounds, 15 pictures a second. "Needs" is from the names to the first movement.

| | needs | known of 6 | stars of 30 | with a TV 300 ms late |
| --- | --- | --- | --- | --- |
| Child of six | 0.7 to 0.9 s | 5.9 | 18.0 | 5.8 and 16.5 |
| Senior | 0.9 to 1.2 s | 6.0 | 25.2 | 6.0 and 24.3 |
| Chair | 0.9 to 1.2 s | 6.0 | 23.3 | 6.0 and 22.3 |
| Adult | 0.4 to 0.6 s | 6.0 | 23.8 | 6.0 and 22.3 |

The child has fewer stars because they wipe more before the names come. That's how the game is meant: less wiped, more stars.

## Lazy ways

Somebody who plays gets 24 stars. Never moving, arms up, always leaning, always pointing, both arms out, waving, wiping without an answer, swaying and jumping: 0, standing and sitting, one and two. Guessing without wiping: 2.5 to 4.

## Weight and time

| | |
| --- | --- |
| Drawing calls in the worst mix of a frame | 436 for one, 583 for two, 683 on a TV opened in the middle |
| Drawing calls before the first frame | 1,278 when the page is made (it was 3,136), 1,031 for the first view, 941 for the second figure one frame later |
| Longest wait between two frames while the first photo is made ready, Chromium at a sixth of its speed, four photo shapes, one and two people | 49 ms, under the 3, 2, 1. The first frame of the 3, 2, 1 itself, before any photo has come: 59 to 67 ms |
| Largest frame | 528 bytes |
| Round of somebody who knows them | about 52 s |
| Round where nobody answers | about 90 s |
| Round with long absences, again and again | 151 s at most |

## Commands

```sh
nice -n 5 node --test --test-concurrency=1 games/modules/foggy/*.test.mjs
SEEDS=501,33000,7700021 nice -n 5 node --test games/modules/foggy/natural.test.mjs
nice -n 5 node --test --test-name-pattern foggy games/body/whole.test.mjs
nice -n 5 node games/try/simulate.mjs foggy --games 50
nice -n 5 node games/try/simulate.mjs foggy --games 20 --players 1,2,5,8 --set people=two
nice -n 5 node games/test-body.mjs foggy --two --out some/folder
```
