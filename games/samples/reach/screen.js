/* The TV's part of Star Reach: a night sky, a star, and whoever reaches for it. The rest is games/body/screen.js. */
(function (root) {
  'use strict'

  var kit, seen

  function star(g, x, y, r) {
    var points = []
    for (var i = 0; i < 10; i++) points.push(x + Math.sin(i * Math.PI / 5) * r * (i % 2 ? 0.5 : 1), y - Math.cos(i * Math.PI / 5) * r * (i % 2 ? 0.5 : 1))
    kit.art.shape(g, points)
    kit.art.inked(g, '#ffd13b', 7)
  }

  function back(g) {
    g.fillStyle = '#122b3e'
    g.fillRect(0, 0, 960, 540)
    g.fillStyle = '#1d4a5e'
    g.fillRect(0, 490, 960, 50)
  }

  root.HafaBody.add('reach', {
    title: 'Reach for the stars',
    mount: function (tools) { kit = tools },
    begin: function () { seen = null },
    back: back,
    demo: function (g, ms) {
      var up = Math.min(1, ms % 1800 / 700)
      back(g)
      star(g, 600, 120, 46)
      kit.art.drawPuppet(g, 0, kit.art.standIn({ x: 480, right: [560 + 40 * up, 300 - 160 * up] }))
      kit.write('Touch the stars!', 480, 500, 54, '#ffffff')
    },
    // The newest numbers of `show` in rules.mjs: for sounds and what happens once.
    frame: function (show) {
      var sum = show[2] + show[3]
      if (seen !== null && sum > seen) kit.sound('good')
      seen = sum
    },
    draw: function (g, now) {
      back(g)
      star(g, now.newest[0], now.newest[1], 46)
      now.people.forEach(function (one) {
        if (one.points) kit.art.drawPuppet(g, one.slot, one.points)
      })
      // A thumb has no joints. Then the beast itself steps to the side.
      if (!now.people[0].joints && now.people[0].here) {
        g.save()
        g.translate(480 + now.people[0].side * 1.6, 520)
        g.scale(1.6, 1.6)
        kit.art.drawBuddy(g, now.people[0].slot, { face: 'happy', left: 1, right: 1 })
        g.restore()
      }
      kit.write(String(now.newest[2] + now.newest[3]), 80, 60, 72, '#ffffff')
    }
  })
}(typeof window !== 'undefined' ? window : this))
