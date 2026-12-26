/* The TV's own code draws the picture (games/screen/screen.js), from what the guest's page hands in. */
(function (root) {
  'use strict'

  const at = id => document.getElementById(id)
  const picture = root.HafaGameScreen.createScreenRenderer({
    stageEl: at('stage'), screenRoot: at('screen-root'), headerContext: at('header-context'), roundPill: at('round-pill'),
    cornerQrEl: at('corner-qr'), cornerQrCanvas: at('corner-qr-canvas'), cornerQrCode: at('corner-qr-code'),
  }, { connectingTitle: '', connectingSub: '', panelStays: true, onLiveBehind: () => root.HafaFarPicture.onBehind() })

  const hands = {
    screen: picture.setView,
    scene: picture.liveScene,
    frame: picture.liveFrame,
    drawing: picture.applyDrawingSnapshot,
    draw: picture.applyDrawingBatch,
    clear: cleared => picture.applyDrawingClear(cleared.revision),
  }
  root.HafaFarPicture = {
    take: (what, data) => hands[what](data),
    onBehind() {}, // The page puts its own here.
  }
}(window))
