/* The music of Lantern Run: which piece it is, and how it lies under the course. audio.js plays it and knows nothing else about it.
 * It is "Beatboxin' Whistlin' And Clickin'" by John Bartmann, CC0 1.0, cut by sound/cut.mjs. Another piece is another one of this file
 * and its recordings: sound/README.md, "Another piece". Seconds everywhere, and pitch 60 is the middle C.
 *
 *   rate     Hz that its recordings are opened with
 *   title    goes round from loop[0] to loop[1]. `bars`: how long a bar is, and how many go round
 *   run      `layers` play together from the first step on, and follow the clock of the course. This piece is one finished recording.
 *            Another one may have more: one is always there, or as loud as `lanterns` says for 0 to 3 that are left, or as `streak`
 *            says for none, 3 and 6 in a row
 *   places   from when on a place has the music, which bar of the run that is, and the eight notes that the effects play there
 *   home     the ending with the light in the tower: notes for up to three medals, and when the title comes back
 *   nearly   the kind ending, for everybody else: the note for its one medal, and when the title comes back
 */
(function (root) {
  'use strict'
  var IN_C = [67, 69, 72, 74, 76, 79, 81, 84] // It never leaves C major and A minor.
  root.HafaLanternMusic = {
    name: "Beatboxin' Whistlin' And Clickin'",
    rate: 32000,
    title: { file: 'title', loop: [0.3, 16.29736], bars: [1.99967, 8], level: 1.45 },
    run: { long: 61.4, bar: 2, layers: [{ file: 'run' }] },
    places: [{ from: 0, bar: 0, notes: IN_C }, { from: 16, bar: 8, notes: IN_C }, { from: 34, bar: 17, notes: IN_C }, { from: 52, bar: 26, notes: IN_C }],
    home: { file: 'home', level: 1, medals: [79, 81, 84], title: 5.9 },
    nearly: { file: 'lost', level: 1.2, medal: 79, title: 3.6 }
  }
}(typeof window !== 'undefined' ? window : this))
