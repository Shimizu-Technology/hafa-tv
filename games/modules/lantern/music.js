/* Film D as the music of Lantern Run: "Beatboxin' Whistlin' And Clickin'" by John Bartmann, CC0 1.0. Not in the game.
 * What each part means is in the game's own music.js. README.md here says how to put it in.
 */
(function (root) {
  'use strict'
  var IN_C = [67, 69, 72, 74, 76, 79, 81, 84] // It never leaves C major and A minor.
  root.HafaLanternMusic = {
    name: "Beatboxin' Whistlin' And Clickin'",
    rate: 32000,
    title: { file: 'title', loop: [0.3, 16.29736], bars: [1.99967, 8], level: 1.45 },
    run: { long: 61.4, bar: 2, layers: [{ file: 'run' }] }, // One finished recording: lanterns and streak can't be taken out of it.
    places: [{ from: 0, bar: 0, notes: IN_C }, { from: 16, bar: 8, notes: IN_C }, { from: 34, bar: 17, notes: IN_C }, { from: 52, bar: 26, notes: IN_C }],
    home: { file: 'home', level: 1, medals: [79, 81, 84], title: 5.9 },
    nearly: { file: 'lost', level: 1.2, medal: 79, title: 3.6 }
  }
}(typeof window !== 'undefined' ? window : this))
