/* The storybook look: whoever plays, as an animal in a camp shirt. Written for an old browser. README.md has the rules.
 *
 *   HafaStory.figure(slot)             one of eight, in the shirt of that seat's colour. Its parts are painted once, when first needed
 *     .draw(g, pose, { face, at, seat, look })   the feet's floor is 0, 0. About 245 high, and 130 calls on the canvas
 *     .head(g, x, y, size, face)       only the head, for a list of names
 *   HafaStory.follower()               turns the camera's thirteen joints into a pose, however few and whenever they come
 *     .see(points, at, percent)        with every picture on the screen: 13 of [x, y] or null on the stage of 960 by 540, or null.
 *                                      `percent`: how many of its pixels one percent of the camera's picture is, `size[0]` of a person
 *     .here                            0 to 1: how much of them to paint, so whoever leaves the picture fades
 *     .pose                            13 points for draw(), or null when nobody is there. Never a broken limb
 *     .sits                            whether to give them a stool
 *   HafaStory.poses, .between(a, b, t), .swapped(pose)   made-up ones: standing, throwing, cheering
 *
 * The joints: nose, shoulders, elbows, hands, hips, knees, feet, and always the one on the TV's left first.
 */
(function (root) {
  'use strict'

  var story = root.HafaStory
  var paint = story.paint
  var P = paint.path
  var O = paint.oval
  var clamp = story.math.clamp
  var mix = story.math.mix
  var INK = story.COLOURS.ink
  var DARK = '#392939'
  var FINE = 1.5 // The parts are painted this much finer, for the close-ups.

  // The seats' colours, as they look at sunset: the shirts of games/look/palette.mjs, in its order.
  var SHIRTS = [
    { shirt: '#d9525f', deep: '#8f3149', print: '#ffdcab' },
    { shirt: '#3f92cb', deep: '#265a8c', print: '#ffe6b0' },
    { shirt: '#eab036', deep: '#a9682c', print: '#a4523a' },
    { shirt: '#8267cb', deep: '#4b3a86', print: '#ffd2a4' },
    { shirt: '#2f8d82', deep: '#1f595c', print: '#f9ca91' },
    { shirt: '#d05b93', deep: '#85325f', print: '#ffdcae' },
    { shirt: '#4f9f5e', deep: '#2b6145', print: '#fbe29b' },
    { shirt: '#e27f36', deep: '#984729', print: '#ffe6ad' }
  ]
  var ANIMALS = [
    { kind: 'frog', fur: '#7fb26b', shade: '#4a7a57', light: '#c2df97', muzzle: '#eef0bf', bloom: '#ffd27a' },
    { kind: 'panda', fur: '#f8ead6', shade: '#c9a9a6', light: '#fffaf0', muzzle: '#fff8ea', bloom: '#ef807e', limbs: { fur: '#6b566c', shade: '#43344a', light: '#9b8397' } },
    { kind: 'elephant', fur: '#93a9bf', shade: '#5f6f8f', light: '#cbd9e0', muzzle: '#93a9bf', bloom: '#ef807e' },
    { kind: 'lion', fur: '#f0b95c', shade: '#c27b41', light: '#ffe3a0', muzzle: '#fff0cb', bloom: '#ef807e' },
    { kind: 'cat', fur: '#e8965d', shade: '#b95f50', light: '#ffcb8d', muzzle: '#ffe4b5', bloom: '#ef807e' },
    { kind: 'rabbit', fur: '#cfabb9', shade: '#977186', light: '#fbd6d8', muzzle: '#ffeed6', bloom: '#ecb673' },
    { kind: 'bear', fur: '#b87c55', shade: '#7c4a42', light: '#e6b184', muzzle: '#f8dcb2', bloom: '#ffd27a' },
    { kind: 'raccoon', fur: '#aaa0ae', shade: '#6d6175', light: '#dcd4d8', muzzle: '#fff1dc', bloom: '#f19a85' }
  ]

  function fur(g, x, y, a, b, p) { return paint.grad(g, x, y, a, b, [[0, p.light], [0.43, p.fur], [1, p.shade]]) }

  // --- The head: 232 by 236, with the nose at 116, 146. What's on it lies on it as a second picture, so it can turn. ---

  var HEAD_X = 116
  var HEAD_Y = 146

  function skull(g, p) {
    P(g, [[-56, -27], [-48, -47, -25, -56, -9, -52], [-7, -59, 2, -64, 11, -62], [7, -57, 13, -55, 18, -55],
      [39, -56, 63, -36, 63, -11], [68, 4, 64, 25, 49, 38], [38, 53, 8, 57, -16, 52], [-43, 49, -66, 33, -65, 9],
      [-70, -4, -60, -16, -56, -27], []], fur(g, -49, -65, 43, 50, p), INK, 3.2)
    P(g, [[-54, -29], [-40, -45, -24, -49, -15, -47]], null, p.light, 2.8)
  }
  function roundSkull(g, p) {
    P(g, [[-59, -20], [-50, -48, -20, -56, 0, -55], [24, -56, 54, -46, 62, -14], [69, 8, 60, 30, 46, 40],
      [30, 53, 8, 56, -12, 53], [-40, 50, -62, 36, -65, 12], [-67, 0, -62, -12, -59, -20], []], fur(g, -49, -60, 43, 52, p), INK, 3.2)
    P(g, [[-52, -29], [-40, -44, -22, -49, -10, -49]], null, p.light, 2.8)
  }
  function wideMuzzle(g, p) {
    P(g, [[-57, 14], [-43, 8, -29, 9, -14, 17], [-2, 24, 12, 10, 24, 11], [42, 8, 53, 9, 57, 20], [50, 44, 21, 51, 1, 51],
      [-23, 53, -54, 40, -57, 14], []], p.muzzle)
  }
  function roundEars(g, p, inner, size, wide) {
    O(g, -wide, -44, size, size * 0.96, fur(g, -wide - 14, -60, -wide + 12, -30, p), INK, 3)
    O(g, wide - 2, -46, size, size * 0.96, fur(g, wide - 16, -62, wide + 12, -32, p), INK, 3)
    O(g, -wide + 1, -43, size * 0.55, size * 0.52, inner)
    O(g, wide - 3, -45, size * 0.55, size * 0.52, inner)
  }

  var HEADS = {
    cat: function (g, p) {
      P(g, [[-52, -17], [-64, -42, -64, -77, -51, -75], [-37, -71, -19, -51, -15, -39], []], fur(g, -56, -74, -27, -32, p), INK, 3)
      P(g, [[13, -43], [27, -61, 52, -80, 57, -68], [64, -53, 54, -27, 47, -20], []], fur(g, 32, -61, 61, -32, p), INK, 3)
      P(g, [[-50, -38], [-57, -50, -57, -65, -51, -64], [-43, -62, -34, -49, -34, -46], []], '#bf6b6f')
      P(g, [[32, -46], [46, -61, 52, -63, 53, -56], [55, -50, 48, -41, 48, -37], []], '#bf6b6f')
      skull(g, p)
      for (var i = 0; i < 3; i++) {
        var x = -12 + i * 11
        var y = -49 + Math.abs(i - 1) * 3
        P(g, [[x - 3, y], [x, y + 16, x + 4, y + 20], [x + 6, y + 14, x + 6, y], []], '#a8554d')
      }
      wideMuzzle(g, p)
    },
    rabbit: function (g, p) {
      P(g, [[-37, -38], [-58, -69, -71, -108, -48, -103], [-35, -105, -20, -79, -20, -48], []], fur(g, -57, -94, -20, -55, p), INK, 3)
      P(g, [[10, -43], [5, -81, 12, -116, 34, -103], [49, -93, 34, -62, 33, -36], []], fur(g, 14, -94, 39, -71, p), INK, 3)
      P(g, [[-44, -53], [-61, -82, -57, -94, -51, -93], [-43, -88, -36, -74, -37, -49], []], '#b8738a')
      P(g, [[19, -51], [19, -79, 24, -93, 30, -92], [38, -94, 26, -56, 19, -51], []], '#b8738a')
      skull(g, p)
      wideMuzzle(g, p)
    },
    bear: function (g, p) {
      roundEars(g, p, '#e0a27e', 22, 46)
      roundSkull(g, p)
      O(g, 0, 26, 36, 25, p.muzzle)
    },
    panda: function (g, p) {
      roundEars(g, p.limbs, '#8a6f85', 22, 47)
      roundSkull(g, p)
      P(g, [[-14, -8], [-16, -22, -34, -22, -41, -8], [-48, 8, -38, 19, -28, 17], [-16, 15, -12, 2, -14, -8], []], '#6b566c')
      P(g, [[12, -8], [14, -22, 32, -22, 39, -8], [46, 8, 36, 19, 26, 17], [14, 15, 10, 2, 12, -8], []], '#6b566c')
    },
    elephant: function (g, p) {
      P(g, [[-46, -30], [-70, -62, -110, -52, -109, -14], [-109, 24, -84, 46, -60, 34], [-48, 26, -44, 0, -46, -30], []], fur(g, -104, -50, -52, 40, p), INK, 3.2)
      P(g, [[-60, -22], [-76, -42, -98, -36, -97, -10], [-96, 14, -82, 28, -66, 22], [-58, 14, -58, -6, -60, -22], []], '#d99aa0')
      P(g, [[46, -32], [70, -64, 110, -54, 109, -16], [109, 22, 84, 44, 60, 32], [48, 24, 44, -2, 46, -32], []], fur(g, 52, -56, 108, 38, p), INK, 3.2)
      P(g, [[60, -24], [76, -44, 98, -38, 97, -12], [96, 12, 82, 26, 66, 20], [58, 12, 58, -8, 60, -24], []], '#cf8b95')
      roundSkull(g, p)
      P(g, [[-10, -53], [-12, -66, -2, -70], [-4, -62, 4, -58], [6, -68, 16, -68], [8, -60, 10, -53], []], p.shade, INK, 2)
    },
    frog: function (g, p) {
      O(g, -32, -44, 23, 23, fur(g, -48, -64, -16, -30, p), INK, 3.2)
      O(g, 30, -46, 23, 23, fur(g, 14, -66, 46, -30, p), INK, 3.2)
      P(g, [[-60, -14], [-52, -38, -28, -44, 0, -43], [28, -44, 54, -38, 62, -12], [72, 12, 62, 34, 44, 42],
        [28, 52, 8, 55, -12, 52], [-42, 50, -64, 38, -68, 14], [-69, 4, -64, -6, -60, -14], []], fur(g, -49, -50, 43, 52, p), INK, 3.2)
      P(g, [[-62, 16], [-40, 26, 38, 26, 62, 14], [58, 40, 26, 50, 0, 50], [-28, 51, -60, 40, -62, 16], []], p.muzzle)
      O(g, -46, -14, 5, 3.4, p.shade)
      O(g, 48, -18, 4, 3, p.shade)
      O(g, 40, -26, 2.6, 2, p.shade)
    },
    lion: function (g, p) {
      var mane = [[-20, -78]]
      for (var i = 0; i < 13; i++) {
        var a = -1.82 + (i + 1) * Math.PI * 2 / 13
        var b = a - Math.PI / 13
        mane.push([Math.cos(b) * 101, Math.sin(b) * 92 - 2, Math.cos(a) * 80, Math.sin(a) * 74 - 2])
      }
      mane[0] = [Math.cos(-1.82) * 80, Math.sin(-1.82) * 74 - 2]
      mane.push([])
      P(g, mane, paint.grad(g, -60, -80, 50, 70, [[0, '#d98a52'], [0.5, '#b45f44'], [1, '#814040']]), INK, 3.2)
      for (i = 0; i < 13; i++) {
        a = -1.6 + i * Math.PI * 2 / 13
        P(g, [[Math.cos(a) * 66, Math.sin(a) * 60], [Math.cos(a + 0.05) * 74, Math.sin(a + 0.05) * 68, Math.cos(a + 0.02) * 82, Math.sin(a + 0.02) * 75]], null, '#8c463f', 2)
      }
      roundEars(g, p, '#d98f6d', 17, 47)
      roundSkull(g, p)
      O(g, 0, 26, 38, 25, p.muzzle)
      P(g, [[-10, -54], [-16, -70, -4, -76], [-3, -66, 4, -64], [8, -74, 18, -72], [12, -62, 16, -52], []], '#b45f44', INK, 2.4)
    },
    raccoon: function (g, p) {
      P(g, [[-55, -20], [-68, -46, -60, -76, -44, -70], [-30, -64, -20, -52, -18, -42], []], fur(g, -56, -74, -27, -32, p), INK, 3)
      P(g, [[16, -44], [26, -58, 44, -74, 54, -66], [66, -54, 56, -30, 50, -20], []], fur(g, 32, -61, 61, -32, p), INK, 3)
      P(g, [[-50, -38], [-56, -50, -53, -62, -46, -59], [-38, -56, -32, -48, -31, -44], []], '#fff1dc')
      P(g, [[31, -45], [40, -56, 48, -60, 51, -54], [54, -48, 49, -40, 47, -36], []], '#fff1dc')
      skull(g, p)
      P(g, [[-60, -22], [-44, -30, -20, -26, -8, -14], [-6, -24, 4, -26, 6, -14], [20, -26, 44, -32, 61, -22], [58, -30, 44, -40, 24, -38],
        [8, -36, -10, -36, -20, -38], [-40, -40, -54, -34, -60, -22], []], '#fff1dc')
      wideMuzzle(g, p)
      P(g, [[-64, 2], [-52, -20, -18, -20, -9, -2], [-10, 14, -22, 20, -36, 18], [-52, 20, -62, 14, -64, 2], []], '#5a4a60')
      P(g, [[8, -2], [18, -20, 50, -22, 63, 0], [62, 14, 52, 20, 36, 18], [22, 20, 10, 14, 8, -2], []], '#5a4a60')
    }
  }

  function eyes(g, p, face) {
    var top = p.kind === 'frog'
    var ringed = p.kind === 'panda' || p.kind === 'raccoon'
    var left = top ? [-32, -46] : [-25, 0]
    var right = top ? [30, -48] : [23, 0]
    var line = ringed ? '#ffefd4' : DARK
    if (face === 'cheer') {
      P(g, [[left[0] - 11, left[1] + 5], [left[0] - 2, left[1] - 14, left[0] + 7, left[1] - 1]], null, line, 4)
      P(g, [[right[0] - 7, right[1] - 1], [right[0] + 2, right[1] - 14, right[0] + 10, right[1] + 3]], null, line, 4)
      return
    }
    if (face === 'blink') {
      P(g, [[left[0] - 9, left[1] - 1], [left[0], left[1] + 6, left[0] + 8, left[1]]], null, line, 3.7)
      P(g, [[right[0] - 8, right[1]], [right[0], right[1] + 6, right[0] + 9, right[1] - 1]], null, line, 3.7)
      return
    }
    var high = face === 'focus' ? 10 : face === 'oh' ? 13 : 12
    ;[left, right].forEach(function (eye, i) {
      if (ringed) O(g, eye[0], eye[1], 11.5, high + 3.4, '#fff6e4')
      if (top) O(g, eye[0], eye[1], 13.5, 14.5, '#fff6e4')
      O(g, eye[0], eye[1], 7.8, high, DARK)
      O(g, eye[0] + (i ? 2 : 3), eye[1] - 4, 2.6, 2.7, '#fff6d8')
      O(g, eye[0] - 2.6, eye[1] + 4.6, 1.3, 1.4, 'rgba(255,246,216,0.6)')
    })
    if (top) return
    var brow = p.kind === 'panda' || p.kind === 'raccoon' ? '#4b3a4e' : p.kind === 'elephant' ? '#50597a' : '#85454e'
    var lift = face === 'focus' ? -23 : face === 'oh' ? -33 : -28
    var inner = face === 'focus' ? 2 : face === 'oh' ? -5 : 0
    P(g, [[-35, -22], [-27, lift, -18, -21 + inner]], null, brow, 3.4)
    P(g, [[16, -21 + inner], [25, lift, 32, -22]], null, brow, 3.4)
  }

  function mouth(g, face, y, wide) {
    if (face === 'focus') {
      P(g, [[0, y - 4], [0, y + 4], [-8, y + 7, -14, y + 1]], null, INK, 2.4)
      P(g, [[0, y + 4], [7, y + 7, 12, y + 2]], null, INK, 2.4)
    } else if (face === 'oh') {
      O(g, 0, y + 10, 7, 8.5, DARK)
      O(g, 0, y + 14, 4, 3, '#ea8c86')
    } else if (face === 'blink') {
      P(g, [[-14, y + 2], [0, y + 14, 15, y]], null, INK, 2.8)
    } else {
      P(g, [[-wide, y], [0, y + 9, wide + 1, y - 2], [wide, y + 17, 7, y + 22, 0, y + 21], [-8, y + 21, -wide + 1, y + 16, -wide, y], []], DARK)
      P(g, [[-9, y + 14], [0, y + 10, 10, y + 14], [3, y + 24, -5, y + 20, -9, y + 14], []], '#ea8c86')
    }
  }

  function features(g, p, face) {
    var kind = p.kind
    O(g, -44, 21, 11, 5.4, 'rgba(226,122,112,0.72)')
    O(g, 41, 21, 10.5, 5.4, 'rgba(226,122,112,0.72)')
    eyes(g, p, face)
    if (kind === 'frog') {
      O(g, -6, 6, 1.9, 2.4, p.shade)
      O(g, 6, 6, 1.9, 2.4, p.shade)
      if (face === 'focus' || face === 'blink') P(g, [[-30, 20], [-10, 32, 12, 32, 31, 18]], null, INK, 3)
      else mouth(g, face, 20, face === 'oh' ? 10 : 24)
      return
    }
    if (kind === 'elephant') {
      if (face === 'smile' || face === 'cheer') P(g, [[8, 34], [22, 38, 28, 26], [32, 44, 14, 50, 8, 34], []], DARK)
      else P(g, [[14, 35], [23, 36, 27, 30]], null, INK, 2.6)
      P(g, [[-14, 6], [-10, -4, 10, -4, 13, 6], [15, 24, 12, 38, 2, 48], [-4, 58, -20, 60, -27, 50], [-31, 42, -22, 36, -17, 42],
        [-12, 44, -8, 38, -9, 30], [-11, 22, -13, 16, -14, 6], []], fur(g, -20, 0, 14, 50, p), INK, 2.7)
      for (var n = 0; n < 4; n++) P(g, [[-10 + n * 0.6, 12 + n * 8], [0, 15 + n * 8, 9 - n * 0.8, 11 + n * 8]], null, p.shade, 1.7)
      return
    }
    if (kind !== 'panda') {
      for (var i = 0; i < 3; i++) {
        O(g, -51 + i * 5, 14 + i % 2 * 4, 1.4, 1.3, '#a96a61')
        O(g, 49 - i * 5, 14 + i % 2 * 4, 1.4, 1.3, '#a96a61')
      }
    }
    var nose = kind === 'cat' || kind === 'rabbit' ? [9, '#6f3a50'] : [12, '#4b3140']
    P(g, [[-nose[0], 13], [-nose[0] + 2, 8, nose[0] - 1, 7, nose[0], 12], [nose[0], 17, 2, 21, 1, 21], [-4, 20, -nose[0], 17, -nose[0], 13], []], nose[1])
    O(g, -3, 11, 3, 1.4, 'rgba(255,240,220,0.5)')
    mouth(g, face, 25, 16)
    if (kind === 'cat' || kind === 'raccoon' || kind === 'lion') {
      P(g, [[-51, 24], [-65, 20, -74, 20]], null, '#7f5054', 1.6)
      P(g, [[-52, 29], [-67, 30, -74, 34]], null, '#7f5054', 1.6)
      P(g, [[47, 24], [59, 20, 70, 19]], null, '#7f5054', 1.6)
      P(g, [[48, 29], [65, 28, 69, 31]], null, '#7f5054', 1.6)
    }
  }

  // --- The clothes ---

  function leaves(g, colour, from, wide, count) {
    for (var i = 0; i < count; i++) {
      g.save()
      g.translate(from + (i % 6) * wide + Math.floor(i / 6) % 2 * 14, 13 + Math.floor(i / 6) * 26)
      g.rotate(i * 1.52)
      g.globalAlpha = 0.74
      P(g, [[-6, 10], [3, -3, 5, -10], [-4, -8, -9, -3, -4, 0], [7, 1, 8, 5, -6, 10], []], colour)
      O(g, 7, -1, 1.7, 1.7, colour)
      g.restore()
    }
  }

  // 150 by 160, with the middle of the shoulders at 75, 17. The sleeves go with the arms.
  function jacket(g, c) {
    g.translate(75, 17)
    P(g, [[-60, 78], [-56, 117, -44, 136, -23, 134], [-8, 131, -3, 125, 0, 122], [6, 136, 26, 138, 44, 129], [58, 119, 60, 102, 60, 83], []], '#4a3b57', INK, 3.4)
    P(g, [[-52, 100], [-48, 115, -43, 119], [-20, 122, 0, 116]], null, '#80667f', 2.3)
    var outline = [[-28, -6], [-40, -8, -56, -4, -61, 9], [-62, 24, -58, 40, -58, 48], [-61, 60, -65, 78, -63, 96], [-34, 109, 47, 107, 62, 95],
      [62, 76, 57, 58, 57, 47], [59, 34, 61, 20, 58, 8], [52, -4, 40, -8, 27, -6], [6, 11, -11, 11, -28, -6], []]
    P(g, outline, paint.grad(g, -50, -20, 62, 104, [[0, c.shirt], [0.5, c.shirt], [1, c.deep]]), INK, 3.4)
    g.save()
    P(g, outline)
    g.clip()
    leaves(g, c.print, -76, 30, 24)
    P(g, [[-62, 90], [-30, 104, 44, 102, 62, 88], [62, 100], [-64, 102], []], 'rgba(57,34,55,0.16)')
    g.restore()
    P(g, [[-26, -5], [-11, 2, 0, 12], [-17, 29], [-34, 14], [-26, -5], []], '#f6cd9d', INK, 2)
    P(g, [[26, -5], [13, 3, 0, 12], [20, 27], [38, 12], [26, -5], []], '#eab389', INK, 2)
    P(g, [[0, 15], [-3, 70, 1, 100]], null, INK, 2.4)
    for (var i = 0; i < 3; i++) O(g, 6, 37 + i * 21, 2.6, 2.6, '#ffe3a8')
    P(g, [[23, 52], [47, 48], [45, 69], [33, 76, 24, 70], []], c.shirt, INK, 1.7)
  }

  // 56 by 58, with the shoulder at 28, 16, and the arm goes down from there.
  function sleeve(g, c) {
    g.translate(28, 16)
    var outline = [[-17, 2], [-18, -12, 18, -12, 17, 2], [20, 14, 22, 26, 22, 33], [12, 39, -12, 39, -22, 33], [-22, 24, -20, 12, -17, 2], []]
    P(g, outline, paint.grad(g, -20, 0, 22, 14, [[0, c.shirt], [0.55, c.shirt], [1, c.deep]]), INK, 3)
    g.save()
    P(g, outline)
    g.clip()
    g.translate(0, -8)
    leaves(g, c.print, -20, 24, 9)
    g.restore()
    P(g, [[-20, 27], [-8, 33, 9, 33, 20, 27]], null, 'rgba(57,34,55,0.4)', 1.5)
  }

  // 48 by 40, the wrist at 24, 12.
  function hand(g, p) {
    g.translate(24, 14)
    P(g, [[-16, 5], [-17, -6, -10, -11, -2, -10], [7, -12, 16, -6, 16, 5], [17, 17, -17, 17, -16, 5], []], fur(g, -12, -14, 17, 17, p), INK, 2.7)
    P(g, [[-6, 12], [-6, 7, -7, 5]], null, p.shade, 1.8)
    P(g, [[4, 12], [5, 8, 4, 5]], null, p.shade, 1.8)
  }
  // 60 by 40, the ankle at 30, 14.
  function foot(g, p) {
    g.translate(30, 16)
    P(g, [[-22, 5], [-24, -6, -12, -12, -2, -11], [9, -13, 23, -6, 23, 5], [25, 16, -24, 16, -22, 5], []], fur(g, -14, -14, 19, 17, p), INK, 2.7)
    P(g, [[-8, 11], [-8, 7, -9, 5]], null, p.shade, 1.8)
    P(g, [[7, 11], [8, 7, 7, 5]], null, p.shade, 1.8)
  }

  // 184 by 134, with where it begins at 162, 82.
  function tail(g, p) {
    g.translate(162, 82)
    var kind = p.kind
    if (kind === 'frog') return
    if (kind === 'rabbit' || kind === 'bear' || kind === 'panda') {
      O(g, -56, 0, kind === 'rabbit' ? 23 : 15, kind === 'rabbit' ? 18 : 13, p.light, INK, 2.8)
      return
    }
    if (kind === 'elephant' || kind === 'lion') {
      P(g, [[-38, 2], [-80, 26, -112, 4, -102, -34]], null, INK, 11)
      P(g, [[-38, 2], [-80, 26, -112, 4, -102, -34]], null, p.fur, 6)
      P(g, [[-108, -30], [-122, -46, -108, -62, -98, -68], [-88, -56, -86, -40, -96, -30], []], kind === 'lion' ? '#b45f44' : p.shade, INK, 2.7)
      return
    }
    var fat = kind === 'raccoon' ? 5 : 0
    P(g, [[-39, 5], [-112, 49 + fat, -156 + fat, -12, -126, -51 - fat], [-111, -64 - fat, -98 + fat, -48, -107 + fat, -36], [-132 + fat * 2, 2 - fat, -74, 5 - fat, -47, -18], []],
      fur(g, -124, -54, -43, 25, p), INK, 3)
    var stripe = kind === 'raccoon' ? '#5a4a60' : '#a65a53'
    P(g, [[-130, -43], [-122, -40, -111, -31], [-108, -36], [-121, -49, -126, -50], []], stripe)
    P(g, [[-137, -22], [-125, -23, -116, -13], [-114, -6], [-125, -12, -139, -10], []], stripe)
    P(g, [[-132, -1], [-121, -2, -113, -6], [-108, -3], [-118, 5, -127, 8], []], stripe)
    if (fat) P(g, [[-98, 25], [-96, 14, -94, 2], [-84, 0], [-84, 12, -86, 24], []], stripe)
  }

  function stool(g) { // 132 by 90, the middle of its seat at 66, 16
    g.translate(66, 16)
    P(g, [[-29, 0], [-47, 66], [-61, 66], [-46, 0], []], '#a86f53', INK, 3)
    P(g, [[29, 0], [47, 66], [60, 66], [46, 0], []], '#845750', INK, 3)
    P(g, [[-42, 35], [42, 31]], null, INK, 8)
    P(g, [[-42, 34], [42, 30]], null, '#bb825a', 4.4)
    O(g, 0, 4, 56, 13, '#a86f53', INK, 2.8)
    O(g, 0, 0, 56, 10, '#e7b278', INK, 2.4)
  }

  // --- One of them ---

  var kept = {}
  var seatStool = null

  function forget() {
    kept = {}
    seatStool = null
  }

  // Each part of one animal: how wide and high its picture is, and who paints it.
  var FACES = ['smile', 'focus', 'cheer', 'blink', 'oh']
  var PARTS = {
    head: [232, 236, function (g, own) {
      g.translate(HEAD_X, HEAD_Y)
      HEADS[own.fur.kind](g, own.fur)
      paint.flower(g, 47, own.fur.kind === 'frog' ? -26 : -40, 0.7, 0.32, own.fur.bloom)
    }],
    jacket: [150, 160, function (g, own) { jacket(g, own.shirt) }],
    sleeve: [56, 58, function (g, own) { sleeve(g, own.shirt) }],
    hand: [48, 40, function (g, own) { hand(g, own.fur.limbs || own.fur) }],
    foot: [60, 40, function (g, own) { foot(g, own.fur.limbs || own.fur) }],
    tail: [184, 134, function (g, own) { if (own.fur.kind !== 'frog') tail(g, own.fur) }]
  }
  FACES.forEach(function (face) {
    PARTS[face] = [232, 236, function (g, own) { g.translate(HEAD_X, HEAD_Y); features(g, own.fur, face) }]
  })
  var ORDER = Object.keys(PARTS)
  function part(own, name) {
    var how = PARTS[name]
    if (!own.parts[name]) own.parts[name] = paint.layer(how[0], how[1], function (g) { how[2](g, own) }, FINE)
    return own.parts[name]
  }

  function halfway(a, b) { return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }
  function normal(a, b) {
    var x = b[0] - a[0]
    var y = b[1] - a[1]
    var far = Math.sqrt(x * x + y * y) || 1
    return [-y / far, x / far]
  }
  function off(a, n, by) { return [a[0] + n[0] * by, a[1] + n[1] * by] }

  // One closed line goes round the whole limb, through its bend.
  function limb(g, a, b, c, wa, wb, wc, colour, light, lit) {
    var n1 = normal(a, b)
    var n2 = normal(b, c)
    var nx = n1[0] + n2[0]
    var ny = n1[1] + n2[1]
    var d = Math.sqrt(nx * nx + ny * ny)
    var n = d > 0.22 ? [nx / d, ny / d] : n1
    var ar = off(a, n1, wa), br = off(b, n, wb), cr = off(c, n2, wc)
    var al = off(a, n1, -wa), bl = off(b, n, -wb), cl = off(c, n2, -wc)
    var r = halfway(br, cr), l = halfway(bl, cl)
    g.beginPath()
    g.moveTo(ar[0], ar[1])
    g.quadraticCurveTo(br[0], br[1], r[0], r[1])
    g.lineTo(cr[0], cr[1])
    g.lineTo(cl[0], cl[1])
    g.lineTo(l[0], l[1])
    g.quadraticCurveTo(bl[0], bl[1], al[0], al[1])
    g.closePath()
    g.fillStyle = colour
    g.fill()
    g.strokeStyle = INK
    g.lineWidth = 2.8
    g.stroke()
    // Light falls from the sun, at the top right.
    var side = n1[0] > 0 ? 1 : -1
    var from = off(a, n1, wa * 0.5 * side), over = off(b, n, wb * 0.52 * side), to = off(halfway(b, c), n2, wc * 0.24 * side)
    g.beginPath()
    g.moveTo(from[0], from[1])
    g.quadraticCurveTo(over[0], over[1], to[0], to[1])
    g.strokeStyle = light
    g.lineWidth = lit
    g.stroke()
  }

  function put(g, picture, x, y, turn, ox, oy, wide, high, sx, sy) {
    g.save()
    g.translate(x, y)
    if (turn) g.rotate(turn)
    if (sx !== undefined) g.scale(sx, sy)
    g.drawImage(picture, -ox, -oy, wide, high)
    g.restore()
  }

  function paws(g, own, limbs, p) {
    for (var i = 0; i < 2; i++) {
      limb(g, p[7 + i], p[9 + i], p[11 + i], 16, 13, 9, own.limbFill, limbs.light, 2)
      put(g, part(own, 'foot'), p[11 + i][0], p[11 + i][1], (i ? 1 : -1) * 0.12, 30, 16, 60, 40)
    }
  }

  function arm(g, own, limbs, p, i) {
    var a = p[1 + i], b = p[3 + i], c = p[5 + i]
    limb(g, a, b, c, 14, 12.5, 9, own.limbFill, limbs.light, 2)
    put(g, part(own, 'hand'), c[0], c[1], Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.PI / 2, 24, 14, 48, 40)
    var far = Math.sqrt(Math.pow(b[0] - a[0], 2) + Math.pow(b[1] - a[1], 2))
    put(g, part(own, 'sleeve'), a[0], a[1], Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.PI / 2,
      28, 16, 56, 58, 1, clamp(far / 54, 0.62, 1.05))
  }

  // A hand as high as the chin is in front of the head, for all of them: people's hands are, and what it holds is too. Lower
  // down the head comes last, because its cheeks and a mane lie over the shoulders.
  var CHIN = 70 // Under the middle of the head, with half a hand.
  function isInFront(p, i) { return p[5 + i][1] < p[0][1] + CHIN }

  function draw(own, g, p, how) {
    var limbs = own.fur.limbs || own.fur
    var s = halfway(p[1], p[2]), h = halfway(p[7], p[8])
    var turn = Math.atan2(s[0] - h[0], h[1] - s[1])
    var span = clamp(Math.abs(p[2][0] - p[1][0]) / 105, 0.62, 1.12)
    var tall = clamp(Math.sqrt(Math.pow(s[0] - h[0], 2) + Math.pow(s[1] - h[1], 2)) / 89, 0.62, 1.17)
    var at = how.at || 0
    if (!own.limbFill) own.limbFill = paint.grad(g, -40, -230, 60, 0, [[0, limbs.light], [0.45, limbs.fur], [1, limbs.shade]])
    if (own.fur.kind !== 'frog') put(g, part(own, 'tail'), h[0], h[1], Math.sin(at / 250) * 0.09, 162, 82, 184, 134)
    if (how.seat) {
      if (!seatStool) seatStool = paint.layer(132, 90, stool, FINE)
      g.drawImage(seatStool, h[0] - 66, h[1] + 11, 132, 90)
    }
    paws(g, own, limbs, p)
    put(g, part(own, 'jacket'), s[0], s[1], turn, 75, 17, 150, 160, span, tall)
    // The arm that throws comes last, in front of everything.
    var last = how.front === 0 ? 0 : 1
    var over = [isInFront(p, 0), isInFront(p, 1)]
    if (!over[1 - last]) arm(g, own, limbs, p, 1 - last)
    if (!over[last]) arm(g, own, limbs, p, last)
    var face = how.face || 'smile'
    // Everybody blinks, each at their own time.
    if ((face === 'smile' || face === 'focus') && at && (at + own.slot * 700) % 3700 < 130) face = 'blink'
    var look = how.look || 0
    g.save()
    g.translate(p[0][0], p[0][1])
    g.rotate(turn * 0.7 + look * 0.1)
    g.drawImage(part(own, 'head'), -HEAD_X, -HEAD_Y, 232, 236)
    g.drawImage(part(own, face), -HEAD_X + look * 6, -HEAD_Y, 232, 236)
    g.restore()
    if (over[1 - last]) arm(g, own, limbs, p, 1 - last)
    if (over[last]) arm(g, own, limbs, p, last)
  }

  function figure(slot) {
    var i = Math.abs(Math.floor(slot) || 0) % 8
    if (!kept[i]) {
      var own = { slot: i, fur: ANIMALS[i], shirt: SHIRTS[i], parts: {}, limbFill: null }
      kept[i] = {
        shirt: SHIRTS[i].shirt,
        print: SHIRTS[i].print,
        kind: ANIMALS[i].kind,
        draw: function (g, pose, how) { if (pose) draw(own, g, pose, how || {}) },
        head: function (g, x, y, size, face) {
          var by = size / (own.fur.kind === 'elephant' || own.fur.kind === 'lion' ? 190 : 150)
          g.drawImage(part(own, 'head'), x - HEAD_X * by, y - (HEAD_Y - 18) * by, 232 * by, 236 * by)
          g.drawImage(part(own, face || 'smile'), x - HEAD_X * by, y - (HEAD_Y - 18) * by, 232 * by, 236 * by)
        },
        // Paints what it needs before it's needed, one part at a time. True once it's all there.
        warm: function () {
          for (var n = 0; n < ORDER.length; n++) if (!own.parts[ORDER[n]]) { part(own, ORDER[n]); return false }
          return true
        }
      }
    }
    return kept[i]
  }

  // For stage.js, with each picture: one more part of somebody who's going to play. True when nothing is left to paint.
  function warmFigures() {
    for (var i in kept) if (!kept[i].warm()) return false
    return true
  }

  // --- Made-up poses ---

  var poses = {
    stand: [[0, -238], [-52, -181], [52, -181], [-76, -133], [76, -132], [-84, -90], [88, -86], [-28, -94], [27, -94], [-33, -51], [38, -51], [-38, -13], [45, -13]],
    hold: [[1, -239], [-49, -182], [48, -183], [-74, -132], [70, -135], [-56, -111], [85, -104], [-26, -93], [27, -93], [-35, -52], [45, -52], [-43, -13], [52, -13]],
    wind: [[-23, -221], [-74, -169], [25, -172], [-115, -129], [53, -145], [-152, -118], [81, -157], [-25, -84], [28, -86], [-59, -55], [48, -47], [-66, -13], [66, -13]],
    fling: [[58, -218], [15, -166], [62, -171], [64, -128], [98, -140], [106, -148], [136, -124], [-33, -86], [20, -89], [-62, -42], [65, -50], [-103, -13], [97, -13]],
    cheer: [[0, -242], [-52, -187], [52, -187], [-78, -232], [80, -229], [-88, -274], [92, -270], [-27, -94], [27, -94], [-33, -51], [38, -51], [-38, -13], [45, -13]],
    lean: [[30, -234], [-26, -180], [74, -186], [-58, -146], [108, -154], [-84, -132], [132, -122], [-33, -94], [23, -95], [-42, -52], [35, -53], [-56, -13], [52, -13]],
    clap: [[2, -236], [-52, -181], [52, -181], [-70, -134], [70, -134], [-13, -146], [15, -147], [-28, -94], [27, -94], [-33, -51], [38, -51], [-38, -13], [45, -13]],
    sit: [[4, -236], [-49, -181], [50, -182], [-74, -134], [76, -135], [-46, -112], [52, -112], [-26, -97], [24, -95], [-50, -62], [51, -62], [-54, -13], [56, -13]]
  }
  function between(a, b, t) {
    return a.map(function (p, i) { return [mix(p[0], b[i][0], t), mix(p[1], b[i][1], t)] })
  }
  function swapped(p) {
    function at(i) { return [-p[i][0], p[i][1]] }
    return [at(0), at(2), at(1), at(4), at(3), at(6), at(5), at(8), at(7), at(10), at(9), at(12), at(11)]
  }

  // --- The camera's joints become a pose ---

  // A person's limbs in the stage's pixels, and the same ones of a figure.
  var TORSO = 125
  var UPPER = 72, FORE = 62, LEG = 95
  var REST = { upper: 54, fore: 45, thigh: 43, shin: 39, torso: 87 }
  var GONE_MS = 500 // So long without a joint, and it goes back to where it hangs by itself.
  var AWAY_MS = 700
  var FADE_MS = 220 // Nobody disappears from one picture to the next, and nobody pops up either.
  var SURE = 40 // Pictures, more or less two thirds of a second: a deep throw isn't sitting down.
  var OTHER = [0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11] // The same joint of the other side.

  // What moves: a direction and a length each, so a limb that swings through never gets thin.
  // `angle` is the direction it's shown in: no arm turns quicker than this, however wrong a look was.
  var QUICKEST = 21 // Radians in a second. The quickest real throw has about 14.
  function spring() { return { x: 0, y: 0, vx: 0, vy: 0, long: 0, vl: 0, angle: 0, isNew: true } }
  function towards(from, speed, to, time, dt) {
    var omega = 2 / time
    var x = omega * dt
    var fall = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x)
    var change = from - to
    var temp = (speed + omega * change) * dt
    return [to + (change + temp) * fall, (speed - omega * temp) * fall]
  }
  function move(s, x, y, time, dt) {
    var long = Math.sqrt(x * x + y * y)
    if (s.isNew) {
      s.x = x
      s.y = y
      s.long = long
      s.vx = s.vy = s.vl = 0
      s.angle = Math.atan2(y, x)
      s.isNew = false
      return
    }
    var a = towards(s.x, s.vx, x, time, dt)
    var b = towards(s.y, s.vy, y, time, dt)
    var c = towards(s.long, s.vl, long, time, dt)
    s.x = a[0]; s.vx = a[1]
    s.y = b[0]; s.vy = b[1]
    s.long = c[0]; s.vl = c[1]
    if (Math.abs(s.x) + Math.abs(s.y) > 1) {
      var turn = Math.atan2(s.y, s.x) - s.angle
      turn -= Math.round(turn / (Math.PI * 2)) * Math.PI * 2
      s.angle += clamp(turn, -QUICKEST * dt, QUICKEST * dt)
    }
  }
  function tip(s, from) {
    return [from[0] + Math.cos(s.angle) * s.long, from[1] + Math.sin(s.angle) * s.long]
  }

  function isPoint(p) { return Boolean(p) && isFinite(p[0]) && isFinite(p[1]) && Math.abs(p[0]) < 5000 && Math.abs(p[1]) < 5000 }

  // Bends an arm so that the hand gets where it should, as far as it's long enough.
  function bend(x, y, upper, fore, way) {
    var far = Math.sqrt(x * x + y * y) || 0.001
    var most = upper + fore
    if (far > most) {
      var by = Math.min(far / most, 1.04)
      upper *= by
      fore *= by
      x *= (upper + fore) / far
      y *= (upper + fore) / far
      far = upper + fore
    }
    var least = Math.abs(upper - fore) + 1
    if (far < least) far = least
    var cos = clamp((upper * upper + far * far - fore * fore) / (2 * upper * far), -1, 1)
    var angle = Math.atan2(y, x) + way * Math.acos(cos)
    var elbow = [Math.cos(angle) * upper, Math.sin(angle) * upper]
    return [elbow, [x - elbow[0], y - elbow[1]]]
  }

  function follower() {
    var body = { turn: spring(), span: spring(), head: spring(), root: spring() }
    var arms = [{ upper: spring(), fore: spring(), way: 1, at: -Infinity }, { upper: spring(), fore: spring(), way: -1, at: -Infinity }]
    var legs = [{ thigh: spring(), shin: spring() }, { thigh: spring(), shin: spring() }]
    var last = null // The joints of the look before, to know when a new one has come.
    var changedAt = 0
    var gap = 66 // How long it usually is between two looks.
    var paintedAt = 0
    var hereAt = -Infinity
    var legsAt = -Infinity
    var seatVotes = 0
    var good = [] // The last good place of each joint, for a short while.
    var goodAt = []
    var percent = 6
    var isBack = false
    var self = { pose: null, sits: false, here: 0, seenAt: -Infinity }

    function reset() {
      [body.turn, body.span, body.head, body.root, arms[0].upper, arms[0].fore, arms[1].upper, arms[1].fore,
        legs[0].thigh, legs[0].shin, legs[1].thigh, legs[1].shin].forEach(function (s) { s.isNew = true })
      last = null
      good = []
      goodAt = []
      isBack = false
      gap = 66
      legsAt = -Infinity
      seatVotes = 0
      self.pose = null
      self.sits = false
      self.here = 0
    }

    function see(points, at, onePercent) {
      percent = onePercent > 0 ? clamp(onePercent, 2, 14) : 6
      var dt = clamp((at - paintedAt) / 1000, 0.001, 0.1)
      paintedAt = at
      // One shoulder is enough, with something else that says it's somebody.
      var has = points && points.length >= 13 && (isPoint(points[1]) || isPoint(points[2])) &&
        points.filter(isPoint).length >= 3
      if (!has) {
        if (at - hereAt > AWAY_MS) reset()
        else self.here = Math.min(self.here, clamp((AWAY_MS - at + hereAt) / FADE_MS, 0, 1))
        return self.pose
      }
      if (at - hereAt > AWAY_MS) reset()
      hereAt = self.seenAt = at
      self.here = clamp(self.here + dt * 1000 / FADE_MS, 0, 1)
      var sum = 0
      for (var i = 0; i < 13; i++) {
        if (isPoint(points[i])) {
          sum += points[i][0] * (i + 1) + points[i][1] * (i + 3.1)
          var to = isBack ? OTHER[i] : i
          good[to] = calmed(good[to], points[i], dt)
          goodAt[to] = at
        }
      }
      for (i = 0; i < 13; i++) if (good[i] && at - goodAt[i] > GONE_MS) good[i] = null
      // Whoever turns their back has their left on the other side. The figure keeps looking at us, so there they change places.
      if (good[1] && good[2]) {
        if (good[2][0] - good[1][0] < -14) {
          isBack = !isBack
          good = OTHER.map(function (i) { return good[i] })
          goodAt = OTHER.map(function (i) { return goodAt[i] })
        }
      }
      if (last === null || Math.abs(sum - last) > 0.05) {
        if (last !== null && at - changedAt < 400) gap = mix(gap, clamp(at - changedAt, 16, 200), 0.25)
        last = sum
        changedAt = at
      }
      var time = clamp(gap * 0.00062, 0.03, 0.11)
      shape(time, dt, at)
      return self.pose
    }

    // The camera speaks in whole percents of its picture, 6 to 10 of these pixels, and changes its mind about the last one all
    // the time. So what moves by less than two comes slowly, or somebody who stands still would tremble. The rest comes at once.
    function calmed(was, p, dt) {
      if (!was) return [p[0], p[1]]
      var x = p[0] - was[0], y = p[1] - was[1]
      var by = clamp((Math.sqrt(x * x + y * y) / percent - 2.2) / 2.2, 0, 1)
      by = Math.max(by, 1 - Math.exp(-dt / 0.16))
      return [was[0] + x * by, was[1] + y * by]
    }

    function shape(time, dt, at) {
      var l = good[1] || [good[2][0] - 92, good[2][1]]
      var r = good[2] || [good[1][0] + 92, good[1][1]]
      var mid = halfway(l, r)
      var hips = good[7] && good[8] ? halfway(good[7], good[8]) : good[7] ? [good[7][0] + 26, good[7][1]] : good[8] ? [good[8][0] - 26, good[8][1]] : null
      var torso = hips ? Math.sqrt(Math.pow(mid[0] - hips[0], 2) + Math.pow(mid[1] - hips[1], 2)) : TORSO
      var lean = hips && hips[1] > mid[1] + 20 ? clamp(Math.atan2(mid[0] - hips[0], hips[1] - mid[1]), -0.62, 0.62) : 0
      var tilt = clamp((r[1] - l[1]) / 92, -0.5, 0.5)
      var slow = Math.max(time, 0.07)
      // A turned body is narrower, and never thin. Whoever turns their back keeps their left on the left.
      move(body.span, clamp((r[0] - l[0]) / 92, 0.66, 1.08), clamp(torso / TORSO, 0.7, 1.05), slow, dt)
      move(body.turn, lean, tilt, slow, dt)
      move(body.root, clamp((mid[0] - 480) * 0.42, -46, 46), clamp((mid[1] - 205) * 0.4, 0, 42), slow, dt)
      var nose = good[0]
      move(body.head, nose ? clamp((nose[0] - mid[0]) / 62, -0.75, 0.75) : lean * 0.6, nose ? clamp((mid[1] - nose[1]) / 60, 0.62, 1.12) : 1, slow, dt)

      sit(hips, mid, at)
      legsOf(hips, torso, time, dt)

      // From the floor up.
      var angle = body.turn.x
      var down = body.root.y
      var ankles = -13
      var hipY = self.sits ? -95 : ankles - clamp((legs[0].thigh.y + legs[0].shin.y + legs[1].thigh.y + legs[1].shin.y) / 2, 44, 84)
      if (!self.sits) hipY = Math.max(hipY, -97)
      var hipX = body.root.x * 0.6
      var hl = [hipX - 27, hipY], hr = [hipX + 27, hipY]
      var high = REST.torso * clamp(body.span.y, 0.7, 1.05)
      var top = [hipX + Math.sin(angle) * high, hipY - Math.cos(angle) * high + (self.sits ? down * 0.3 : 0)]
      var half = 50 * body.span.x
      var slope = body.turn.y * 26
      var sl = [top[0] - half * Math.cos(angle), top[1] - half * Math.sin(angle) - slope]
      var sr = [top[0] + half * Math.cos(angle), top[1] + half * Math.sin(angle) + slope]
      var head = [top[0] + Math.sin(angle) * 40 + body.head.x * 26, top[1] - 56 * body.head.y]
      var hands = [armOf(0, l, mid, sl, top, time, dt), armOf(1, r, mid, sr, top, time, dt)]
      var feet = [legOf(0, hl, ankles), legOf(1, hr, ankles)]
      self.pose = [head, sl, sr, hands[0][0], hands[1][0], hands[0][1], hands[1][1], hl, hr, feet[0][0], feet[1][0], feet[0][1], feet[1][1]]
      self.look = clamp(body.head.x * 1.6 - body.turn.x * 0.4, -1, 1)
    }

    // On a chair, or only half in the picture: both sit on a stool here. It takes a moment to believe it.
    function sit(hips, mid, at) {
      for (var i = 0; i < 2; i++) {
        // Feet without knees: they're on the way.
        if (!good[9 + i] && good[7 + i] && good[11 + i]) { good[9 + i] = halfway(good[7 + i], good[11 + i]); goodAt[9 + i] = -Infinity }
      }
      var isGuess = !(goodAt[9] > 0 || goodAt[10] > 0)
      var knees = [good[9], good[10]].filter(Boolean)
      var vote = 0
      if (knees.length > 0) {
        legsAt = at
        if (hips && !isGuess) {
          // The lower one: in a lunge one knee is up and the other isn't.
          var drop = Math.max.apply(null, knees.map(function (knee) { return knee[1] - hips[1] }))
          vote = drop < 0.42 * Math.max(60, hips[1] - mid[1]) ? 1 : drop > 0.52 * Math.max(60, hips[1] - mid[1]) ? -1 : 0
        } else vote = -1
      } else if (at - legsAt > GONE_MS) vote = 1
      seatVotes = clamp(seatVotes + vote, -SURE, SURE)
      if (self.pose === null) self.sits = vote > 0
      else if (seatVotes >= SURE) self.sits = true
      else if (seatVotes <= -SURE) self.sits = false
    }

    function legsOf(hips, torso, time, dt) {
      for (var i = 0; i < 2; i++) {
        var way = i ? 1 : -1
        var hip = good[7 + i], knee = good[9 + i], ankle = good[11 + i]
        var thigh = [way * 6, REST.thigh], shin = [way * 5, REST.shin]
        if (self.sits) {
          thigh = [way * 23, 33]
          shin = [way * 4, 49]
        } else {
          if (hip && knee) thigh = [clamp((knee[0] - hip[0]) / LEG * 62, -52, 52), clamp((knee[1] - hip[1]) / LEG * REST.thigh, 12, 46)]
          if (knee && ankle) shin = [clamp((ankle[0] - knee[0]) / LEG * 56, -44, 44), clamp((ankle[1] - knee[1]) / LEG * REST.shin, 14, 42)]
          else if (hip && knee) shin = [thigh[0] * 0.4, REST.shin]
        }
        move(legs[i].thigh, thigh[0], thigh[1], Math.max(time, 0.05), dt)
        move(legs[i].shin, shin[0], shin[1], Math.max(time, 0.05), dt)
      }
    }

    // A foot is on the floor, or as high over it as the other one shows.
    function legOf(i, hip, floor) {
      var knee = tip(legs[i].thigh, hip)
      var ankle = tip(legs[i].shin, knee)
      var other = legs[1 - i]
      var longest = Math.max(legs[i].thigh.y + legs[i].shin.y, other.thigh.y + other.shin.y)
      var lift = self.sits ? 0 : clamp(longest - (legs[i].thigh.y + legs[i].shin.y) - 7, 0, 40)
      var by = floor - lift - ankle[1]
      return [[knee[0], knee[1] + by * 0.5], [ankle[0], ankle[1] + by]]
    }

    function armOf(i, shoulder, mid, from, top, time, dt) {
      var way = i ? 1 : -1
      var own = arms[i]
      var isThere = Boolean(good[1 + i])
      var elbow = isThere ? good[3 + i] : null
      var palm = good[5 + i]
      var x, y, upper = REST.upper, fore = REST.fore
      if (palm) {
        // Where the hand is from the middle of the chest, so two hands that meet still meet.
        x = top[0] + (palm[0] - mid[0]) * 0.86 - from[0]
        y = top[1] + (palm[1] - mid[1]) * 0.74 - from[1]
        // These heads are large. A raised hand goes past the ears, but two hands that meet over a head still meet.
        var beside = (from[0] + x - top[0]) * way
        var raised = clamp((mid[1] - palm[1]) / 60, 0, 1) * clamp((beside - 14) / 36, 0, 1)
        x += way * raised * Math.max(0, 94 - beside)
        if (elbow) {
          upper *= clamp(Math.sqrt(Math.pow(elbow[0] - shoulder[0], 2) + Math.pow(elbow[1] - shoulder[1], 2)) / UPPER, 0.6, 1.04)
          fore *= clamp(Math.sqrt(Math.pow(palm[0] - elbow[0], 2) + Math.pow(palm[1] - elbow[1], 2)) / FORE, 0.6, 1.04)
          var side = (palm[0] - shoulder[0]) * (elbow[1] - shoulder[1]) - (palm[1] - shoulder[1]) * (elbow[0] - shoulder[0])
          var far = Math.sqrt(Math.pow(palm[0] - shoulder[0], 2) + Math.pow(palm[1] - shoulder[1], 2)) || 1
          if (Math.abs(side) / far > 7) own.way = side > 0 ? 1 : -1
        }
      } else if (elbow) {
        // The hand is hidden: it hangs from the elbow, a little further the same way.
        var ex = (elbow[0] - shoulder[0]) / UPPER
        var ey = (elbow[1] - shoulder[1]) / UPPER
        var d = Math.max(0.6, Math.sqrt(ex * ex + ey * ey))
        ex /= d
        ey /= d
        x = ex * REST.upper + (ex * 0.6 + way * 0.1) * REST.fore
        y = ey * REST.upper + (ey * 0.6 + 0.4) * REST.fore
      } else {
        x = way * 30
        y = 86
        own.way = i ? -1 : 1
      }
      var bent = bend(x, y, upper, fore, own.way)
      move(own.upper, bent[0][0], bent[0][1], time, dt)
      move(own.fore, bent[1][0], bent[1][1], time, dt)
      var b = tip(own.upper, from)
      return [b, tip(own.fore, b)]
    }

    self.see = see
    self.forget = reset
    return self
  }

  story.figure = figure
  story.follower = follower
  story.isInFront = isInFront
  story.forgetFigures = forget
  story.warmFigures = warmFigures
  story.poses = poses
  story.between = between
  story.swapped = swapped
}(typeof window !== 'undefined' ? window : this))
