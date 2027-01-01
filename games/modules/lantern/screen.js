/* A waiting panel for the rules and input try-out. The course renderer has its own phase. */
(function (root) {
  'use strict'

  var kit
  root.HafaBody.add('lantern', {
    title: 'Lantern Run',
    mount: function (tools) { kit = tools },
    back: function (g) {
      g.fillStyle = '#283845'
      g.fillRect(0, 0, 960, 540)
    },
    demo: function () { kit.write('Carry the lantern', 480, 270, 54) },
    draw: function (g, picture) {
      var round = picture.newest
      if (!round || !round[2]) return
      round[2].forEach(function (runner, i) {
        var x = round[2].length === 1 ? 480 : 270 + i * 420
        kit.write('Lantern ' + runner[0] + ' / 3', x, 190, 48)
        kit.write(Math.round(round[1] / 100) + ' m', x, 265, 48)
      })
    }
  })
}(typeof window !== 'undefined' ? window : this))
