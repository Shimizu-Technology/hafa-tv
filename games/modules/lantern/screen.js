/* The signed TV adapter. The portable scene depends on pictures and cues, not on the room. */
(function (root) {
  'use strict'
  var kit, scene, view, read, isAway, wasVideo
  function report() {
    if (!view || view.step !== 'play' || !scene || !kit.went) return
    var one = scene.metrics(), sound = scene.said()
    // With a video these are of pictures that nobody saw.
    if (!wasVideo && one.gaps[0] > 0) kit.went([one.gaps[0], one.gaps[1], one.gaps[2], one.tier, one.gaps[3],
      one.cues, one.input[1], one.input[2], one.outcomes, one.decision[1], one.decision[2]])
    if (sound) kit.went({ sound: sound })
  }
  root.HafaBody.add('lantern', {
    title: 'Lantern Run',
    isWhole: function (panel) {
      return panel && (panel.step === 'ready' || panel.step === 'meet' || panel.step === 'play' || panel.step === 'rest')
    },
    // What look/painter.js paints while nobody runs, until its video is there.
    still: function (view) { return '/games/lantern/look/' + (view.people === 2 ? 'title-two.jpg' : 'title.jpg') },
    ownsPlay: function () { return scene && scene.isReady() },
    mount: function (tools) {
      kit = tools
      scene = root.HafaLanternScene.create(tools.stage, { steady: tools.still, quality: 1 })
    },
    back: function (g) {
      g.fillStyle = '#283845'
      g.fillRect(0, 0, 960, 540)
    },
    demo: function (g, at) {
      if (!scene.isReady()) kit.write('Lantern Run needs WebGL', 480, 270, 45)
      else scene.draw({ at: performance.now(), ms: 0, mix: 0 })
    },
    view: function (next) {
      if (view && view.step === 'play' && next.step !== 'play') report()
      if (next.step !== 'rest') wasVideo = isAway
      view = next
      scene.view(next)
    },
    // The Mac draws it, and its video is on the screen.
    away: function (yes) {
      isAway = yes
      wasVideo = wasVideo || yes
      scene.away(yes)
    },
    intent: function (codes, at, ages, goesOn) { scene.intent(codes, at, ages, goesOn) },
    draw: function (g, picture) {
      if (!scene.isReady()) kit.write('Lantern Run needs WebGL', 480, 180, 40)
      else {
        read = picture
        scene.draw(picture)
      }
    },
    drawRest: function (at, head) {
      if (scene.isReady()) scene.draw({ at: at, ms: 0, mix: 0, newest: read && read.newest, retryProgress: head ? head[1] / 30 : 0 })
    },
    unmount: function () {
      report()
      if (scene) scene.close()
      scene = view = read = kit = isAway = wasVideo = null
    }
  })
}(typeof window !== 'undefined' ? window : this))
