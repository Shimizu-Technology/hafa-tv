/* Hafa TV — p27.3 Trial B: Coconut Bowling (Soft Rounded Toy World)
 * Pure 2D canvas, ES5-compatible, zero runtime libraries.
 * All 3D-shaded toy parts and diorama backdrops are pre-rendered and composited live.
 */
(function (root) {
  'use strict';

  var W = 1280;
  var H = 720;
  var CLIP_LEN = 10.5; // seconds (315 frames at 30 fps)

  // --- Query params ---
  function getQuery() {
    var out = {};
    var qs = (root.location && root.location.search) ? root.location.search.slice(1) : '';
    if (!qs) return out;
    var parts = qs.split('&');
    for (var i = 0; i < parts.length; i++) {
      var kv = parts[i].split('=');
      if (kv[0]) out[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || '1');
    }
    return out;
  }

  var Q = getQuery();
  if (Q.capture === '1') {
    document.body.className = 'capture';
  }

  // --- Math & Easing ---
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function invLerp(a, b, v) { return clamp((v - a) / (b - a), 0, 1); }
  function smoothstep(t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); }
  function easeOutCubic(t) { t = clamp(t, 0, 1); return 1 - Math.pow(1 - t, 3); }
  function easeInOutCubic(t) { t = clamp(t, 0, 1); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function easeOutBack(t) {
    t = clamp(t, 0, 1);
    var c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  }
  function easeOutElastic(t) {
    t = clamp(t, 0, 1);
    if (t === 0 || t === 1) return t;
    return Math.pow(2, -9 * t) * Math.sin((t * 10 - 0.75) * (2 * Math.PI / 3)) + 1;
  }

  // --- Calibrated Pinhole Perspective Projection matched pixel-for-pixel to bg-lane.webp ---
  // Vanishing point: (814.5, 178), foul line z=0 at y=656 (cx=852, halfW=242), backstop z=11.4 at y=338 (cx=827, halfW=81).
  function projectLane(x, z) {
    var s = 1 / (1 + z * 0.17436);
    var cx = 814.5 + 37.5 * s;
    var px = cx + (x / 1.85) * 242 * s;
    var py = 178 + 478 * s;
    return [px, py, s];
  }

  // --- Asset Loading ---
  var ASSET_LIST = {
    bgLane: './assets/bg-lane.webp',
    bgResults: './assets/bg-results.webp',
    lei: './assets/char_lei.png',
    stool: './assets/prop_stool.png',
    coconut: './assets/prop_coconut_strip.png',
    pin: './assets/prop_pin_strip.png',
    octoIdle: './assets/prop_octopus_idle.png',
    octoWatch: './assets/prop_octopus_watch.png',
    octoCheer: './assets/prop_octopus_cheer.png',
    trophy: './assets/prop_trophy.png',
    podium1: './assets/prop_podium_1.png',
    podium2: './assets/prop_podium_2.png'
  };

  var CHAR_NAMES = ['coral', 'lagoon'];
  var CHAR_PARTS = [
    'head_happy', 'head_aim', 'head_cheer', 'head_oops',
    'torso', 'upper_arm', 'forearm', 'thigh', 'shin', 'hand', 'foot'
  ];
  for (var ci = 0; ci < CHAR_NAMES.length; ci++) {
    for (var pi = 0; pi < CHAR_PARTS.length; pi++) {
      var key = CHAR_NAMES[ci] + '_' + CHAR_PARTS[pi];
      ASSET_LIST[key] = './assets/char_' + key + '.png';
    }
  }

  var IMG = {};
  function loadAssets(done) {
    var keys = Object.keys(ASSET_LIST);
    var left = keys.length;
    function one() {
      left -= 1;
      if (left <= 0) done();
    }
    for (var i = 0; i < keys.length; i++) {
      (function (k) {
        var im = new Image();
        im.onload = one;
        im.onerror = one;
        im.src = ASSET_LIST[k];
        IMG[k] = im;
      })(keys[i]);
    }
  }

  // --- 2D Canvas Drawing Helpers (ES5, rounded shapes, sculpted wood/glass UI) ---
  function roundRectPath(g, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    g.beginPath();
    g.moveTo(x + r, y);
    g.lineTo(x + w - r, y);
    g.quadraticCurveTo(x + w, y, x + w, y + r);
    g.lineTo(x + w, y + h - r);
    g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    g.lineTo(x + r, y + h);
    g.quadraticCurveTo(x, y + h, x, y + h - r);
    g.lineTo(x, y + r);
    g.quadraticCurveTo(x, y, x + r, y);
    g.closePath();
  }

  function softShadow(g, x, y, rx, ry, alpha) {
    g.save();
    g.translate(x, y);
    g.scale(rx, ry);
    var gr = g.createRadialGradient(0, 0, 0.08, 0, 0, 1);
    gr.addColorStop(0, 'rgba(64, 34, 16, ' + (alpha || 0.36) + ')');
    gr.addColorStop(0.65, 'rgba(64, 34, 16, ' + ((alpha || 0.36) * 0.45) + ')');
    gr.addColorStop(1, 'rgba(64, 34, 16, 0)');
    g.fillStyle = gr;
    g.beginPath();
    g.arc(0, 0, 1, 0, Math.PI * 2);
    g.fill();
    g.restore();
  }

  function drawSculptedText(g, text, x, y, font, fillTop, fillBot, extrudeColor, extrudeDepth, strokeColor, strokeW, align) {
    g.save();
    g.font = font;
    g.textAlign = align || 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.lineCap = 'round';

    // Soft drop shadow
    g.fillStyle = 'rgba(26, 15, 10, 0.35)';
    g.fillText(text, x + 2, y + extrudeDepth + 5);

    // 3D toy extrusion layers
    for (var d = extrudeDepth; d >= 1; d--) {
      if (strokeColor && strokeW) {
        g.strokeStyle = extrudeColor;
        g.lineWidth = strokeW;
        g.strokeText(text, x, y + d);
      }
      g.fillStyle = extrudeColor;
      g.fillText(text, x, y + d);
    }

    // Crisp outer rim
    if (strokeColor && strokeW) {
      g.strokeStyle = strokeColor;
      g.lineWidth = strokeW;
      g.strokeText(text, x, y);
    }

    // Warm sunlit vertical gradient fill
    var m = g.measureText(text);
    var h = parseInt(font.match(/(\d+)px/)[1], 10) || 48;
    var grad = g.createLinearGradient(0, y - h * 0.55, 0, y + h * 0.55);
    grad.addColorStop(0, fillTop);
    grad.addColorStop(1, fillBot);
    g.fillStyle = grad;
    g.fillText(text, x, y);
    g.restore();
  }

  function drawWoodCard(g, x, y, w, h, r) {
    g.save();
    // Soft grounded card shadow
    roundRectPath(g, x + 3, y + 9, w, h, r + 4);
    g.fillStyle = 'rgba(35, 22, 12, 0.34)';
    g.fill();

    // Chunky teak outer lip (3D bottom thickness)
    roundRectPath(g, x, y + 5, w, h, r + 2);
    g.fillStyle = '#6c3e22';
    g.fill();

    // Warm honey-teak bevelled wooden frame
    var woodG = g.createLinearGradient(x, y, x, y + h);
    woodG.addColorStop(0, '#f0be7a');
    woodG.addColorStop(0.5, '#d59553');
    woodG.addColorStop(1, '#a96c37');
    roundRectPath(g, x, y, w, h, r + 2);
    g.fillStyle = woodG;
    g.fill();

    // Top specular sheen along wooden rim
    roundRectPath(g, x + 2, y + 2, w - 4, h - 4, r);
    g.strokeStyle = 'rgba(255, 246, 214, 0.55)';
    g.lineWidth = 2;
    g.stroke();

    // Recessed coastal-teal slate board face
    var inset = 9;
    var slateG = g.createLinearGradient(x, y + inset, x, y + h - inset);
    slateG.addColorStop(0, '#184b52');
    slateG.addColorStop(1, '#10343b');
    roundRectPath(g, x + inset, y + inset, w - inset * 2, h - inset * 2, Math.max(8, r - 6));
    g.fillStyle = slateG;
    g.fill();

    // Inner recessed bevel shadow
    roundRectPath(g, x + inset + 1, y + inset + 1, w - inset * 2 - 2, h - inset * 2 - 2, Math.max(7, r - 7));
    g.strokeStyle = 'rgba(255, 240, 200, 0.14)';
    g.lineWidth = 1.5;
    g.stroke();

    // 4 cute brass corner rivets
    var rivets = [
      [x + inset + 11, y + inset + 11],
      [x + w - inset - 11, y + inset + 11],
      [x + inset + 11, y + h - inset - 11],
      [x + w - inset - 11, y + h - inset - 11]
    ];
    for (var i = 0; i < rivets.length; i++) {
      g.fillStyle = '#5c3b19';
      g.beginPath();
      g.arc(rivets[i][0], rivets[i][1] + 1, 3.6, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#ffd66b';
      g.beginPath();
      g.arc(rivets[i][0], rivets[i][1], 3.2, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  }

  function drawPill(g, x, y, w, h, topCol, botCol, lipCol, text, textCol, fontSize) {
    g.save();
    var r = h / 2;
    roundRectPath(g, x + 1, y + 6, w, h, r);
    g.fillStyle = 'rgba(28, 16, 10, 0.30)';
    g.fill();

    roundRectPath(g, x, y + 4, w, h, r);
    g.fillStyle = lipCol;
    g.fill();

    var gr = g.createLinearGradient(x, y, x, y + h);
    gr.addColorStop(0, topCol);
    gr.addColorStop(1, botCol);
    roundRectPath(g, x, y, w, h, r);
    g.fillStyle = gr;
    g.fill();

    // Soft glossy top pill highlight
    roundRectPath(g, x + 4, y + 3, w - 8, h * 0.42, r * 0.8);
    g.fillStyle = 'rgba(255, 255, 255, 0.22)';
    g.fill();

    if (text) {
      g.font = '700 ' + (fontSize || 22) + 'px Fredoka, sans-serif';
      g.fillStyle = textCol || '#fff8e8';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(text, x + w / 2, y + h / 2 + 1);
    }
    g.restore();
  }

  // --- 3-Slice Seamless Ball-Joint Limb Renderer (ZERO GAPS AT ANY BEND OR FORESHORTENING!) ---
  // Every limb sprite has exact spherical caps centered at (cx, pivotTop) and (cx, pivotBot).
  // Drawing top cap unstretched + middle shaft stretched to dist + bottom cap unstretched guarantees
  // perfect circular ball-joints that fuse invisibly at every shoulder, elbow, hip, and knee!
  function drawBallLimb(g, img, x1, y1, x2, y2, pivotTop, pivotBot, thickScale) {
    if (!img || !img.complete || !img.width) return;
    var dx = x2 - x1;
    var dy = y2 - y1;
    var dist = Math.hypot(dx, dy);
    var ang = Math.atan2(dy, dx) - Math.PI / 2;

    var sw = img.width;
    var sh = img.height;
    var dw = sw * thickScale;
    var dTop = pivotTop * thickScale;
    var botSliceH = sh - pivotBot;
    var dBot = botSliceH * thickScale;
    var midSrcH = Math.max(1, pivotBot - pivotTop);

    g.save();
    g.translate(x1, y1);
    g.rotate(ang);

    // 1. Top hemisphere ball cap centered exactly at (0, 0)
    g.drawImage(img, 0, 0, sw, pivotTop, -dw / 2, -dTop, dw, dTop);

    // 2. Smooth cylindrical middle stretched exactly between (0, 0) and (0, dist)
    if (dist > 0.5) {
      g.drawImage(img, 0, pivotTop, sw, midSrcH, -dw / 2, -0.5, dw, dist + 1.0);
    }

    // 3. Bottom hemisphere ball cap centered exactly at (0, dist)
    g.drawImage(img, 0, pivotBot, sw, botSliceH, -dw / 2, dist - 0.5, dw, dBot + 0.5);

    g.restore();
  }

  // --- 13-Joint Toy Character Renderer ---
  // points: 13 [x, y] (or null) in exact games/body/people.mjs order:
  // 0:NOSE, 1:L_SHOULDER, 2:R_SHOULDER, 3:L_ELBOW, 4:R_ELBOW, 5:L_HAND, 6:R_HAND,
  // 7:L_HIP, 8:R_HIP, 9:L_KNEE, 10:R_KNEE, 11:L_FOOT, 12:R_FOOT
  function drawToyPuppet(g, colorName, points, opts) {
    opts = opts || {};
    var a = points[1], b = points[2];
    if (!a || !b) return;

    var scale = opts.scale || 1.0;
    var face = opts.face || 'happy';
    var showJoints = !!opts.showJoints;
    var holdingHand = typeof opts.holdingHand === 'number' ? opts.holdingHand : -1; // 0=left, 1=right
    var holdingTrophy = !!opts.holdingTrophy;
    var seated = !!opts.seated;

    var sMid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
    var hL = points[7] || [a[0] * 0.8 + b[0] * 0.2, a[1] + 108 * scale];
    var hR = points[8] || [b[0] * 0.8 + a[0] * 0.2, b[1] + 108 * scale];
    var hMid = [(hL[0] + hR[0]) * 0.5, (hL[1] + hR[1]) * 0.5];

    var torsoLen = Math.max(42 * scale, Math.hypot(hMid[0] - sMid[0], hMid[1] - sMid[1]));
    var torsoAng = Math.atan2(sMid[0] - hMid[0], hMid[1] - sMid[1]);

    // Grounded contact shadow if requested
    if (opts.shadowY) {
      var shX = hMid[0];
      var shR = (seated ? 84 : 74) * scale;
      softShadow(g, shX, opts.shadowY, shR, 18 * scale, 0.34);
    }

    // 1. Optional turned-wood beach stool behind seated bowler
    if (seated && IMG.stool && IMG.stool.complete) {
      var stW = 198 * scale;
      var stH = stW * (IMG.stool.height / IMG.stool.width);
      g.drawImage(IMG.stool, hMid[0] - stW / 2, hMid[1] - 24 * scale, stW, stH);
    }

    var k = colorName + '_';
    var limbS = 0.72 * scale;

    // 2. Legs (hips -> knees -> feet, omitted cleanly when seated with null knees like camera!)
    for (var side = 0; side < 2; side++) {
      var hip = side === 0 ? points[7] : points[8];
      var knee = points[9 + side];
      var foot = points[11 + side];
      if (!hip || !knee) continue;
      // Nudge hip anchor slightly inward/upward so thighs tuck snugly beneath swim shorts
      var hipIn = [lerp(hip[0], hMid[0], 0.16), hip[1] - 8 * scale];
      drawBallLimb(g, IMG[k + 'thigh'], hipIn[0], hipIn[1], knee[0], knee[1], 50, 162, limbS * 1.04);
      if (foot) {
        // End shin center cleanly inside the sneaker upper so ZERO pink nub pokes below the flat sole!
        var ankleY = foot[1] - 28 * scale;
        drawBallLimb(g, IMG[k + 'shin'], knee[0], knee[1], foot[0], ankleY, 48, 156, limbS * 0.96);
        var footImg = IMG[k + 'foot'];
        if (footImg && footImg.complete) {
          g.save();
          g.translate(foot[0], foot[1]);
          var flip = side === 0 ? -1 : 1;
          g.scale(flip, 1);
          var fw = 94 * scale;
          var fh = fw * (footImg.height / footImg.width);
          g.drawImage(footImg, -fw * 0.36, -fh * 0.80, fw, fh);
          g.restore();
        }
      }
    }

    // 3. Arms with smooth 3-slice spherical ball-joints
    function drawArm(side, layer) {
      var sh = points[1 + side];
      var el = points[3 + side];
      var ha = points[5 + side];
      if (!sh || (!el && !ha)) return;
      var mid = el || [(sh[0] + ha[0]) * 0.5, (sh[1] + ha[1]) * 0.5];
      var shIn = [lerp(sh[0], sMid[0], 0.18), sh[1] + 8 * scale];

      if (layer === 'upper') {
        drawBallLimb(g, IMG[k + 'upper_arm'], shIn[0], shIn[1], mid[0], mid[1], 49, 159, limbS * 0.92);
      } else {
        if (ha) {
          drawBallLimb(g, IMG[k + 'forearm'], mid[0], mid[1], ha[0], ha[1], 48, 156, limbS * 0.89);
          var hImg = IMG[k + 'hand'];
          if (hImg && hImg.complete) {
            var hs = 60 * scale;
            g.save();
            g.translate(ha[0], ha[1]);
            if (side === 1) g.scale(-1, 1);
            g.drawImage(hImg, -hs / 2, -hs / 2, hs, hs);
            g.restore();
          }
          // Held coconut nestled cleanly in the throwing hand!
          if (holdingHand === side && IMG.coconut && IMG.coconut.complete) {
            var nutSize = 72 * scale;
            g.drawImage(IMG.coconut, 0, 0, 128, 128, ha[0] - nutSize * 0.45, ha[1] - nutSize * 0.45, nutSize, nutSize);
          }
        }
      }
    }

    // Draw upper arms tucked into torso sockets
    drawArm(0, 'upper');
    drawArm(1, 'upper');

    // 4. Plump 3D Torso with floral swim shorts
    var torsoImg = IMG[k + 'torso'];
    if (torsoImg && torsoImg.complete) {
      g.save();
      g.translate(sMid[0], sMid[1]);
      g.rotate(torsoAng);
      var tW = 178 * scale * (1 + clamp((104 * scale - torsoLen) / (280 * scale), 0, 0.14));
      var tH = (torsoLen + 46 * scale) * 1.15;
      g.drawImage(torsoImg, -tW / 2, -26 * scale, tW, tH);

      // 5. Sculpted 3D Plumeria Lei hugging the collar
      if (IMG.lei && IMG.lei.complete) {
        var lW = 138 * scale;
        var lH = lW * (IMG.lei.height / IMG.lei.width);
        g.drawImage(IMG.lei, -lW / 2, -24 * scale, lW, lH);
      }
      g.restore();
    }

    // 6. Forearms + Hands over torso (allows reaching across body during bowling throw without clipping!)
    drawArm(0, 'lower');
    drawArm(1, 'lower');

    // 7. Expressive Sculpted 3D Head seated SNUGLY into collar & lei (ZERO floating neck gap!)
    var headImg = IMG[k + 'head_' + face] || IMG[k + 'head_happy'];
    if (headImg && headImg.complete) {
      var nose = points[0] || [sMid[0] + Math.sin(torsoAng) * 44 * scale, sMid[1] - Math.cos(torsoAng) * 44 * scale];
      var hx = lerp(sMid[0] + Math.sin(torsoAng) * 44 * scale, nose[0], 0.72);
      var hy = clamp(nose[1], sMid[1] - 66 * scale, sMid[1] - 32 * scale);
      g.save();
      g.translate(hx, hy);
      g.rotate(torsoAng * 0.55 + (opts.headNod || 0));
      var hW = 176 * scale;
      var hH = hW * (headImg.height / headImg.width);
      g.drawImage(headImg, -hW / 2, -hH * 0.54, hW, hH);
      g.restore();
    }

    // Optional raised Golden Coconut Trophy held cleanly ABOVE head & hair tuft (zero overlap!)
    if (holdingTrophy && IMG.trophy && IMG.trophy.complete && points[5] && points[6]) {
      var tx = (points[5][0] + points[6][0]) * 0.5;
      var handMidY = (points[5][1] + points[6][1]) * 0.5;
      var tw = 96 * scale;
      var th = tw * (IMG.trophy.height / IMG.trophy.width);
      g.drawImage(IMG.trophy, tx - tw / 2, handMidY - th * 0.92, tw, th);
    }

    // Optional diagnostic joint overlay (toggleable in index.html to verify exact 13-joint tracking)
    if (showJoints) {
      var bones = [[1,2],[1,3],[3,5],[2,4],[4,6],[1,7],[2,8],[7,8],[7,9],[9,11],[8,10],[10,12]];
      g.save();
      g.strokeStyle = 'rgba(255, 240, 120, 0.85)';
      g.lineWidth = 2.5;
      for (var bi = 0; bi < bones.length; bi++) {
        var p1 = points[bones[bi][0]], p2 = points[bones[bi][1]];
        if (p1 && p2) {
          g.beginPath(); g.moveTo(p1[0], p1[1]); g.lineTo(p2[0], p2[1]); g.stroke();
        }
      }
      for (var ji = 0; ji < points.length; ji++) {
        if (!points[ji]) continue;
        g.fillStyle = ji === 0 ? '#ff6f91' : '#ffe45e';
        g.strokeStyle = '#18343c';
        g.lineWidth = 2;
        g.beginPath();
        g.arc(points[ji][0], points[ji][1], 5, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      }
      g.restore();
    }
  }

  // --- Kinematic 13-Joint Pose Builder (always real 13 [x,y] points matching camera format!) ---
  function buildPose(cx, footY, scale, spec) {
    spec = spec || {};
    var lean = spec.lean || 0;      // radians torso lean
    var duck = spec.duck || 0;      // 0..1 crouch depth
    var sits = !!spec.sits;
    var s = scale;

    // Chunky cuddly designer-toy proportions (stout plush legs, cozy torso, big expressive head!)
    var hipY = footY - (sits ? 124 : lerp(118, 78, duck)) * s;
    var torsoH = (sits ? 98 : lerp(102, 84, duck)) * s;

    var hipMid = [cx + Math.sin(lean) * 14 * s, hipY];
    var shMid = [hipMid[0] + Math.sin(lean) * torsoH, hipMid[1] - Math.cos(lean) * torsoH];

    var shHalf = 48 * s;
    var hipHalf = 30 * s;
    var perpX = Math.cos(lean);
    var perpY = Math.sin(lean);

    var lSh = [shMid[0] - perpX * shHalf, shMid[1] - perpY * shHalf];
    var rSh = [shMid[0] + perpX * shHalf, shMid[1] + perpY * shHalf];
    var lHip = [hipMid[0] - perpX * hipHalf, hipMid[1] - perpY * hipHalf];
    var rHip = [hipMid[0] + perpX * hipHalf, hipMid[1] + perpY * hipHalf];

    // Nose sits snugly at 44*s above collar so head nestles right into the plumeria lei!
    var nose = [
      shMid[0] + Math.sin(lean) * 44 * s + (spec.headOffX || 0) * s,
      shMid[1] - Math.cos(lean) * 44 * s + (spec.headOffY || 0) * s
    ];

    function makeArm(sh, side, a1, a2, len1, len2) {
      var l1 = (len1 || 52) * s;
      var l2 = (len2 || 48) * s;
      var el = [sh[0] + side * Math.sin(a1) * l1, sh[1] + Math.cos(a1) * l1];
      var ha = [el[0] + side * Math.sin(a2) * l2, el[1] + Math.cos(a2) * l2];
      return [el, ha];
    }

    var lArm = makeArm(lSh, -1, spec.lUp !== undefined ? spec.lUp : 0.34, spec.lFore !== undefined ? spec.lFore : 0.16, spec.lLen1, spec.lLen2);
    var rArm = makeArm(rSh, 1, spec.rUp !== undefined ? spec.rUp : 0.34, spec.rFore !== undefined ? spec.rFore : 0.16, spec.rLen1, spec.rLen2);

    var lKnee = null, rKnee = null, lFoot = null, rFoot = null;
    if (!sits) {
      var stanceW = (34 + duck * 24) * s;
      var strideX = (spec.strideX || 0) * s;
      lFoot = [cx - stanceW - strideX, footY - (spec.lLift || 0) * s];
      rFoot = [cx + stanceW + strideX, footY - (spec.rLift || 0) * s];
      var kneeOut = (10 + duck * 30) * s;
      var kneeDrop = lerp(0.46, 0.54, duck);
      lKnee = [lerp(lHip[0], lFoot[0], 0.52) - kneeOut + (spec.lKneeX || 0) * s, lerp(lHip[1], lFoot[1], kneeDrop) + duck * 8 * s];
      rKnee = [lerp(rHip[0], rFoot[0], 0.52) + kneeOut + (spec.rKneeX || 0) * s, lerp(rHip[1], rFoot[1], kneeDrop) + duck * 8 * s];
    }

    return [nose, lSh, rSh, lArm[0], rArm[0], lArm[1], rArm[1], lHip, rHip, lKnee, rKnee, lFoot, rFoot];
  }

  // --- 3D Pin & Coconut Drawing ---
  function drawPin3D(g, x, z, liftY, pitch01, yawRad) {
    if (!IMG.pin || !IMG.pin.complete) return;
    var p = projectLane(x, z);
    var s = p[2] * 0.68;
    // Soft grounded shadow directly on lane (shrinks & softens as pin flies up!)
    var airFade = clamp(1 - liftY / 2.2, 0.2, 1);
    softShadow(g, p[0] + 4 * s, p[1] + 2 * s, (26 + pitch01 * 24) * s * airFade, 9 * s * airFade, 0.34 * airFade);

    var frame = clamp(Math.round(pitch01 * 7), 0, 7);
    var fw = 144, fh = 216;
    var drawW = fw * s;
    var drawH = fh * s;

    g.save();
    g.translate(p[0], p[1] - liftY * 140 * p[2]);
    g.rotate(yawRad);
    g.drawImage(IMG.pin, frame * fw, 0, fw, fh, -drawW * 0.5, -drawH * 0.85, drawW, drawH);
    g.restore();
  }

  function drawCoconut3D(g, x, z, liftY, rollTurns, scaleMul) {
    if (!IMG.coconut || !IMG.coconut.complete) return;
    var p = projectLane(x, z);
    var s = p[2] * 0.92 * (scaleMul || 1);
    var airFade = clamp(1 - liftY / 1.8, 0.25, 1);
    softShadow(g, p[0] + 5 * s, p[1] + 4 * s, 46 * s * airFade, 14 * s * airFade, 0.40 * airFade);

    var frame = ((Math.floor(rollTurns * 16) % 16) + 16) % 16;
    var drawS = 104 * s;
    g.drawImage(IMG.coconut, frame * 128, 0, 128, 128, p[0] - drawS * 0.5, p[1] - drawS * 0.82 - liftY * 120 * p[2], drawS, drawS);
  }

  function drawOctopus3D(g, x, y, scale, mode, bounce) {
    var key = mode === 'cheer' ? 'octoCheer' : mode === 'watch' ? 'octoWatch' : 'octoIdle';
    var im = IMG[key];
    if (!im || !im.complete) return;
    var b = bounce || 0;
    softShadow(g, x, y + 6 * scale, 74 * scale * (1 - b * 0.008), 18 * scale, 0.30);
    var w = 186 * scale;
    var h = w * (im.height / im.width);
    var sqX = 1 + Math.sin(b * 0.22) * 0.04;
    var sqY = 1 / sqX;
    g.save();
    g.translate(x, y - Math.abs(b));
    g.scale(sqX, sqY);
    g.drawImage(im, -w * 0.5, -h * 0.82, w, h);
    g.restore();
  }

  // --- Deterministic Rack & Explosive Strike Pin Trajectories ---
  var RACK = [];
  (function () {
    for (var row = 0; row < 4; row++) {
      for (var col = 0; col <= row; col++) {
        RACK.push([(col - row / 2) * 0.72, 8.2 + row * 0.68]);
      }
    }
  })();

  // Hand-tuned juicy 10-pin strike scatter impulses (deterministic so stills & clip match!)
  var PIN_BLAST = [
    { dx: -1.45, dz: 1.9,  vy: 2.3,  spin: -4.2, delay: 0.00 }, // 1 head pin
    { dx: -2.25, dz: 1.35, vy: 2.7,  spin: -5.4, delay: 0.03 }, // 2
    { dx:  1.95, dz: 1.65, vy: 2.5,  spin:  4.9, delay: 0.02 }, // 3
    { dx: -2.65, dz: 0.95, vy: 2.1,  spin: -6.1, delay: 0.06 }, // 4
    { dx: -0.35, dz: 2.25, vy: 3.1,  spin:  3.5, delay: 0.05 }, // 5 center rocket!
    { dx:  2.45, dz: 1.15, vy: 2.4,  spin:  5.8, delay: 0.05 }, // 6
    { dx: -2.95, dz: 0.55, vy: 1.85, spin: -5.0, delay: 0.10 }, // 7
    { dx: -1.15, dz: 1.85, vy: 2.55, spin: -3.9, delay: 0.08 }, // 8
    { dx:  1.10, dz: 1.95, vy: 2.65, spin:  4.4, delay: 0.08 }, // 9
    { dx:  2.85, dz: 0.70, vy: 2.15, spin:  5.5, delay: 0.11 }  // 10
  ];

  // --- Ambient Particles (Sunlight motes, Ocean Sparkles, Strike Confetti & Sand Burst) ---
  function drawAmbientBeachSparkles(g, t) {
    g.save();
    // Subtle shimmering sunlit glints on the turquoise lagoon horizon
    for (var i = 0; i < 14; i++) {
      var sx = 240 + ((i * 89) % 860);
      var sy = 266 + (i % 4) * 12;
      var tw = 0.25 + 0.75 * Math.pow(Math.max(0, Math.sin(t * 2.6 + i * 1.7)), 3);
      g.fillStyle = 'rgba(255, 250, 224, ' + (tw * 0.58) + ')';
      g.beginPath();
      g.ellipse(sx, sy, 8 + (i % 3) * 5, 1.8, 0, 0, Math.PI * 2);
      g.fill();
    }
    // Warm golden floating sunlit pollen/bokeh motes
    for (var j = 0; j < 10; j++) {
      var mx = ((j * 137 + t * (12 + j * 2)) % 1200) + 40;
      var my = 120 + Math.sin(t * 0.9 + j * 2.1) * 45 + (j % 4) * 110;
      var ma = 0.18 + 0.18 * Math.sin(t * 2.1 + j);
      g.fillStyle = 'rgba(255, 240, 185, ' + ma + ')';
      g.beginPath();
      g.arc(mx, my, 2.5 + (j % 3) * 1.5, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  }

  function drawStrikeBurst(g, hitT, cx, cy) {
    if (hitT <= 0) return;
    g.save();

    // 1. Expanding warm golden impact shockwave ring
    if (hitT < 0.55) {
      var rt = easeOutCubic(hitT / 0.55);
      g.strokeStyle = 'rgba(255, 232, 130, ' + (1 - rt) * 0.85 + ')';
      g.lineWidth = (1 - rt) * 14 + 2;
      g.beginPath();
      g.ellipse(cx, cy + 16, 40 + rt * 250, 18 + rt * 105, 0, 0, Math.PI * 2);
      g.stroke();
    }

    // 2. Soft radially-faded golden sunburst rays (never hard-clipped at edges!)
    var rayAlpha = clamp(hitT / 0.12, 0, 1) * clamp(1 - (hitT - 1.1) / 0.7, 0, 1) * 0.42;
    if (rayAlpha > 0.01) {
      g.save();
      g.translate(cx, cy - 28);
      g.rotate(hitT * 0.38);
      var rayGrad = g.createRadialGradient(0, 0, 14, 0, 0, 390);
      rayGrad.addColorStop(0, 'rgba(255, 246, 192, ' + (rayAlpha * 1.15) + ')');
      rayGrad.addColorStop(0.55, 'rgba(255, 224, 118, ' + (rayAlpha * 0.55) + ')');
      rayGrad.addColorStop(1, 'rgba(255, 210, 96, 0)');
      g.fillStyle = rayGrad;
      for (var r = 0; r < 14; r++) {
        var a0 = (r / 14) * Math.PI * 2;
        g.beginPath();
        g.moveTo(0, 0);
        g.arc(0, 0, 390, a0, a0 + 0.14);
        g.closePath();
        g.fill();
      }
      g.restore();
    }

    // 2b. Warm sunlit dust & sand puffs rising off the lane planks at impact!
    if (hitT < 0.75) {
      var pt = easeOutCubic(hitT / 0.75);
      for (var pi = 0; pi < 8; pi++) {
        var pxp = cx + (pi - 3.5) * 34 * (0.4 + pt * 0.9);
        var pyp = cy + 16 - pt * (22 + (pi % 3) * 14);
        var rad = (14 + (pi % 3) * 8) * (0.6 + pt * 0.9);
        g.fillStyle = 'rgba(255, 240, 200, ' + (1 - pt) * 0.42 + ')';
        g.beginPath(); g.arc(pxp, pyp, rad, 0, Math.PI * 2); g.fill();
      }
    }

    // 3. Flying wooden splinters / golden sand puffs / tropical petals & confetti!
    var confColors = ['#ffd447', '#ff6b8b', '#52e3d4', '#fff5d6', '#ff9b54', '#a7f08c'];
    for (var i = 0; i < 38; i++) {
      var ang = (i / 38) * Math.PI * 2 + Math.sin(i * 7.3) * 0.25;
      var spd = 170 + (i * 53 % 260);
      var life = hitT - (i % 5) * 0.018;
      if (life < 0) continue;
      var px = cx + Math.cos(ang) * spd * life * 0.85;
      var py = cy - 10 + Math.sin(ang) * spd * life * 0.55 - 165 * life + 290 * life * life;
      var alpha = clamp(1 - life / 1.55, 0, 1);
      if (alpha <= 0.02) continue;
      g.save();
      g.translate(px, py);
      g.rotate(life * (4 + (i % 5)) * (i % 2 ? 1 : -1));
      g.globalAlpha = alpha;
      g.fillStyle = confColors[i % confColors.length];
      if (i % 3 === 0) {
        // Tropical petal / sparkle diamond
        g.beginPath();
        g.ellipse(0, 0, 9, 5, 0, 0, Math.PI * 2);
        g.fill();
      } else {
        // Crisp confetti ribbon
        g.fillRect(-6, -3.5, 12, 7);
      }
      g.restore();
    }
    g.restore();
  }

  // --- Gameplay Compact Wood Scoreboard (Top-Left, inside 90% safe zone x: 72..406, y: 52..342) ---
  function drawScoreboard(g, x, y, strikeDone, strikePop) {
    var w = 334, h = 294;
    drawWoodCard(g, x, y, w, h, 22);

    // Subtle game tag
    g.font = '700 14px Fredoka, sans-serif';
    g.fillStyle = '#8be4d6';
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillText('COCONUT BOWLING', x + 28, y + 34);

    // Active Bowler pill
    g.fillStyle = '#ec586c';
    g.beginPath(); g.arc(x + 36, y + 66, 7, 0, Math.PI * 2); g.fill();
    g.font = '700 32px Fredoka, sans-serif';
    g.fillStyle = '#fff6df';
    g.fillText('Mina', x + 52, y + 67);

    g.font = '600 16px Fredoka, sans-serif';
    g.fillStyle = '#bfe6dc';
    g.fillText(strikeDone ? 'Frame 3 of 5  ·  Strike!' : 'Frame 3 of 5  ·  Roll 1', x + 28, y + 98);

    // 5-frame mini strip
    var marks = [
      ['X', '', 29],
      ['9', '/', 49],
      [strikeDone ? 'X' : '', '', strikeDone ? 79 : null],
      ['', '', null],
      ['', '', null]
    ];
    for (var i = 0; i < 5; i++) {
      var fx = x + 24 + i * 58;
      var fy = y + 126;
      var active = i === 2;
      g.font = '600 13px Fredoka, sans-serif';
      g.fillStyle = active ? '#ffd863' : '#9cc8c2';
      g.textAlign = 'center';
      g.fillText(String(i + 1), fx + 26, fy - 4);

      roundRectPath(g, fx, fy + 6, 52, 50, 10);
      g.fillStyle = active ? (strikeDone ? '#5a6f3f' : '#2f6a64') : '#1c4d52';
      g.fill();
      if (active) {
        g.strokeStyle = '#ffd863';
        g.lineWidth = 2;
        g.stroke();
      }
      // Divider inside frame box
      g.strokeStyle = 'rgba(255, 245, 215, 0.20)';
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(fx + 5, fy + 31); g.lineTo(fx + 47, fy + 31); g.stroke();

      var m = marks[i];
      if (m[0]) {
        g.save();
        var pop = (i === 2 && strikeDone) ? (1 + strikePop * 0.35) : 1;
        g.translate(fx + (m[1] ? 15 : 26), fy + 19);
        g.scale(pop, pop);
        g.font = '700 18px Fredoka, sans-serif';
        g.fillStyle = (m[0] === 'X') ? '#ffd863' : '#fff5dd';
        g.fillText(m[0], 0, 0);
        g.restore();
      }
      if (m[1]) {
        g.font = '700 18px Fredoka, sans-serif';
        g.fillStyle = (m[1] === '/') ? '#82f0dc' : '#fff5dd';
        g.fillText(m[1], fx + 37, fy + 19);
      }
      if (m[2] !== null) {
        g.font = '700 17px Fredoka, sans-serif';
        g.fillStyle = (i === 2 && strikeDone) ? '#ffd863' : '#fff5dd';
        g.fillText(String(m[2]), fx + 26, fy + 44);
      }
    }

    // Divider
    g.strokeStyle = 'rgba(255, 242, 204, 0.16)';
    g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(x + 26, y + 200); g.lineTo(x + w - 26, y + 200); g.stroke();

    // Compact 2-player standings
    var rows = [
      { name: 'Mina', col: '#ec586c', score: strikeDone ? '79' : '49', active: true },
      { name: 'Koa',  col: '#2ba5c4', score: '38', active: false }
    ];
    for (var r = 0; r < rows.length; r++) {
      var ry = y + 228 + r * 34;
      g.fillStyle = rows[r].col;
      g.beginPath(); g.arc(x + 34, ry, 6, 0, Math.PI * 2); g.fill();
      g.textAlign = 'left';
      g.font = (rows[r].active ? '700' : '600') + ' 21px Fredoka, sans-serif';
      g.fillStyle = rows[r].active ? '#ffd863' : '#dff2ec';
      g.fillText(rows[r].name, x + 50, ry + 1);
      g.textAlign = 'right';
      g.font = '700 24px Fredoka, sans-serif';
      g.fillStyle = rows[r].active ? '#ffd863' : '#fff6df';
      g.fillText(rows[r].score, x + w - 28, ry + 1);
    }
  }

  // --- Friendly Toy-World Camera Silhouette Pill (replaces engineer neon skeleton!) ---
  function drawCameraPill(g, x, y, posePts, t) {
    var w = 166, h = 112;
    g.save();
    roundRectPath(g, x + 2, y + 5, w, h, 22);
    g.fillStyle = 'rgba(20, 35, 38, 0.28)';
    g.fill();

    // Warm frosted coastal glass pill
    var bg = g.createLinearGradient(x, y, x, y + h);
    bg.addColorStop(0, 'rgba(24, 72, 80, 0.84)');
    bg.addColorStop(1, 'rgba(15, 48, 56, 0.88)');
    roundRectPath(g, x, y, w, h, 22);
    g.fillStyle = bg;
    g.fill();

    roundRectPath(g, x + 1, y + 1, w - 2, h - 2, 21);
    g.strokeStyle = 'rgba(255, 240, 200, 0.38)';
    g.lineWidth = 2;
    g.stroke();

    // Soft glowing friendly rounded silhouette cleanly inside upper window (ZERO text overlap!)
    if (posePts && posePts[1] && posePts[2]) {
      var sx = x + w * 0.5;
      var sy = y + 36;
      var refX = (posePts[1][0] + posePts[2][0]) * 0.5;
      var refY = (posePts[1][1] + posePts[2][1]) * 0.5;
      var sc = 0.19;
      function map(pt) {
        return [sx + (pt[0] - refX) * sc, sy + (pt[1] - refY) * sc];
      }
      g.strokeStyle = '#9ef3e2';
      g.fillStyle = '#9ef3e2';
      g.lineCap = 'round';
      g.lineJoin = 'round';

      var segs = [[1,3,6],[3,5,5],[2,4,6],[4,6,5],[7,9,6.5],[9,11,5.5],[8,10,6.5],[10,12,5.5]];
      for (var i = 0; i < segs.length; i++) {
        var p1 = posePts[segs[i][0]], p2 = posePts[segs[i][1]];
        if (!p1 || !p2) continue;
        var m1 = map(p1), m2 = map(p2);
        g.lineWidth = segs[i][2];
        g.beginPath(); g.moveTo(m1[0], m1[1]); g.lineTo(m2[0], m2[1]); g.stroke();
      }
      var ms = map([(posePts[1][0]+posePts[2][0])/2, (posePts[1][1]+posePts[2][1])/2]);
      var mh = posePts[7] && posePts[8] ? map([(posePts[7][0]+posePts[8][0])/2, (posePts[7][1]+posePts[8][1])/2]) : [ms[0], ms[1]+16];
      g.lineWidth = 14;
      g.beginPath(); g.moveTo(ms[0], ms[1] + 2); g.lineTo(mh[0], mh[1]); g.stroke();
      var mn = posePts[0] ? map(posePts[0]) : [ms[0], ms[1] - 12];
      g.beginPath(); g.arc(mn[0], mn[1] - 2, 8.8, 0, Math.PI * 2); g.fill();
    }

    // Divider + Status strip cleanly below silhouette
    g.strokeStyle = 'rgba(255, 240, 200, 0.14)';
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(x + 14, y + h - 30); g.lineTo(x + w - 14, y + h - 30); g.stroke();
    var pulse = 0.7 + 0.3 * Math.sin(t * 5);
    g.fillStyle = 'rgba(92, 240, 178, ' + pulse + ')';
    g.beginPath(); g.arc(x + 28, y + h - 15, 4.5, 0, Math.PI * 2); g.fill();
    g.font = '600 14px Fredoka, sans-serif';
    g.fillStyle = '#e7fbf5';
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillText('Camera ready', x + 40, y + h - 15);
    g.restore();
  }

  // --- Aiming Glow Ribbon on the Lane ---
  function drawAimTrail(g, aimX, t) {
    g.save();
    for (var i = 1; i <= 7; i++) {
      var z = i * 0.96 + ((t * 1.4) % 0.96);
      if (z > 7.5) continue;
      var p = projectLane(aimX * (0.38 + 0.52 * z / 8), z);
      var a = clamp(1 - z / 8.5, 0.25, 0.9);
      g.fillStyle = i % 2 === 0 ? 'rgba(255, 248, 210, ' + a + ')' : 'rgba(255, 206, 86, ' + a + ')';
      g.beginPath();
      g.ellipse(p[0], p[1], 11 * p[2], 5 * p[2], 0, 0, Math.PI * 2);
      g.fill();
    }
    var tip = projectLane(aimX * 0.88, 7.25);
    var s = tip[2];
    g.translate(tip[0], tip[1]);
    g.fillStyle = '#5a2f16';
    g.beginPath();
    g.moveTo(0, -18 * s); g.lineTo(-22 * s, 3 * s); g.lineTo(0, 14 * s); g.lineTo(22 * s, 3 * s);
    g.closePath(); g.fill();
    g.fillStyle = '#ffd84d';
    g.beginPath();
    g.moveTo(0, -14 * s); g.lineTo(-16 * s, 2 * s); g.lineTo(0, 10 * s); g.lineTo(16 * s, 2 * s);
    g.closePath(); g.fill();
    g.restore();
  }

  // =========================================================================
  // SCENE RENDERERS (1: Title, 2: Throw, 3: Strike, 4: Results, 5: 5 Poses)
  // =========================================================================

  function renderTitle(g, t, transOut) {
    // Full-bleed golden hour beach lane backdrop
    if (IMG.bgLane && IMG.bgLane.complete) g.drawImage(IMG.bgLane, 0, 0, W, H);
    drawAmbientBeachSparkles(g, t);

    // 10 gleaming pins standing in rack (back to front)
    for (var i = RACK.length - 1; i >= 0; i--) {
      drawPin3D(g, RACK[i][0], RACK[i][1], 0, 0, 0);
    }

    // Inviting 3D coconut perched near start of lane, rocking gently
    drawCoconut3D(g, 0.08, 0.65, 0, Math.sin(t * 1.4) * 0.08, 1.05);

    // Happy 3D octopus grounded cleanly on the open right beach sand (clear of the teak bumper rail!)
    drawOctopus3D(g, 1164, 514, 0.84, 'idle', Math.sin(t * 3.1) * 4);

    // Slide-out offset during transition 1->2
    var slide = easeInOutCubic(transOut || 0);
    var leftOff = -slide * 560;
    var alpha = 1 - slide;

    g.save();
    g.globalAlpha = alpha;
    g.translate(leftOff, 0);

    // Hero Toy-World Title Emblem (upper-left, cleanly separated above the waving character!)
    g.save();
    g.translate(316, 120);
    g.rotate(-0.032 + Math.sin(t * 1.8) * 0.008);
    var glow = g.createRadialGradient(0, 10, 16, 0, 10, 235);
    glow.addColorStop(0, 'rgba(255, 242, 186, 0.54)');
    glow.addColorStop(1, 'rgba(255, 242, 186, 0)');
    g.fillStyle = glow;
    g.beginPath(); g.arc(0, 10, 235, 0, Math.PI * 2); g.fill();

    drawSculptedText(g, 'COCONUT', 0, -24, '400 78px "Lilita One", sans-serif', '#fffdf4', '#ffe9b2', '#6a3418', 7, '#5c2a12', 11, 'center');
    drawSculptedText(g, 'BOWLING', 0, 44, '400 88px "Lilita One", sans-serif', '#ffe770', '#f69e24', '#632c10', 8, '#54240d', 12, 'center');
    g.restore();

    // Crisp coastal-teal subtitle badge (ZERO overlap with character below!)
    drawPill(g, 160, 206, 312, 42, '#1e6e74', '#144c52', '#0d3439', 'Swing an arm to roll!', '#fff5dd', 21);

    // Coral 13-joint toy character standing happily on warm golden sand, waving hello!
    var wave = Math.sin(t * 5.2) * 0.24;
    var breathe = Math.sin(t * 2.6) * 0.015;
    var heroPts = buildPose(314, 590, 0.84, {
      lean: -0.04 + breathe,
      lUp: 0.44, lFore: 0.24,
      rUp: 2.36 + wave * 0.5, rFore: 2.64 + wave
    });
    drawToyPuppet(g, 'coral', heroPts, {
      scale: 0.84,
      face: 'happy',
      holdingHand: 0,
      shadowY: 594,
      headNod: Math.sin(t * 2.6) * 0.04,
      showJoints: state.showJoints
    });

    // Single clear next-step prompt pill (inside inner 90%: y+h = 674 <= 684)
    var pulseS = 1 + Math.sin(t * 4.0) * 0.02;
    g.save();
    g.translate(314, 646);
    g.scale(pulseS, pulseS);
    drawPill(g, -158, -28, 316, 56, '#f26b7a', '#d43f56', '#8d2034', 'Raise a hand to play', '#fff8ec', 24);
    g.restore();

    g.restore();
  }

  function renderGameplayAndStrike(g, localT) {
    // Timeline inside gameplay+strike (localT: 0.0 .. 5.2s, corresponding to clip t = 2.5 .. 7.7s):
    // 0.0 .. 1.3s: Settle & aim with gentle lean
    // 1.3 .. 1.95s: Athletic forward bowling swing & release at localT = 1.85s! (Hero Throw still at localT = 1.85s!)
    // 1.85 .. 3.45s: Coconut accelerates down lane, camera pushes smoothly in toward pins
    // 3.45s: IMPACT! 2-frame hit-stop (3.45..3.52s), then explosive slow-mo 10-pin strike! (Hero Strike still at localT = 3.88s!)
    // 3.52 .. 5.2s: Pins scatter & tumble, STRIKE! stamp pops, octopus leaps, confetti rains!

    var releaseT = 1.85;
    var impactT = 3.45;
    var hitStop = 0.06;

    // Camera zoom onto pin deck as coconut approaches pins
    var zoomIn = smoothstep(invLerp(2.35, 3.55, localT));
    var camZoom = 1.0 + zoomIn * 0.56;
    var camFocusX = 835;
    var camFocusY = 392;

    // Damped camera shake right at strike impact!
    var hitElapsed = localT - impactT;
    var shakeX = 0, shakeY = 0;
    if (hitElapsed > 0 && hitElapsed < 0.45) {
      var decay = Math.pow(1 - hitElapsed / 0.45, 2);
      shakeX = Math.sin(hitElapsed * 75) * 9 * decay;
      shakeY = Math.cos(hitElapsed * 62) * 7 * decay;
    }

    // Compute live 13-joint athletic bowling throw pose!
    // Left arm balances outward; right arm swings back then whips forward-up in a true bowling release!
    var swingP = smoothstep(invLerp(1.10, 1.92, localT));
    var followP = smoothstep(invLerp(1.92, 2.50, localT));
    var cheerP = smoothstep(invLerp(3.55, 4.05, localT));
    var backswing = smoothstep(invLerp(0.55, 1.15, localT)) * (1 - swingP);

    var bowlerPts = buildPose(696, 668, 0.90, {
      lean: lerp(0.06, 0.26, swingP) - cheerP * 0.24,
      duck: lerp(0.16, 0.44, swingP) * (1 - followP * 0.65),
      strideX: lerp(8, 28, swingP),
      lUp: lerp(0.65, 1.38, swingP) + cheerP * 1.15,
      lFore: lerp(0.95, 1.75, swingP) + cheerP * 1.05,
      // Right throwing arm pulls low back, then sweeps smoothly forward-across toward the lane center!
      rUp: lerp(0.32 - backswing * 0.42, 0.72, swingP) + followP * 1.12 + cheerP * 0.72,
      rFore: lerp(0.12 - backswing * 0.25, 1.38, swingP) + followP * 0.95 + cheerP * 0.45
    });

    // --- WORLD LAYER (with camera zoom & impact bump) ---
    g.save();
    g.translate(camFocusX + shakeX, camFocusY + shakeY);
    g.scale(camZoom, camZoom);
    g.translate(-camFocusX, -camFocusY);

    if (IMG.bgLane && IMG.bgLane.complete) g.drawImage(IMG.bgLane, 0, 0, W, H);
    drawAmbientBeachSparkles(g, localT + 2.5);

    // Subtle aiming trail before release
    if (localT < releaseT + 0.15) {
      g.save();
      g.globalAlpha = 1 - smoothstep(invLerp(releaseT - 0.1, releaseT + 0.15, localT));
      drawAimTrail(g, 0.14, localT);
      g.restore();
    }

    // Collect depth-sorted lane objects (10 pins + rolling coconut)
    var pinSimT = hitElapsed <= hitStop ? 0 : (hitElapsed - hitStop);
    // Slight heroic slow-motion curve right after impact for juicy readability!
    var slowSimT = pinSimT <= 0 ? 0 : (pinSimT < 0.5 ? pinSimT * 0.68 : 0.34 + (pinSimT - 0.5) * 0.95);

    var drawList = [];
    for (var i = 0; i < RACK.length; i++) {
      var rx = RACK[i][0];
      var rz = RACK[i][1];
      var lift = 0, pitch = 0, yaw = 0;
      if (slowSimT > 0) {
        var b = PIN_BLAST[i];
        var pt = Math.max(0, slowSimT - b.delay);
        if (pt > 0) {
          rx += b.dx * pt;
          rz += b.dz * pt;
          lift = Math.max(0, b.vy * pt - 3.6 * pt * pt);
          pitch = clamp(pt * 2.1, 0, 1);
          yaw = b.spin * pt;
        }
      }
      drawList.push({ type: 'pin', x: rx, z: rz, lift: lift, pitch: pitch, yaw: yaw });
    }

    // Rolling 3D coconut after release (visually shoots cleanly forward off Mina's right hand onto the planks!)
    var ballVisible = localT >= releaseT - 0.06;
    var ballState = null;
    if (ballVisible) {
      var rollP = invLerp(releaseT - 0.06, impactT, localT);
      var bx, bz, blift = 0, turns = 0;
      if (localT <= impactT) {
        var easeR = Math.pow(rollP, 0.90);
        bx = lerp(0.18, 0.16, easeR);
        bz = lerp(1.35, 8.18, easeR);
        blift = Math.sin(clamp(rollP / 0.12, 0, 1) * Math.PI) * 0.14;
        turns = rollP * 3.8;
      } else {
        var after = Math.max(0, hitElapsed - hitStop);
        bx = 0.16 + after * 0.25;
        bz = 8.18 + after * 2.8;
        turns = 3.8 + after * 1.4;
      }
      if (bz < 11.45) {
        ballState = { type: 'ball', x: bx, z: bz, lift: blift, turns: turns };
        drawList.push(ballState);
      }
    }

    // Painter's depth sort (far z to near z)
    drawList.sort(function (u, v) { return v.z - u.z; });
    for (var di = 0; di < drawList.length; di++) {
      var o = drawList[di];
      if (o.type === 'pin') drawPin3D(g, o.x, o.z, o.lift, o.pitch, o.yaw);
      else drawCoconut3D(g, o.x, o.z, o.lift, o.turns, 1.0);
    }

    // Golden launch arc connecting throwing hand to releasing coconut!
    if (ballState && localT >= releaseT - 0.06 && localT < releaseT + 0.35 && bowlerPts[6]) {
      var bp0 = projectLane(ballState.x, ballState.z);
      var arcA = (1 - smoothstep(invLerp(releaseT + 0.12, releaseT + 0.35, localT))) * 0.78;
      g.save();
      g.strokeStyle = 'rgba(255, 224, 118, ' + arcA + ')';
      g.lineWidth = 5;
      g.lineCap = 'round';
      g.setLineDash([10, 10]);
      g.beginPath();
      g.moveTo(bowlerPts[6][0] + 10, bowlerPts[6][1]);
      g.quadraticCurveTo((bowlerPts[6][0] + bp0[0]) * 0.5, bowlerPts[6][1] + 22, bp0[0] - 18, bp0[1] - 28 * bp0[2]);
      g.stroke();
      g.restore();
    }

    // Subtle speed sparkles behind rolling coconut
    if (localT > releaseT + 0.08 && localT < impactT + 0.05) {
      var rp = invLerp(releaseT, impactT, localT);
      var bPos = projectLane(lerp(-0.34, 0.16, rp), lerp(0.25, 8.18, rp));
      for (var sp = 1; sp <= 5; sp++) {
        var zp = lerp(0.25, 8.18, rp) - sp * 0.48;
        if (zp < 0.2) continue;
        var pp = projectLane(lerp(-0.34, 0.16, rp) + Math.sin(sp * 3) * 0.12, zp);
        g.fillStyle = 'rgba(255, 240, 180, ' + (0.55 - sp * 0.09) + ')';
        g.beginPath();
        g.arc(pp[0], pp[1] - 10 * pp[2], (7 - sp) * pp[2], 0, Math.PI * 2);
        g.fill();
      }
    }

    // Strike explosion sunburst, shockwave & confetti right at the pin deck!
    if (hitElapsed > 0) {
      var hitPt = projectLane(0.1, 8.9);
      drawStrikeBurst(g, hitElapsed, hitPt[0], hitPt[1] - 24);
    }

    // Live 13-joint bowler on the approach deck (stays visible during throw, smoothly exits bottom during pin zoom!)
    if (zoomIn < 0.95) {
      g.save();
      g.globalAlpha = 1 - smoothstep(invLerp(0.45, 0.92, zoomIn));
      drawToyPuppet(g, 'coral', bowlerPts, {
        scale: 0.90,
        face: localT < releaseT + 0.2 ? 'aim' : 'happy',
        holdingHand: localT < releaseT ? 1 : -1,
        shadowY: 672,
        headNod: lerp(0, 0.08, swingP),
        showJoints: state.showJoints
      });
      g.restore();
    }

    g.restore(); // end camera zoom transform

    // Warm momentary golden flash right on impact (2 frames!)
    if (hitElapsed >= 0 && hitElapsed < 0.18) {
      g.fillStyle = 'rgba(255, 244, 196, ' + (1 - hitElapsed / 0.18) * 0.34 + ')';
      g.fillRect(0, 0, W, H);
    }

    // --- SCREEN-SPACE OVERLAY LAYER (Inside 90% Safe Zone!) ---

    // Octopus mascot grounded cleanly on the open right beach sand (leaping in triumph on strike!)
    var octoMode = hitElapsed > 0.05 ? 'cheer' : 'watch';
    var octoBounce = hitElapsed > 0.05 ? Math.abs(Math.sin(hitElapsed * 9.5)) * 22 : Math.sin(localT * 3.8) * 3;
    var octoScale = hitElapsed > 0.05 ? 0.98 : 0.84;
    drawOctopus3D(g, hitElapsed > 0.05 ? 1152 : 1164, hitElapsed > 0.05 ? 548 : 518, octoScale, octoMode, octoBounce);

    // Compact Wood Scoreboard springing in at start of gameplay
    var boardIn = easeOutBack(invLerp(0.0, 0.55, localT));
    var strikePop = hitElapsed > 0.08 ? Math.sin(clamp((hitElapsed - 0.08) / 0.4, 0, 1) * Math.PI) : 0;
    drawScoreboard(g, lerp(-360, 72, boardIn), 54, hitElapsed > 0.08, strikePop);

    // Friendly Toy Camera Silhouette Pill (top-right, inside 90% safe zone: x=1042..1208, y=54..166)
    var camIn = easeOutBack(invLerp(0.05, 0.52, localT));
    drawCameraPill(g, lerp(1310, 1042, camIn), 54, bowlerPts, localT);

    // Top-center Action Cue OR Hero "STRIKE!" Celebration Stamp!
    if (hitElapsed > 0.04) {
      var stScale = easeOutElastic(invLerp(0.04, 0.58, hitElapsed));
      g.save();
      g.translate(772, 134);
      g.scale(stScale, stScale);
      g.rotate(-0.035 + Math.sin(hitElapsed * 4) * 0.015);
      drawSculptedText(g, 'STRIKE!', 0, 0, '400 108px "Lilita One", sans-serif', '#fffbe0', '#ffbe2e', '#6d2a12', 9, '#561f0b', 14, 'center');
      drawPill(g, -92, 60, 184, 38, '#239188', '#156660', '#0c403d', 'ALL 10 PINS!', '#fff7e0', 18);
      g.restore();
    } else if (localT < releaseT + 0.45) {
      var cueAlpha = smoothstep(invLerp(0.15, 0.45, localT)) * (1 - smoothstep(invLerp(releaseT + 0.15, releaseT + 0.45, localT)));
      g.save();
      g.globalAlpha = cueAlpha;
      var msg = localT < 1.25 ? 'Lean to aim · Then swing!' : 'Great swing!';
      drawPill(g, 578, 56, 300, 48, '#21585e', '#153c42', '#0d262b', msg, '#ffe794', 21);
      g.restore();
    }
  }

  function renderResults(g, localT) {
    // Full-bleed golden-sunset beachfront terrace with paper lanterns!
    if (IMG.bgResults && IMG.bgResults.complete) g.drawImage(IMG.bgResults, 0, 0, W, H);

    // Warm pulsing lantern halos along the top string + drifting celebratory golden fireflies
    g.save();
    var lanterns = [[154,116],[234,138],[310,152],[392,163],[472,172],[556,177],[640,178],[724,176],[806,170],[888,162],[968,150],[1046,136],[1124,116]];
    for (var li = 0; li < lanterns.length; li++) {
      var glowR = 34 + Math.sin(localT * 2.8 + li) * 5;
      var lg = g.createRadialGradient(lanterns[li][0], lanterns[li][1], 4, lanterns[li][0], lanterns[li][1], glowR);
      lg.addColorStop(0, 'rgba(255, 232, 160, 0.34)');
      lg.addColorStop(1, 'rgba(255, 210, 120, 0)');
      g.fillStyle = lg;
      g.beginPath(); g.arc(lanterns[li][0], lanterns[li][1], glowR, 0, Math.PI * 2); g.fill();
    }

    // Floating celebratory tropical petals & golden sparkles
    var cCols = ['#ffd447', '#ff7b93', '#66ebd9', '#fff4cc'];
    for (var ci = 0; ci < 20; ci++) {
      var cx = 90 + ((ci * 73 + Math.sin(localT * 1.4 + ci) * 28) % 1100);
      var cy = ((ci * 59 + localT * (38 + (ci % 4) * 14)) % 680);
      g.save();
      g.translate(cx, cy);
      g.rotate(localT * 2.2 + ci);
      g.fillStyle = cCols[ci % cCols.length];
      g.globalAlpha = 0.65;
      g.beginPath(); g.ellipse(0, 0, 6.5, 3.5, 0, 0, Math.PI * 2); g.fill();
      g.restore();
    }
    g.restore();

    // Sculpted Header tucked cleanly below the lantern arch (inside 90% safe zone!)
    var headIn = easeOutBack(invLerp(0.0, 0.55, localT));
    g.save();
    g.translate(640, lerp(-40, 102, headIn));
    drawSculptedText(g, 'BOWLING COMPLETE!', 0, 0, '400 62px "Lilita One", sans-serif', '#fffdf2', '#ffd966', '#693014', 6, '#51220c', 10, 'center');
    g.restore();

    // --- LEFT HALF: Live 3D Celebration Podiums + Both Characters + Golden Coconut Trophy! ---
    var pod1In = easeOutBack(invLerp(0.10, 0.68, localT));
    var pod2In = easeOutBack(invLerp(0.22, 0.78, localT));

    // 2nd Place Podium & Koa (Lagoon)
    var p2X = 492, p2BaseY = 636;
    g.save();
    g.translate(0, (1 - pod2In) * 180);
    softShadow(g, p2X, p2BaseY + 2, 108, 22, 0.34);
    if (IMG.podium2 && IMG.podium2.complete) {
      g.drawImage(IMG.podium2, p2X - 102, p2BaseY - 122, 204, 136);
    }
    var clap = Math.sin(localT * 7.5) * 0.22;
    var koaPts = buildPose(p2X, p2BaseY - 88, 0.76, {
      lean: -0.05,
      lUp: 1.55 + clap, lFore: 1.95 - clap,
      rUp: 1.55 - clap, rFore: 1.95 + clap
    });
    drawToyPuppet(g, 'lagoon', koaPts, { scale: 0.76, face: 'happy', shadowY: p2BaseY - 86, showJoints: state.showJoints });
    drawPill(g, p2X - 64, p2BaseY - 46, 128, 32, '#2ba5c4', '#18758f', '#0f4e61', '2ND · KOA', '#fff8ea', 16);
    g.restore();

    // 1st Place Tall Podium & Mina (Coral) hoisting the 3D Golden Coconut Trophy cleanly ABOVE her head!
    var p1X = 286, p1BaseY = 644;
    g.save();
    g.translate(0, (1 - pod1In) * 200);
    // Warm golden winner aura behind Mina
    var aura = g.createRadialGradient(p1X, p1BaseY - 250, 18, p1X, p1BaseY - 250, 180);
    aura.addColorStop(0, 'rgba(255, 232, 130, 0.54)');
    aura.addColorStop(1, 'rgba(255, 232, 130, 0)');
    g.fillStyle = aura;
    g.beginPath(); g.arc(p1X, p1BaseY - 250, 180, 0, Math.PI * 2); g.fill();

    softShadow(g, p1X, p1BaseY + 2, 120, 24, 0.36);
    if (IMG.podium1 && IMG.podium1.complete) {
      g.drawImage(IMG.podium1, p1X - 116, p1BaseY - 144, 232, 154);
    }
    var hop = Math.abs(Math.sin(localT * 4.2)) * 6;
    var minaPts = buildPose(p1X, p1BaseY - 106 - hop, 0.80, {
      lean: 0.01,
      lUp: 2.66, lFore: 3.16, lLen1: 58, lLen2: 58,
      rUp: 2.66, rFore: 3.16, rLen1: 58, rLen2: 58
    });
    drawToyPuppet(g, 'coral', minaPts, {
      scale: 0.80,
      face: 'cheer',
      holdingTrophy: true,
      shadowY: p1BaseY - 104,
      showJoints: state.showJoints
    });
    drawPill(g, p1X - 76, p1BaseY - 54, 152, 36, '#ffd659', '#eb9e23', '#995b0d', '1ST · MINA', '#3b1e08', 18);
    g.restore();

    // Cheering Octopus beside 1st place on the left deck
    drawOctopus3D(g, 134, 624, 0.78, 'cheer', Math.abs(Math.sin(localT * 6.5)) * 16);

    // --- RIGHT HALF: Sculpted Tropical Wooden Final Scorecard (x: 626..1204, y: 214..574) ---
    var cardIn = easeOutBack(invLerp(0.18, 0.75, localT));
    g.save();
    g.translate((1 - cardIn) * 420, 0);
    var cx = 626, cy = 214, cw = 578, ch = 356;
    drawWoodCard(g, cx, cy, cw, ch, 24);

    // Card header
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.font = '700 16px Fredoka, sans-serif';
    g.fillStyle = '#8be4d6';
    g.fillText('FINAL SCORECARD  ·  5 FRAMES', cx + 30, cy + 40);

    // Column labels
    g.textAlign = 'center';
    g.font = '600 15px Fredoka, sans-serif';
    g.fillStyle = '#a6d6cc';
    for (var fi = 0; fi < 5; fi++) {
      g.fillText(String(fi + 1), cx + 190 + fi * 64, cy + 74);
    }
    g.fillStyle = '#ffd966';
    g.fillText('TOTAL', cx + 522, cy + 74);

    var players = [
      {
        place: '1', name: 'Mina', col: '#ec586c', winner: true, total: '97',
        frames: [['X','',29], ['X','',49], ['9','/',69], ['X','',88], ['9','–',97]]
      },
      {
        place: '2', name: 'Koa', col: '#2ba5c4', winner: false, total: '74',
        frames: [['8','/',17], ['7','2',26], ['X','',45], ['8','1',54], ['9','/ 7',74]]
      }
    ];

    for (var pi = 0; pi < players.length; pi++) {
      var pl = players[pi];
      var ry = cy + 94 + pi * 96;

      // Subtle warm highlight strip behind winner row
      roundRectPath(g, cx + 22, ry, cw - 44, 82, 16);
      g.fillStyle = pl.winner ? 'rgba(255, 214, 92, 0.16)' : 'rgba(255, 255, 255, 0.05)';
      g.fill();
      if (pl.winner) {
        g.strokeStyle = 'rgba(255, 216, 99, 0.45)';
        g.lineWidth = 1.5;
        g.stroke();
      }

      // Rank badge + Name
      g.fillStyle = pl.winner ? '#ffd659' : '#85c7cc';
      g.beginPath(); g.arc(cx + 48, ry + 41, 15, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#1d3236';
      g.font = '700 18px Fredoka, sans-serif';
      g.textAlign = 'center';
      g.fillText(pl.place, cx + 48, ry + 42);

      g.textAlign = 'left';
      g.font = '700 25px Fredoka, sans-serif';
      g.fillStyle = pl.winner ? '#fff8df' : '#d8efea';
      g.fillText(pl.name, cx + 74, ry + 34);
      g.fillStyle = pl.col;
      roundRectPath(g, cx + 74, ry + 52, 46, 6, 3);
      g.fill();

      // 5 Frame Boxes
      g.textAlign = 'center';
      for (var f = 0; f < 5; f++) {
        var bx = cx + 162 + f * 64;
        var by = ry + 13;
        roundRectPath(g, bx, by, 56, 56, 10);
        g.fillStyle = pl.winner ? '#215a5d' : '#18474c';
        g.fill();
        g.strokeStyle = 'rgba(255, 245, 215, 0.18)';
        g.lineWidth = 1;
        g.beginPath(); g.moveTo(bx + 5, by + 28); g.lineTo(bx + 51, by + 28); g.stroke();

        var fm = pl.frames[f];
        g.font = '700 ' + (fm[1] && fm[1].length > 1 ? '14' : '16') + 'px Fredoka, sans-serif';
        if (fm[1]) {
          g.fillStyle = '#fff5dd';
          g.fillText(fm[0], bx + (fm[1].length > 1 ? 13 : 16), by + 16);
          g.fillStyle = fm[1].indexOf('/') >= 0 ? '#80f0dc' : '#d8e8e2';
          g.fillText(fm[1], bx + (fm[1].length > 1 ? 37 : 40), by + 16);
        } else {
          g.fillStyle = fm[0] === 'X' ? '#ffd863' : '#fff5dd';
          g.fillText(fm[0], bx + 28, by + 16);
        }
        g.font = '700 19px Fredoka, sans-serif';
        g.fillStyle = pl.winner ? '#ffe58f' : '#eef8f5';
        g.fillText(String(fm[2]), bx + 28, by + 43);
      }

      // Big Tabular Total
      g.font = '700 40px Fredoka, sans-serif';
      g.fillStyle = pl.winner ? '#ffd863' : '#e5f5f1';
      g.fillText(pl.total, cx + 522, ry + 42);
    }

    // Warm celebration highlight footer inside card
    g.textAlign = 'left';
    g.font = '600 18px Fredoka, sans-serif';
    g.fillStyle = '#9ce8dc';
    g.fillText('Mina wins by 23 points  ·  3 strikes rolled!', cx + 30, cy + 314);

    // Next step CTA pill right beneath the card (inside 90% safe zone: y+h = 656 <= 684!)
    drawPill(g, cx + 278, cy + ch + 22, 300, 56, '#f26b7a', '#d43f56', '#8d2034', 'Play Again  ·  Press OK', '#fff9ee', 23);
    g.restore();
  }

  // --- Scene 5: Standalone 13-Joint Figure in 5 Required Poses ---
  function renderPosesSheet(g, t) {
    // Clean sunlit toy-studio backdrop (warm sand-to-cream studio sweep so zero-gap shading shines!)
    var bg = g.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#dff4f5');
    bg.addColorStop(0.55, '#fff6e4');
    bg.addColorStop(0.76, '#f4d9ad');
    bg.addColorStop(1, '#e4be88');
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);

    // Subtle sunlit radial glow behind studio stage
    var sun = g.createRadialGradient(960, 120, 20, 960, 120, 520);
    sun.addColorStop(0, 'rgba(255, 248, 214, 0.72)');
    sun.addColorStop(1, 'rgba(255, 248, 214, 0)');
    g.fillStyle = sun;
    g.fillRect(0, 0, W, H);

    // Soft studio horizon floor line
    g.fillStyle = 'rgba(182, 134, 82, 0.16)';
    g.fillRect(0, 534, W, 2);

    // Header (inside 90% safe zone!)
    drawSculptedText(g, '13-JOINT TOY PUPPET · FIVE CAMERA POSES', 640, 74, '400 42px "Lilita One", sans-serif', '#1b5861', '#113c44', '#ffffff', 3, null, 0, 'center');
    g.font = '600 19px Fredoka, sans-serif';
    g.fillStyle = '#5c4632';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('11 pre-rendered 3D PBR parts with 3-slice spherical ball-joints — bends live with zero joint gaps', 640, 118);

    var bob = Math.sin(t * 2.4) * 0.03;
    var poses = [
      {
        label: '1. Arms Up',
        sub: 'Full overhead reach',
        face: 'cheer',
        x: 158,
        pts: buildPose(158, 540, 0.84, {
          lean: 0,
          lUp: 2.55 + bob, lFore: 2.88,
          rUp: 2.55 - bob, rFore: 2.88
        })
      },
      {
        label: '2. Throw',
        sub: 'Bowling release swing',
        face: 'aim',
        holdingHand: 1,
        x: 398,
        pts: buildPose(398, 540, 0.84, {
          lean: 0.22, duck: 0.26, strideX: 18,
          lUp: 1.05, lFore: 1.48,
          rUp: 0.52, rFore: 1.25
        })
      },
      {
        label: '3. Lean',
        sub: 'Side tilt + balance',
        face: 'happy',
        x: 642,
        pts: buildPose(642, 540, 0.84, {
          lean: 0.34, strideX: 14,
          lUp: 0.85, lFore: 0.38,
          rUp: 1.62, rFore: 2.34,
          rKneeX: 12
        })
      },
      {
        label: '4. Sit on a Stool',
        sub: 'Seated mode (no legs)',
        face: 'happy',
        seated: true,
        x: 882,
        pts: buildPose(882, 544, 0.84, {
          sits: true, lean: 0.02,
          lUp: 0.44, lFore: -0.22,
          rUp: 0.44, rFore: -0.22
        })
      },
      {
        label: '5. Duck',
        sub: 'Deep crouch + tight bends',
        face: 'oops',
        x: 1120,
        pts: buildPose(1120, 540, 0.84, {
          duck: 0.96, lean: 0.04,
          lUp: 0.88, lFore: -1.18,
          rUp: 0.88, rFore: -1.18
        })
      }
    ];

    for (var i = 0; i < poses.length; i++) {
      var p = poses[i];
      drawToyPuppet(g, 'coral', p.pts, {
        scale: 0.84,
        face: p.face,
        seated: !!p.seated,
        holdingHand: p.holdingHand !== undefined ? p.holdingHand : -1,
        shadowY: 546,
        showJoints: state.showJoints
      });

      // Clean sculpted wooden-style label pill underneath each pose (inside 90% safe zone!)
      drawPill(g, p.x - 94, 582, 188, 42, '#1d646b', '#13464c', '#0b2d31', p.label, '#fff7e0', 18);
      g.font = '600 14px Fredoka, sans-serif';
      g.fillStyle = '#6c4d32';
      g.textAlign = 'center';
      g.fillText(p.sub, p.x, 646);
    }
  }

  // --- Transition 3 -> 4: Warm Golden Sunset Wave Wipe ---
  function drawGoldenWaveWipe(g, p) {
    // p in 0..1: warm sunset-gold & hibiscus curtain sweeps cleanly left-to-right!
    if (p <= 0 || p >= 1) return;
    g.save();
    var center = lerp(-240, W + 240, easeInOutCubic(p));
    var halfBand = 190;
    var gr = g.createLinearGradient(center - halfBand, 0, center + halfBand, 0);
    gr.addColorStop(0, 'rgba(255, 196, 86, 0)');
    gr.addColorStop(0.35, 'rgba(255, 198, 92, 0.92)');
    gr.addColorStop(0.5, 'rgba(255, 244, 196, 0.98)');
    gr.addColorStop(0.65, 'rgba(242, 122, 108, 0.92)');
    gr.addColorStop(1, 'rgba(242, 122, 108, 0)');
    g.fillStyle = gr;
    g.fillRect(center - halfBand, 0, halfBand * 2, H);

    // Sparkling golden petals riding the wipe edge
    for (var i = 0; i < 16; i++) {
      var px = center + Math.sin(i * 4.1 + p * 6) * 75;
      var py = (i / 15) * H;
      g.fillStyle = i % 2 === 0 ? '#fff9dc' : '#ffd24c';
      g.beginPath();
      g.arc(px, py, 5 + (i % 4) * 2.5, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  }

  // --- Master Frame Renderer (drives BOTH the 10.5s clip and individual scenes!) ---
  // Clip Timeline (0.0s .. 10.5s):
  //   0.00 .. 2.20s : Scene 1 Title (with gentle breathing & waving)
  //   2.20 .. 2.85s : Transition 1->2 (title glides out, gameplay HUD springs in)
  //   2.50 .. 7.70s : Scene 2 & 3 Gameplay Throw (hero throw at 4.35s) -> Strike (impact 5.95s, hero strike at 6.38s)
  //   7.55 .. 8.35s : Transition 3->4 (warm golden sunset wave wipe)
  //   7.95 .. 10.5s : Scene 4 Results for Two (hero results at 9.80s)
  function renderClipAt(g, t) {
    t = clamp(t, 0, CLIP_LEN);
    if (t < 2.50) {
      renderTitle(g, t, invLerp(2.05, 2.50, t));
    } else if (t < 7.95) {
      renderGameplayAndStrike(g, t - 2.50);
    } else {
      renderResults(g, t - 7.95);
    }
    // Smooth warm wave wipe bridging Strike -> Results
    if (t > 7.55 && t < 8.35) {
      drawGoldenWaveWipe(g, invLerp(7.55, 8.35, t));
    }
  }

  // --- Optional WebAudio Island Soundscape (gentle marimba + wood knock + strike chime) ---
  var audioCtx = null;
  var soundOn = false;
  var soundStage = 0;

  function playTone(freq, dur, type, vol, delay) {
    if (!audioCtx || !soundOn) return;
    var now = audioCtx.currentTime + (delay || 0);
    var osc = audioCtx.createOscillator();
    var gain = audioCtx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(vol || 0.14, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  function updateAudioCue(t) {
    if (!soundOn || !audioCtx) return;
    if (t < 0.2) soundStage = 0;
    if (t >= 0.25 && soundStage < 1) {
      soundStage = 1;
      // Warm island marimba greeting chord (C5-E5-G5-C6)
      [523.25, 659.25, 783.99, 1046.5].forEach(function (f, i) { playTone(f, 0.45, 'triangle', 0.10, i * 0.08); });
    }
    if (t >= 4.35 && soundStage < 2) {
      soundStage = 2;
      // Wooden whoosh + coconut roll thump
      playTone(170, 0.22, 'sine', 0.18, 0);
      playTone(125, 0.45, 'triangle', 0.12, 0.12);
    }
    if (t >= 5.95 && soundStage < 3) {
      soundStage = 3;
      // Bamboo pin crash + golden strike fanfare!
      [340, 480, 620, 410, 560].forEach(function (f, i) { playTone(f, 0.14, 'triangle', 0.14, i * 0.028); });
      [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach(function (f, i) { playTone(f, 0.65, 'sine', 0.11, 0.12 + i * 0.065); });
    }
    if (t >= 8.15 && soundStage < 4) {
      soundStage = 4;
      // Sunset celebration cadence
      [587.33, 739.99, 880.0, 1174.66].forEach(function (f, i) { playTone(f, 0.75, 'triangle', 0.09, i * 0.09); });
    }
  }

  // --- Draw-Call Instrumentation (exact count for performance budget report!) ---
  var drawCallCount = 0;
  function instrumentContext(ctx) {
    var tracked = [
      'drawImage', 'fill', 'stroke', 'fillRect', 'strokeRect', 'clearRect',
      'fillText', 'strokeText', 'arc', 'ellipse', 'moveTo', 'lineTo', 'quadraticCurveTo', 'bezierCurveTo'
    ];
    for (var i = 0; i < tracked.length; i++) {
      (function (name) {
        var orig = ctx[name];
        if (typeof orig !== 'function') return;
        ctx[name] = function () {
          drawCallCount += 1;
          return orig.apply(this, arguments);
        };
      })(tracked[i]);
    }
  }

  // --- App State & Controls ---
  var canvas = document.getElementById('stage');
  var ctx = canvas.getContext('2d');
  var statEl = document.getElementById('hud-stat');

  if (Q.bench === '1' || Q.count === '1') {
    instrumentContext(ctx);
  }

  var state = {
    mode: Q.scene || 'clip', // 'clip' | 'title' | 'throw' | 'strike' | 'results' | 'poses'
    t: Q.t ? parseFloat(Q.t) : 0,
    playing: Q.capture !== '1' && !Q.t,
    showJoints: Q.joints === '1',
    ready: false
  };

  function drawFrame() {
    drawCallCount = 0;
    var t0 = performance.now();
    ctx.clearRect(0, 0, W, H);

    if (state.mode === 'clip') {
      renderClipAt(ctx, state.t);
      updateAudioCue(state.t);
    } else if (state.mode === 'title') {
      renderTitle(ctx, state.t || 0.85, 0);
    } else if (state.mode === 'throw') {
      renderGameplayAndStrike(ctx, state.t || 1.85);
    } else if (state.mode === 'strike') {
      renderGameplayAndStrike(ctx, state.t || 3.88);
    } else if (state.mode === 'results') {
      renderResults(ctx, state.t || 1.85);
    } else if (state.mode === 'poses') {
      renderPosesSheet(ctx, state.t || 0.4);
    }

    var ms = performance.now() - t0;
    if (statEl && Q.capture !== '1') {
      statEl.textContent = (state.mode === 'clip' ? state.t.toFixed(2) + 's / ' + CLIP_LEN + 's' : state.mode) + ' · ' + ms.toFixed(1) + ' ms';
    }
    return { ms: ms, calls: drawCallCount };
  }

  // Expose deterministic frame render API for Playwright capture & 6x CPU throttle benchmark!
  root.__TRIAL_B = {
    isReady: function () { return state.ready; },
    render: function (mode, t, showJoints) {
      state.mode = mode;
      state.t = t;
      state.playing = false;
      if (typeof showJoints === 'boolean') state.showJoints = showJoints;
      return drawFrame();
    },
    CLIP_LEN: CLIP_LEN
  };

  var lastNow = 0;
  function tick(now) {
    if (!lastNow) lastNow = now;
    var dt = Math.min(0.05, (now - lastNow) / 1000);
    lastNow = now;
    if (state.playing) {
      state.t += dt;
      if (state.mode === 'clip' && state.t >= CLIP_LEN) {
        state.t = 0;
      }
      drawFrame();
    }
    root.requestAnimationFrame(tick);
  }

  function wireControls() {
    var map = {
      'btn-clip':    function () { state.mode = 'clip'; state.t = 0; state.playing = true; },
      'btn-title':   function () { state.mode = 'title'; state.t = 0.85; state.playing = true; },
      'btn-throw':   function () { state.mode = 'throw'; state.t = 1.85; state.playing = false; },
      'btn-strike':  function () { state.mode = 'strike'; state.t = 3.88; state.playing = false; },
      'btn-results': function () { state.mode = 'results'; state.t = 1.85; state.playing = true; },
      'btn-poses':   function () { state.mode = 'poses'; state.t = 0.4; state.playing = true; }
    };
    var ids = Object.keys(map);
    function setActive(id) {
      for (var i = 0; i < ids.length; i++) {
        var el = document.getElementById(ids[i]);
        if (el) el.className = ids[i] === id ? 'active' : '';
      }
    }
    for (var i = 0; i < ids.length; i++) {
      (function (id) {
        var el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('click', function () {
          setActive(id);
          map[id]();
          drawFrame();
        });
      })(ids[i]);
    }
    var jBtn = document.getElementById('btn-joints');
    if (jBtn) {
      jBtn.addEventListener('click', function () {
        state.showJoints = !state.showJoints;
        jBtn.className = state.showJoints ? 'active' : '';
        drawFrame();
      });
    }
    var sBtn = document.getElementById('btn-sound');
    if (sBtn) {
      sBtn.addEventListener('click', function () {
        soundOn = !soundOn;
        if (soundOn && !audioCtx) {
          var AC = root.AudioContext || root.webkitAudioContext;
          if (AC) audioCtx = new AC();
        }
        if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
        sBtn.textContent = soundOn ? 'Sound: On' : 'Sound: Off';
        sBtn.className = soundOn ? 'active' : '';
      });
    }
  }

  loadAssets(function () {
    // Pre-decode all bitmaps onto a tiny offscreen canvas once so zero scene transitions stall on decode!
    var warm = document.createElement('canvas');
    warm.width = 4; warm.height = 4;
    var wg = warm.getContext('2d');
    var keys = Object.keys(IMG);
    for (var wi = 0; wi < keys.length; wi++) {
      if (IMG[keys[wi]] && IMG[keys[wi]].complete && IMG[keys[wi]].width) {
        wg.drawImage(IMG[keys[wi]], 0, 0, 4, 4);
      }
    }
    var afterFonts = function () {
      state.ready = true;
      wireControls();
      drawFrame();
      if (Q.capture !== '1') {
        root.requestAnimationFrame(tick);
      }
    };
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(afterFonts);
    } else {
      afterFonts();
    }
  });
}(window));
