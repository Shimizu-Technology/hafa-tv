/* Hafa TV — p27.3 Trial B: Coconut Bowling (Soft, Rounded Toy World)
 * Pure 2D canvas, ES5-compatible, zero runtime libraries.
 * All 3D-shaded toy heads, torsos, props, and diorama backdrops are pre-rendered;
 * limbs render as one solid, continuous, directionally-lit volume (zero cap seams from 0 to 150 deg).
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
    'head_happy', 'head_aim', 'head_throw_look', 'head_cheer', 'head_oops',
    'torso', 'hand', 'foot'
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

  // --- Rich Directional Shading Ramps for Solid Limbs (matched smoothly to 3D vinyl head & torso!) ---
  function hexToRgb(hex) {
    var n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function mixRgb(a, b, t) {
    return 'rgb(' + Math.round(lerp(a[0], b[0], t)) + ',' + Math.round(lerp(a[1], b[1], t)) + ',' + Math.round(lerp(a[2], b[2], t)) + ')';
  }
  function buildSmoothRamp(stops, steps) {
    var rgbs = stops.map(hexToRgb);
    var out = [];
    for (var i = 0; i < steps; i++) {
      var u = i / (steps - 1);
      var scaled = u * (rgbs.length - 1);
      var idx = Math.min(rgbs.length - 2, Math.floor(scaled));
      var frac = scaled - idx;
      out.push(mixRgb(rgbs[idx], rgbs[idx + 1], frac));
    }
    return out;
  }

  var LIMB_RAMPS = {
    coral:  buildSmoothRamp(['#520b18', '#8c1528', '#c8243c', '#e84349', '#ff7b64', '#ffc794'], 10),
    lagoon: buildSmoothRamp(['#041f33', '#074066', '#0e70a1', '#2296c7', '#5ec7e6', '#bdf3fc'], 10)
  };

  // Single reusable offscreen scratch canvas for solid zero-seam volumetric limbs (zero per-frame GC!)
  var LIMB_BUF_SIZE = 360;
  var limbBuf = document.createElement('canvas');
  limbBuf.width = LIMB_BUF_SIZE;
  limbBuf.height = LIMB_BUF_SIZE;
  var lctx = limbBuf.getContext('2d');

  // --- ONE SOLID, CONTINUOUS, VELVETY 3D-SHADED LIMB ---
  // Draws p0 -> p1 -> p2 (plus integrated same-color paw at p2) as ONE single solid volume
  // clipped with source-atop, shaded smoothly with 14 velvety steps from lower-left shade to upper-right sun!
  // Zero overlapping balloon caps and zero toon banding at ANY angle from 0 to 150 degrees!
  function drawSolidLimb(g, colorName, p0, p1, p2, width, includeHand, thumbDir) {
    var ramp = LIMB_RAMPS[colorName] || LIMB_RAMPS.coral;
    var minX = Math.min(p0[0], p1[0], p2[0]);
    var maxX = Math.max(p0[0], p1[0], p2[0]);
    var minY = Math.min(p0[1], p1[1], p2[1]);
    var maxY = Math.max(p0[1], p1[1], p2[1]);
    var pad = width * 1.45 + 16;
    var bw = Math.min(LIMB_BUF_SIZE, Math.ceil((maxX - minX) + pad * 2));
    var bh = Math.min(LIMB_BUF_SIZE, Math.ceil((maxY - minY) + pad * 2));
    var ox = minX - pad;
    var oy = minY - pad;

    var x0 = p0[0] - ox, y0 = p0[1] - oy;
    var x1 = p1[0] - ox, y1 = p1[1] - oy;
    var x2 = p2[0] - ox, y2 = p2[1] - oy;

    // Soft plush curve fillet right through the joint p1
    var v1x = x0 - x1, v1y = y0 - y1;
    var v2x = x2 - x1, v2y = y2 - y1;
    var d1 = Math.hypot(v1x, v1y) || 1;
    var d2 = Math.hypot(v2x, v2y) || 1;
    var fLen = Math.min(width * 0.28, d1 * 0.25, d2 * 0.25);
    var qaX = x1 + (v1x / d1) * fLen, qaY = y1 + (v1y / d1) * fLen;
    var qbX = x1 + (v2x / d2) * fLen, qbY = y1 + (v2y / d2) * fLen;

    function traceLimb(c) {
      c.beginPath();
      c.moveTo(x0, y0);
      c.lineTo(qaX, qaY);
      c.quadraticCurveTo(x1, y1, qbX, qbY);
      c.lineTo(x2, y2);
    }

    function fillPaw(c, r, dx, dy) {
      if (!includeHand) return;
      c.beginPath();
      c.arc(x2 + dx, y2 + dy, r, 0, Math.PI * 2);
      c.fill();
      var ang = Math.atan2(y2 - y1, x2 - x1) + (thumbDir || 1) * 0.95;
      c.beginPath();
      c.arc(x2 + dx + Math.cos(ang) * r * 0.68, y2 + dy + Math.sin(ang) * r * 0.68, r * 0.44, 0, Math.PI * 2);
      c.fill();
    }

    lctx.clearRect(0, 0, LIMB_BUF_SIZE, LIMB_BUF_SIZE);
    lctx.save();
    lctx.lineCap = 'round';
    lctx.lineJoin = 'round';

    // 1. Solid outer silhouette in deepest shade-side tone (defines exact mask!)
    lctx.globalCompositeOperation = 'source-over';
    lctx.strokeStyle = ramp[0];
    lctx.fillStyle = ramp[0];
    lctx.lineWidth = width;
    traceLimb(lctx);
    lctx.stroke();
    fillPaw(lctx, width * 0.60, 0, 0);

    // 2. Smooth 14-step velvety 3D shading clipped STRICTLY inside the single solid silhouette!
    // World upper-right golden sun vector (+0.78, -0.62) stays locked at EVERY bend & rotation!
    lctx.globalCompositeOperation = 'source-atop';
    var sx = 0.78, sy = -0.62;
    var steps = ramp.length;
    for (var i = 1; i < steps; i++) {
      var u = i / (steps - 1); // 0..1 from shade to golden rim
      var wMul = lerp(0.96, 0.14, Math.pow(u, 1.15));
      var off = lerp(0.05, 0.44, Math.pow(u, 0.92));
      var pawMul = wMul * 0.61;
      lctx.save();
      lctx.translate(sx * width * off, sy * width * off);
      lctx.strokeStyle = ramp[i];
      lctx.fillStyle = ramp[i];
      lctx.lineWidth = width * wMul;
      traceLimb(lctx);
      lctx.stroke();
      fillPaw(lctx, width * pawMul, 0, 0);
      lctx.restore();
    }

    // 3. Soft socket ambient occlusion right where limb emerges from torso/shorts (p0)
    var ao = lctx.createRadialGradient(x0 - sx * width * 0.14, y0 - sy * width * 0.14, width * 0.1, x0, y0, width * 0.95);
    ao.addColorStop(0, 'rgba(34, 6, 14, 0.42)');
    ao.addColorStop(1, 'rgba(34, 6, 14, 0)');
    lctx.fillStyle = ao;
    lctx.beginPath();
    lctx.arc(x0, y0, width * 0.95, 0, Math.PI * 2);
    lctx.fill();

    lctx.restore();
    g.drawImage(limbBuf, 0, 0, bw, bh, ox, oy, bw, bh);
  }

  // --- 2D Canvas UI Helpers (Matte Soft-Clay & Warm Wood — ZERO dated glossy glass bars!) ---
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
    var gr = g.createRadialGradient(0, 0, 0.06, 0, 0, 1);
    gr.addColorStop(0, 'rgba(46, 22, 10, ' + (alpha || 0.44) + ')');
    gr.addColorStop(0.58, 'rgba(46, 22, 10, ' + ((alpha || 0.44) * 0.48) + ')');
    gr.addColorStop(1, 'rgba(46, 22, 10, 0)');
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

    g.fillStyle = 'rgba(26, 14, 8, 0.36)';
    g.fillText(text, x - 2, y + extrudeDepth + 5);

    for (var d = extrudeDepth; d >= 1; d--) {
      if (strokeColor && strokeW) {
        g.strokeStyle = extrudeColor;
        g.lineWidth = strokeW;
        g.strokeText(text, x, y + d);
      }
      g.fillStyle = extrudeColor;
      g.fillText(text, x, y + d);
    }

    if (strokeColor && strokeW) {
      g.strokeStyle = strokeColor;
      g.lineWidth = strokeW;
      g.strokeText(text, x, y);
    }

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
    roundRectPath(g, x - 3, y + 9, w, h, r + 4);
    g.fillStyle = 'rgba(32, 18, 10, 0.36)';
    g.fill();

    roundRectPath(g, x, y + 5, w, h, r + 2);
    g.fillStyle = '#63371c';
    g.fill();

    var woodG = g.createLinearGradient(x, y, x, y + h);
    woodG.addColorStop(0, '#eab671');
    woodG.addColorStop(0.5, '#cc8c4a');
    woodG.addColorStop(1, '#9e622f');
    roundRectPath(g, x, y, w, h, r + 2);
    g.fillStyle = woodG;
    g.fill();

    roundRectPath(g, x + 2, y + 2, w - 4, h - 4, r);
    g.strokeStyle = 'rgba(255, 244, 210, 0.45)';
    g.lineWidth = 2;
    g.stroke();

    var inset = 9;
    roundRectPath(g, x + inset, y + inset, w - inset * 2, h - inset * 2, Math.max(8, r - 6));
    g.fillStyle = '#143f46';
    g.fill();

    roundRectPath(g, x + inset + 1, y + inset + 1, w - inset * 2 - 2, h - inset * 2 - 2, Math.max(7, r - 7));
    g.strokeStyle = 'rgba(255, 240, 200, 0.14)';
    g.lineWidth = 1.5;
    g.stroke();

    var rivets = [
      [x + inset + 11, y + inset + 11],
      [x + w - inset - 11, y + inset + 11],
      [x + inset + 11, y + h - inset - 11],
      [x + w - inset - 11, y + h - inset - 11]
    ];
    for (var i = 0; i < rivets.length; i++) {
      g.fillStyle = '#523212';
      g.beginPath(); g.arc(rivets[i][0], rivets[i][1] + 1, 3.6, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#f7cb59';
      g.beginPath(); g.arc(rivets[i][0], rivets[i][1], 3.2, 0, Math.PI * 2); g.fill();
    }
    g.restore();
  }

  // Matte Soft-Clay Button/Badge: ONE rich flat matte tone + soft bevel lip + subtle warm edge (NO glossy streak!)
  function drawMatteBadge(g, x, y, w, h, fillCol, lipCol, text, textCol, fontSize, radius) {
    g.save();
    var r = radius || Math.min(20, h / 2);
    // Warm grounded drop shadow (shifted slightly down-left away from upper-right sun)
    roundRectPath(g, x - 2, y + 6, w, h, r);
    g.fillStyle = 'rgba(34, 18, 10, 0.28)';
    g.fill();

    // Solid matte underside bevel lip
    roundRectPath(g, x, y + 4, w, h, r);
    g.fillStyle = lipCol;
    g.fill();

    // Flat tactile matte clay surface
    roundRectPath(g, x, y, w, h, r);
    g.fillStyle = fillCol;
    g.fill();

    // Subtle soft warm matte rim edge
    roundRectPath(g, x + 1, y + 1, w - 2, h - 2, Math.max(4, r - 1));
    g.strokeStyle = 'rgba(255, 244, 214, 0.24)';
    g.lineWidth = 1.5;
    g.stroke();

    if (text) {
      g.font = '700 ' + (fontSize || 24) + 'px Fredoka, sans-serif';
      g.fillStyle = textCol || '#fff8e8';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(text, x + w / 2, y + h / 2 + 1);
    }
    g.restore();
  }

  // Carved Warm-Wood Banner Plaque (for TV gameplay prompts matching the wooden scoreboard!)
  function drawWoodBanner(g, x, y, w, h, text, textCol, fontSize) {
    drawWoodCard(g, x, y, w, h, 18);
    if (text) {
      g.save();
      g.font = '700 ' + (fontSize || 26) + 'px Fredoka, sans-serif';
      g.fillStyle = textCol || '#ffe484';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(text, x + w / 2, y + h / 2 + 1);
      g.restore();
    }
  }

  // --- 13-Joint Toy Character Renderer (Solid Directional Limbs + Cast Self-Shadows + Grounded Feet!) ---
  function drawToyPuppet(g, colorName, points, opts) {
    opts = opts || {};
    var a = points[1], b = points[2];
    if (!a || !b) return;

    var scale = opts.scale || 1.0;
    var face = opts.face || 'happy';
    var showJoints = !!opts.showJoints;
    var holdingHand = typeof opts.holdingHand === 'number' ? opts.holdingHand : -1;
    var holdingTrophy = !!opts.holdingTrophy;
    var seated = !!opts.seated;
    var leiLagX = (opts.leiLagX || 0) * scale;
    var leiLagRot = opts.leiLagRot || 0;
    var headLagRot = opts.headLagRot || 0;

    var sMid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
    var hL = points[7] || [a[0] * 0.8 + b[0] * 0.2, a[1] + 98 * scale];
    var hR = points[8] || [b[0] * 0.8 + a[0] * 0.2, b[1] + 98 * scale];
    var hMid = [(hL[0] + hR[0]) * 0.5, (hL[1] + hR[1]) * 0.5];

    var torsoLen = Math.max(42 * scale, Math.hypot(hMid[0] - sMid[0], hMid[1] - sMid[1]));
    var torsoAng = Math.atan2(sMid[0] - hMid[0], hMid[1] - sMid[1]);

    var k = colorName + '_';

    // 1. Grounded Directional Contact Shadows TOUCHING EACH SOLE (zero floating!)
    if (opts.shadowY) {
      // Soft wide ambient ground shadow cast slightly down-left (away from upper-right low sun!)
      softShadow(g, hMid[0] - 10 * scale, opts.shadowY + 2 * scale, (seated ? 88 : 82) * scale, 16 * scale, 0.30);
    }
    if (!seated) {
      for (var fs = 0; fs < 2; fs++) {
        var fp = points[11 + fs];
        if (!fp) continue;
        // If foot is lifted off ground (back-foot heel lift during throw!), shadow softens & stays on groundY
        var groundY = opts.shadowY ? Math.max(fp[1], opts.shadowY) : fp[1];
        var lift = Math.max(0, groundY - fp[1]);
        var contactAlpha = clamp(0.62 - lift / (55 * scale), 0.18, 0.62);
        softShadow(g, fp[0] + (fs === 0 ? -4 : 4) * scale, groundY + 1 * scale, (44 - lift * 0.15) * scale, (9.5 - lift * 0.04) * scale, contactAlpha);
      }
    }

    // 2. Optional turned-wood beach stool with tight foot-peg contact shadows
    if (seated && IMG.stool && IMG.stool.complete) {
      var stW = 198 * scale;
      var stH = stW * (IMG.stool.height / IMG.stool.width);
      var stY = hMid[1] - 24 * scale;
      softShadow(g, hMid[0] - 58 * scale, stY + stH - 12 * scale, 22 * scale, 7 * scale, 0.55);
      softShadow(g, hMid[0] + 58 * scale, stY + stH - 12 * scale, 22 * scale, 7 * scale, 0.55);
      g.drawImage(IMG.stool, hMid[0] - stW / 2, stY, stW, stH);
    }

    // 3. Solid Seamless Legs + Grounded Perspective Sneakers (ZERO white sliver, ZERO balloon caps!)
    var legW = 36 * scale;
    for (var side = 0; side < 2; side++) {
      var hip = side === 0 ? points[7] : points[8];
      var knee = points[9 + side];
      var foot = points[11 + side];
      if (!hip || !knee || !foot) continue;

      var hipIn = [lerp(hip[0], hMid[0], 0.14), hip[1] - 10 * scale];
      // End leg centerline well inside the sneaker collar so round endcap NEVER peeks under the flat sole!
      var ankle = [foot[0], foot[1] - 28 * scale];
      drawSolidLimb(g, colorName, hipIn, knee, ankle, legW, false, 0);

      var footImg = IMG[k + 'foot'];
      if (footImg && footImg.complete) {
        g.save();
        g.translate(foot[0], foot[1]);
        var flip = side === 0 ? -1 : 1;
        g.scale(flip, 1);
        var fw = 94 * scale;
        var fh = fw * (footImg.height / footImg.width);
        // Bottom of shaded tread sits EXACTLY on y = 0 (touching the contact shadow!)
        g.drawImage(footImg, -fw * 0.36, -fh * 0.88, fw, fh);
        g.restore();
      }
    }

    // Helper: decide whether an arm is behind torso (backswing / wide out) or in front (crossing chest / throwing forward)
    function armDrawsInFront(side) {
      var ha = points[5 + side];
      if (!ha) return false;
      if (side === 1 && opts.frontRightArm) return true;
      if (side === 0 && opts.frontLeftArm) return true;
      // If hand crosses inward toward torso centerline, draw over torso cleanly
      return Math.abs(ha[0] - sMid[0]) < 62 * scale && ha[1] > sMid[1] - 10 * scale;
    }

    var armW = 30 * scale;
    function drawFullArm(side) {
      var sh = points[1 + side];
      var el = points[3 + side];
      var ha = points[5 + side];
      if (!sh || !el || !ha) return;
      var shIn = [lerp(sh[0], sMid[0], 0.22), sh[1] + 8 * scale];

      // Subtle warm cast shadow onto torso when arm crosses in front!
      if (armDrawsInFront(side)) {
        g.save();
        g.strokeStyle = 'rgba(42, 10, 18, 0.22)';
        g.lineWidth = armW * 0.92;
        g.lineCap = 'round';
        g.lineJoin = 'round';
        g.beginPath();
        g.moveTo(shIn[0] - 8 * scale, shIn[1] + 9 * scale);
        g.lineTo(el[0] - 9 * scale, el[1] + 10 * scale);
        g.lineTo(ha[0] - 9 * scale, ha[1] + 10 * scale);
        g.stroke();
        g.restore();
      }

      // ONE SOLID CONTINUOUS ARM + SAME-COLOR PAW (zero cap seams at shoulder, elbow, or wrist!)
      drawSolidLimb(g, colorName, shIn, el, ha, armW, true, side === 0 ? -1 : 1);

      // Held coconut nestled cleanly in active hand
      if (holdingHand === side && IMG.coconut && IMG.coconut.complete) {
        var nutSize = 72 * scale;
        g.drawImage(IMG.coconut, 0, 0, 128, 128, ha[0] - nutSize * 0.46, ha[1] - nutSize * 0.44, nutSize, nutSize);
      }
    }

    // 4. Arms behind torso plane (drawn first so torso overlaps shoulder cleanly)
    if (!armDrawsInFront(0)) drawFullArm(0);
    if (!armDrawsInFront(1)) drawFullArm(1);

    // 5. Richly Shaded 3D Torso with cast head-shadow + secondary squash/stretch on lunge!
    var torsoImg = IMG[k + 'torso'];
    if (torsoImg && torsoImg.complete) {
      g.save();
      g.translate(sMid[0], sMid[1]);
      g.rotate(torsoAng);
      var tW = 178 * scale * (1 + clamp((104 * scale - torsoLen) / (280 * scale), 0, 0.14));
      var tH = (torsoLen + 46 * scale) * 1.15;
      g.drawImage(torsoImg, -tW / 2, -26 * scale, tW, tH);

      // Subtle cast shadow under the plumeria lei + chin on upper chest
      softShadow(g, -6 * scale, 18 * scale, 56 * scale, 16 * scale, 0.34);

      // 6. Sculpted 3D Plumeria Lei with secondary swing lag!
      if (IMG.lei && IMG.lei.complete) {
        g.save();
        g.translate(leiLagX, -4 * scale);
        g.rotate(leiLagRot);
        var lW = 138 * scale;
        var lH = lW * (IMG.lei.height / IMG.lei.width);
        g.drawImage(IMG.lei, -lW / 2, -20 * scale, lW, lH);
        g.restore();
      }
      g.restore();
    }

    // 7. Arms crossing in front of torso (e.g., bowling release arm / ducking arms!)
    if (armDrawsInFront(0)) drawFullArm(0);
    if (armDrawsInFront(1)) drawFullArm(1);

    // 8. Richly Shaded Expressive 3D Head seated snugly into collar & lei!
    var headImg = IMG[k + 'head_' + face] || IMG[k + 'head_happy'];
    if (headImg && headImg.complete) {
      var nose = points[0] || [sMid[0] + Math.sin(torsoAng) * 44 * scale, sMid[1] - Math.cos(torsoAng) * 44 * scale];
      var hx = lerp(sMid[0] + Math.sin(torsoAng) * 44 * scale, nose[0], 0.72);
      var hy = clamp(nose[1], sMid[1] - 66 * scale, sMid[1] - 32 * scale);
      g.save();
      g.translate(hx, hy);
      g.rotate(torsoAng * 0.55 + (opts.headNod || 0) + headLagRot);
      var hW = 176 * scale;
      var hH = hW * (headImg.height / headImg.width);
      g.drawImage(headImg, -hW / 2, -hH * 0.54, hW, hH);
      g.restore();
    }

    // Optional Golden Coconut Trophy hoisted cleanly above head & hair tuft
    if (holdingTrophy && IMG.trophy && IMG.trophy.complete && points[5] && points[6]) {
      var tx = (points[5][0] + points[6][0]) * 0.5;
      var handMidY = (points[5][1] + points[6][1]) * 0.5;
      var tw = 98 * scale;
      var th = tw * (IMG.trophy.height / IMG.trophy.width);
      g.drawImage(IMG.trophy, tx - tw / 2, handMidY - th * 0.94, tw, th);
    }

    // Optional diagnostic 13-joint overlay
    if (showJoints) {
      var bones = [[1,2],[1,3],[3,5],[2,4],[4,6],[1,7],[2,8],[7,8],[7,9],[9,11],[8,10],[10,12]];
      g.save();
      g.strokeStyle = 'rgba(255, 240, 120, 0.9)';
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

  // --- Kinematic 13-Joint Pose Builder ---
  function buildPose(cx, footY, scale, spec) {
    spec = spec || {};
    var lean = spec.lean || 0;
    var duck = spec.duck || 0;
    var sits = !!spec.sits;
    var s = scale;

    var hipY = footY - (sits ? 124 : lerp(118, 78, duck)) * s;
    var torsoH = (sits ? 98 : lerp(102, 84, duck)) * s;

    var hipShift = (spec.weightShift || 0) * s;
    var hipMid = [cx + hipShift + Math.sin(lean) * 14 * s, hipY];
    var shMid = [hipMid[0] + Math.sin(lean) * torsoH, hipMid[1] - Math.cos(lean) * torsoH];

    var shHalf = 48 * s;
    var hipHalf = 30 * s;
    var perpX = Math.cos(lean);
    var perpY = Math.sin(lean);

    var lSh = [shMid[0] - perpX * shHalf, shMid[1] - perpY * shHalf];
    var rSh = [shMid[0] + perpX * shHalf, shMid[1] + perpY * shHalf];
    var lHip = [hipMid[0] - perpX * hipHalf, hipMid[1] - perpY * hipHalf];
    var rHip = [hipMid[0] + perpX * hipHalf, hipMid[1] + perpY * hipHalf];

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
      lFoot = [cx - stanceW - strideX + (spec.lFootX || 0) * s, footY - (spec.lLift || 0) * s];
      rFoot = [cx + stanceW + strideX + (spec.rFootX || 0) * s, footY - (spec.rLift || 0) * s];
      var kneeOut = (10 + duck * 28) * s;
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
    var s = p[2] * 0.72;
    var airFade = clamp(1 - liftY / 2.6, 0.18, 1);
    softShadow(g, p[0] - 5 * s, p[1] + 2 * s, (26 + pitch01 * 28) * s * airFade, 9 * s * airFade, 0.42 * airFade);

    var frame = clamp(Math.round(pitch01 * 7), 0, 7);
    var fw = 144, fh = 216;
    var drawW = fw * s;
    var drawH = fh * s;

    g.save();
    g.translate(p[0], p[1] - liftY * 145 * p[2]);
    g.rotate(yawRad);
    g.drawImage(IMG.pin, frame * fw, 0, fw, fh, -drawW * 0.5, -drawH * 0.84, drawW, drawH);
    g.restore();
  }

  function drawCoconut3D(g, x, z, liftY, rollTurns, scaleMul) {
    if (!IMG.coconut || !IMG.coconut.complete) return;
    var p = projectLane(x, z);
    var s = p[2] * 0.94 * (scaleMul || 1);
    var airFade = clamp(1 - liftY / 2.0, 0.25, 1);
    softShadow(g, p[0] - 6 * s, p[1] + 3 * s, 46 * s * airFade, 13 * s * airFade, 0.48 * airFade);

    var frame = ((Math.floor(rollTurns * 16) % 16) + 16) % 16;
    var drawS = 104 * s;
    g.drawImage(IMG.coconut, frame * 128, 0, 128, 128, p[0] - drawS * 0.5, p[1] - drawS * 0.82 - liftY * 120 * p[2], drawS, drawS);
  }

  function drawOctopus3D(g, x, y, scale, mode, bounce) {
    var key = mode === 'cheer' ? 'octoCheer' : mode === 'watch' ? 'octoWatch' : 'octoIdle';
    var im = IMG[key];
    if (!im || !im.complete) return;
    var b = bounce || 0;
    var lift = Math.abs(b);
    // Tight grounded contact shadow right underneath tentacles (softens as it leaps!)
    softShadow(g, x - 6 * scale, y + 3 * scale, (78 - lift * 0.45) * scale, (16 - lift * 0.1) * scale, clamp(0.46 - lift * 0.008, 0.18, 0.46));
    var w = 188 * scale;
    var h = w * (im.height / im.width);
    var sqX = 1 + Math.sin(b * 0.22) * 0.05;
    var sqY = 1 / sqX;
    g.save();
    g.translate(x, y - lift);
    g.scale(sqX, sqY);
    g.drawImage(im, -w * 0.5, -h * 0.80, w, h);
    g.restore();
  }

  // --- TRUE 3D RIGID-BODY STRIKE SIMULATION (fly, collide, bounce, roll & settle — 3 hero pins fly TOWARD viewer!) ---
  var RACK = [];
  (function () {
    for (var row = 0; row < 4; row++) {
      for (var col = 0; col <= row; col++) {
        RACK.push([(col - row / 2) * 0.72, 8.2 + row * 0.68]);
      }
    }
  })();

  // Pre-simulate 180 substeps (3.0 seconds of real physics at 60 Hz) deterministically once at startup!
  var PIN_TRAJ = [];
  var BOUNCE_PUFFS = [];
  (function buildStrikePhysics() {
    // Initial explosive impulses — pins 0, 1, 2, 4 rocket dynamically including TOWARD the viewer (vz < 0)!
    var impulses = [
      { vx: -1.85, vz: -3.20, vy: 3.15, yawV: -7.2, pitchV: 5.2, delay: 0.00, restYaw: -1.35 }, // 1: HERO flying TOWARD viewer left!
      { vx: -2.45, vz:  0.85, vy: 2.85, yawV: -6.4, pitchV: 4.8, delay: 0.03, restYaw: -1.52 }, // 2: flies hard left
      { vx:  1.75, vz: -3.85, vy: 3.45, yawV:  7.8, pitchV: 5.6, delay: 0.02, restYaw:  1.28 }, // 3: HERO flying TOWARD viewer right!
      { vx: -2.75, vz:  1.35, vy: 2.25, yawV: -5.8, pitchV: 4.4, delay: 0.06, restYaw: -1.48 }, // 4: outer left
      { vx: -0.22, vz: -2.45, vy: 3.90, yawV:  6.2, pitchV: 6.1, delay: 0.04, restYaw:  1.62 }, // 5: CENTER ROCKET popping high & forward!
      { vx:  2.55, vz:  0.75, vy: 2.60, yawV:  6.5, pitchV: 4.9, delay: 0.05, restYaw:  1.42 }, // 6: flies hard right
      { vx: -2.30, vz:  1.55, vy: 1.95, yawV: -5.1, pitchV: 4.0, delay: 0.09, restYaw: -1.68 }, // 7: back left
      { vx: -1.15, vz:  1.20, vy: 2.55, yawV: -4.8, pitchV: 4.6, delay: 0.07, restYaw: -1.22 }, // 8: back mid-left
      { vx:  1.15, vz:  1.35, vy: 2.65, yawV:  5.2, pitchV: 4.7, delay: 0.07, restYaw:  1.38 }, // 9: back mid-right
      { vx:  2.40, vz:  1.15, vy: 2.10, yawV:  5.9, pitchV: 4.2, delay: 0.10, restYaw:  1.55 }  // 10: back right
    ];

    var dt = 1 / 60;
    var steps = 180;
    var state = [];
    for (var i = 0; i < 10; i++) {
      state.push({
        x: RACK[i][0], z: RACK[i][1], y: 0,
        vx: 0, vz: 0, vy: 0,
        yaw: 0, yawV: 0,
        pitchPhase: 0, pitchV: 0,
        active: false, bounces: 0
      });
    }

    for (var s = 0; s <= steps; s++) {
      var t = s * dt;
      var snap = [];
      for (var i = 0; i < 10; i++) {
        var p = state[i];
        var imp = impulses[i];
        if (!p.active && t >= imp.delay) {
          p.active = true;
          p.vx = imp.vx; p.vz = imp.vz; p.vy = imp.vy;
          p.yawV = imp.yawV; p.pitchV = imp.pitchV;
        }
        if (p.active) {
          p.x += p.vx * dt;
          p.z += p.vz * dt;
          p.y += p.vy * dt;
          p.vy -= 9.6 * dt; // Crisp playful gravity

          // Keep pins inside bamboo backstop (z <= 10.95) with real wooden bounce-back!
          if (p.z > 10.95) {
            p.z = 10.95;
            p.vz = -Math.abs(p.vz) * 0.48;
            p.vx *= 0.82;
          }
          // Keep pins rebounding playfully off the teak bumper rails (|x| <= 2.25)
          if (Math.abs(p.x) > 2.25) {
            p.x = Math.sign(p.x) * 2.25;
            p.vx = -p.vx * 0.45;
          }

          // Floor plank contact: bounce, lose energy, roll & settle cleanly on their sides!
          if (p.y <= 0) {
            p.y = 0;
            if (p.vy < -0.55) {
              p.vy = -p.vy * 0.40;
              p.bounces += 1;
              if (p.bounces <= 2) {
                BOUNCE_PUFFS.push({ t: t, x: p.x, z: p.z });
              }
            } else {
              p.vy = 0;
            }
            // Rolling friction on honey-oak wood planks
            p.vx *= 0.935;
            p.vz *= 0.935;
            p.yawV *= 0.88;
            p.pitchV *= 0.86;
          }

          p.yaw += p.yawV * dt;
          p.pitchPhase += p.pitchV * dt;

          // When nearly settled on the floor, smoothly ease into a realistic horizontal resting side-view
          // (pitch ~ 0.18..0.38 showing full lacquered pin body & coral stripes — NEVER a tiny end-on circle!)
          var spd = Math.hypot(p.vx, p.vz) + Math.abs(p.vy);
          var pitch01;
          if (p.y === 0 && spd < 1.1) {
            var restMix = clamp((1.1 - spd) / 1.1, 0, 1);
            p.yaw = lerp(p.yaw, imp.restYaw, restMix * 0.14);
            pitch01 = lerp(0.5 - 0.38 * Math.cos(p.pitchPhase), 0.22 + (i % 3) * 0.08, restMix);
          } else {
            // While airborne, oscillate cleanly across frames 1..6 so full side & red stripes tumble visibly!
            pitch01 = 0.14 + 0.72 * (0.5 - 0.5 * Math.cos(p.pitchPhase));
          }
          snap.push([p.x, p.z, p.y, pitch01, p.yaw]);
        } else {
          snap.push([p.x, p.z, 0, 0, 0]);
        }
      }
      PIN_TRAJ.push(snap);
    }
  })();

  function samplePins(simT) {
    var idx = clamp(Math.floor(simT * 60), 0, PIN_TRAJ.length - 1);
    return PIN_TRAJ[idx];
  }

  // --- Living Beach World FX (Rolling Waves, Sunbeams, Swaying Palm Light, Sparkles!) ---
  function drawLivingBeachFX(g, t, withSunbeams) {
    g.save();

    // 1. Gentle rolling turquoise wave crests & foam lines washing softly toward the beach
    for (var w = 0; w < 3; w++) {
      var phase = (t * 0.42 + w * 0.33) % 1;
      var wy = lerp(258, 304, phase);
      var wa = Math.sin(phase * Math.PI) * 0.42;
      g.strokeStyle = 'rgba(235, 255, 252, ' + wa + ')';
      g.lineWidth = 2.6 + (1 - phase) * 1.5;
      g.lineCap = 'round';
      // Left bay wave
      g.beginPath();
      g.moveTo(190, wy);
      g.quadraticCurveTo(385, wy - 4 + Math.sin(t * 2 + w) * 3, 610, wy + 2);
      g.stroke();
      // Right bay wave
      g.beginPath();
      g.moveTo(965, wy + 2);
      g.quadraticCurveTo(1065, wy - 3 + Math.cos(t * 2.2 + w) * 3, 1175, wy + 1);
      g.stroke();
    }

    // 2. Shimmering golden sunlit glints dancing on the turquoise lagoon
    for (var i = 0; i < 16; i++) {
      var sx = 240 + ((i * 79) % 880);
      var sy = 254 + (i % 5) * 11;
      var tw = 0.20 + 0.80 * Math.pow(Math.max(0, Math.sin(t * 2.9 + i * 1.7)), 3);
      g.fillStyle = 'rgba(255, 250, 222, ' + (tw * 0.62) + ')';
      g.beginPath();
      g.ellipse(sx, sy, 9 + (i % 3) * 5, 1.8, 0, 0, Math.PI * 2);
      g.fill();
    }

    // 3. Soft pulsing golden-hour sunbeams radiating from upper-right sun orb (living light!)
    if (withSunbeams) {
      var sunX = 852, sunY = 122;
      var pulse = 0.10 + 0.05 * Math.sin(t * 1.6);
      var beamG = g.createRadialGradient(sunX, sunY, 18, sunX, sunY, 440);
      beamG.addColorStop(0, 'rgba(255, 245, 200, ' + (pulse * 1.6) + ')');
      beamG.addColorStop(0.45, 'rgba(255, 218, 138, ' + (pulse * 0.75) + ')');
      beamG.addColorStop(1, 'rgba(255, 210, 120, 0)');
      g.fillStyle = beamG;
      g.beginPath();
      g.arc(sunX, sunY, 440, 0, Math.PI * 2);
      g.fill();

      // Subtle swaying dappled palm-frond light shadows on the left & right foreground sand
      var sway = Math.sin(t * 1.45) * 14;
      g.fillStyle = 'rgba(66, 38, 18, 0.08)';
      g.beginPath();
      g.ellipse(90 + sway, 465, 115, 24, -0.18, 0, Math.PI * 2);
      g.fill();
      g.beginPath();
      g.ellipse(1195 - sway * 0.8, 435, 95, 22, 0.22, 0, Math.PI * 2);
      g.fill();
    }

    // 4. Floating sunlit beach motes drifting in the coastal breeze
    for (var j = 0; j < 10; j++) {
      var mx = ((j * 137 + t * (16 + j * 2.4)) % 1200) + 40;
      var my = 120 + Math.sin(t * 1.1 + j * 2.1) * 42 + (j % 4) * 105;
      var ma = 0.20 + 0.18 * Math.sin(t * 2.4 + j);
      g.fillStyle = 'rgba(255, 240, 185, ' + ma + ')';
      g.beginPath();
      g.arc(mx, my, 2.5 + (j % 3) * 1.4, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  }

  function drawStrikeBurst(g, hitT, simT, cx, cy) {
    if (hitT <= 0) return;
    g.save();

    // 1. Expanding warm golden impact shockwave ring
    if (hitT < 0.62) {
      var rt = easeOutCubic(hitT / 0.62);
      g.strokeStyle = 'rgba(255, 232, 130, ' + (1 - rt) * 0.90 + ')';
      g.lineWidth = (1 - rt) * 16 + 2;
      g.beginPath();
      g.ellipse(cx, cy + 16, 42 + rt * 280, 20 + rt * 118, 0, 0, Math.PI * 2);
      g.stroke();
    }

    // 2. Soft radially-faded golden sunburst rays
    var rayAlpha = clamp(hitT / 0.12, 0, 1) * clamp(1 - (hitT - 1.25) / 0.75, 0, 1) * 0.44;
    if (rayAlpha > 0.01) {
      g.save();
      g.translate(cx, cy - 26);
      g.rotate(hitT * 0.35);
      var rayGrad = g.createRadialGradient(0, 0, 14, 0, 0, 410);
      rayGrad.addColorStop(0, 'rgba(255, 246, 192, ' + (rayAlpha * 1.15) + ')');
      rayGrad.addColorStop(0.55, 'rgba(255, 224, 118, ' + (rayAlpha * 0.55) + ')');
      rayGrad.addColorStop(1, 'rgba(255, 210, 96, 0)');
      g.fillStyle = rayGrad;
      for (var r = 0; r < 14; r++) {
        var a0 = (r / 14) * Math.PI * 2;
        g.beginPath();
        g.moveTo(0, 0);
        g.arc(0, 0, 410, a0, a0 + 0.14);
        g.closePath();
        g.fill();
      }
      g.restore();
    }

    // 3. Initial impact dust + dynamic bounce dust puffs where flying pins hit the oak planks!
    if (hitT < 0.85) {
      var pt = easeOutCubic(hitT / 0.85);
      for (var pi = 0; pi < 9; pi++) {
        var pxp = cx + (pi - 4) * 34 * (0.4 + pt * 0.95);
        var pyp = cy + 16 - pt * (26 + (pi % 3) * 16);
        var rad = (15 + (pi % 3) * 8) * (0.6 + pt * 0.9);
        g.fillStyle = 'rgba(255, 240, 200, ' + (1 - pt) * 0.45 + ')';
        g.beginPath(); g.arc(pxp, pyp, rad, 0, Math.PI * 2); g.fill();
      }
    }
    for (var bi = 0; bi < BOUNCE_PUFFS.length; bi++) {
      var bp = BOUNCE_PUFFS[bi];
      var age = simT - bp.t;
      if (age <= 0 || age > 0.45) continue;
      var bt = easeOutCubic(age / 0.45);
      var proj = projectLane(bp.x, bp.z);
      g.fillStyle = 'rgba(255, 238, 198, ' + (1 - bt) * 0.45 + ')';
      g.beginPath();
      g.ellipse(proj[0], proj[1] - bt * 12 * proj[2], (14 + bt * 24) * proj[2], (6 + bt * 8) * proj[2], 0, 0, Math.PI * 2);
      g.fill();
    }

    // 4. Tropical petals & golden confetti burst
    var confColors = ['#ffd447', '#f04a62', '#38d6c4', '#fff5d6', '#ff8e47', '#96e878'];
    for (var i = 0; i < 42; i++) {
      var ang = (i / 42) * Math.PI * 2 + Math.sin(i * 7.3) * 0.25;
      var spd = 175 + (i * 53 % 270);
      var life = hitT - (i % 5) * 0.016;
      if (life < 0) continue;
      var px = cx + Math.cos(ang) * spd * life * 0.85;
      var py = cy - 10 + Math.sin(ang) * spd * life * 0.55 - 175 * life + 280 * life * life;
      var alpha = clamp(1 - life / 1.7, 0, 1);
      if (alpha <= 0.02) continue;
      g.save();
      g.translate(px, py);
      g.rotate(life * (4 + (i % 5)) * (i % 2 ? 1 : -1));
      g.globalAlpha = alpha;
      g.fillStyle = confColors[i % confColors.length];
      if (i % 3 === 0) {
        g.beginPath(); g.ellipse(0, 0, 9.5, 5, 0, 0, Math.PI * 2); g.fill();
      } else {
        g.fillRect(-6, -3.5, 12, 7);
      }
      g.restore();
    }
    g.restore();
  }

  // --- Sofa-Legible Gameplay Wood Scoreboard (ALL readable TV labels >= 24px!) ---
  function drawScoreboard(g, x, y, strikeDone, strikePop) {
    var w = 376, h = 334;
    drawWoodCard(g, x, y, w, h, 22);

    // Active Bowler Header (40px name, 24px frame/roll!)
    g.fillStyle = '#e83d54';
    g.beginPath(); g.arc(x + 36, y + 48, 9, 0, Math.PI * 2); g.fill();
    g.font = '700 40px Fredoka, sans-serif';
    g.fillStyle = '#fff6df';
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillText('Mina', x + 56, y + 48);

    g.font = '600 24px Fredoka, sans-serif';
    g.fillStyle = '#9ceae0';
    g.fillText(strikeDone ? 'Frame 3 · Strike!' : 'Frame 3 · Roll 1', x + 28, y + 92);

    // 5-frame strip with bold 24px sofa-legible marks & scores!
    var marks = [
      ['X', '', 29],
      ['9', '/', 49],
      [strikeDone ? 'X' : '', '', strikeDone ? 79 : null],
      ['', '', null],
      ['', '', null]
    ];
    for (var i = 0; i < 5; i++) {
      var fx = x + 24 + i * 67;
      var fy = y + 122;
      var active = i === 2;
      roundRectPath(g, fx, fy, 60, 74, 10);
      g.fillStyle = active ? (strikeDone ? '#546b39' : '#26615c') : '#1a4c52';
      g.fill();
      if (active) {
        g.strokeStyle = '#ffd863';
        g.lineWidth = 2.5;
        g.stroke();
      }
      g.strokeStyle = 'rgba(255, 245, 215, 0.22)';
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(fx + 5, fy + 36); g.lineTo(fx + 55, fy + 36); g.stroke();

      g.textAlign = 'center';
      var m = marks[i];
      if (m[0]) {
        g.save();
        var pop = (i === 2 && strikeDone) ? (1 + strikePop * 0.35) : 1;
        g.translate(fx + (m[1] ? 18 : 30), fy + 19);
        g.scale(pop, pop);
        g.font = '700 24px Fredoka, sans-serif';
        g.fillStyle = (m[0] === 'X') ? '#ffd863' : '#fff5dd';
        g.fillText(m[0], 0, 0);
        g.restore();
      }
      if (m[1]) {
        g.font = '700 24px Fredoka, sans-serif';
        g.fillStyle = (m[1] === '/') ? '#82f0dc' : '#fff5dd';
        g.fillText(m[1], fx + 43, fy + 19);
      }
      if (m[2] !== null) {
        g.font = '700 24px Fredoka, sans-serif';
        g.fillStyle = (i === 2 && strikeDone) ? '#ffd863' : '#fff5dd';
        g.fillText(String(m[2]), fx + 30, fy + 56);
      }
    }

    // Divider
    g.strokeStyle = 'rgba(255, 242, 204, 0.18)';
    g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(x + 26, y + 214); g.lineTo(x + w - 26, y + 214); g.stroke();

    // 2-player standings (28px sofa-legible!)
    var rows = [
      { name: 'Mina', col: '#e83d54', score: strikeDone ? '79' : '49', active: true },
      { name: 'Koa',  col: '#1c96c7', score: '38', active: false }
    ];
    for (var r = 0; r < rows.length; r++) {
      var ry = y + 248 + r * 44;
      g.fillStyle = rows[r].col;
      g.beginPath(); g.arc(x + 36, ry, 7.5, 0, Math.PI * 2); g.fill();
      g.textAlign = 'left';
      g.font = (rows[r].active ? '700' : '600') + ' 28px Fredoka, sans-serif';
      g.fillStyle = rows[r].active ? '#ffd863' : '#e4f5f0';
      g.fillText(rows[r].name, x + 56, ry + 1);
      g.textAlign = 'right';
      g.font = '700 32px Fredoka, sans-serif';
      g.fillStyle = rows[r].active ? '#ffd863' : '#fff6df';
      g.fillText(rows[r].score, x + w - 28, ry + 1);
    }
  }

  // --- Matte Coastal-Teal Friendly Camera Silhouette Badge (24px readable label!) ---
  function drawCameraPill(g, x, y, posePts, t) {
    var w = 172, h = 128;
    g.save();
    roundRectPath(g, x - 2, y + 6, w, h, 20);
    g.fillStyle = 'rgba(20, 34, 38, 0.30)';
    g.fill();

    // Matte underside lip + flat coastal teal body (zero glossy overlay)
    roundRectPath(g, x, y + 4, w, h, 20);
    g.fillStyle = '#0c2d33';
    g.fill();
    roundRectPath(g, x, y, w, h, 20);
    g.fillStyle = '#154750';
    g.fill();
    roundRectPath(g, x + 1, y + 1, w - 2, h - 2, 19);
    g.strokeStyle = 'rgba(255, 240, 204, 0.28)';
    g.lineWidth = 2;
    g.stroke();

    // Friendly rounded live silhouette cleanly above status line
    if (posePts && posePts[1] && posePts[2]) {
      var sx = x + w * 0.5;
      var sy = y + 38;
      var refX = (posePts[1][0] + posePts[2][0]) * 0.5;
      var refY = (posePts[1][1] + posePts[2][1]) * 0.5;
      var sc = 0.20;
      function map(pt) {
        return [sx + (pt[0] - refX) * sc, sy + (pt[1] - refY) * sc];
      }
      g.strokeStyle = '#9ef3e2';
      g.fillStyle = '#9ef3e2';
      g.lineCap = 'round';
      g.lineJoin = 'round';

      var segs = [[1,3,6],[3,5,5.5],[2,4,6],[4,6,5.5],[7,9,6.5],[9,11,5.5],[8,10,6.5],[10,12,5.5]];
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
      g.beginPath(); g.arc(mn[0], mn[1] - 2, 9, 0, Math.PI * 2); g.fill();
    }

    // Crisp 24px status strip cleanly separated at bottom
    g.strokeStyle = 'rgba(255, 240, 200, 0.16)';
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(x + 14, y + h - 38); g.lineTo(x + w - 14, y + h - 38); g.stroke();
    var pulse = 0.72 + 0.28 * Math.sin(t * 5);
    g.fillStyle = 'rgba(92, 240, 178, ' + pulse + ')';
    g.beginPath(); g.arc(x + 42, y + h - 19, 6, 0, Math.PI * 2); g.fill();
    g.font = '700 24px Fredoka, sans-serif';
    g.fillStyle = '#effcf7';
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillText('Ready', x + 56, y + h - 18);
    g.restore();
  }

  // --- Aiming Glow Ribbon on the Lane ---
  function drawAimTrail(g, aimX, t) {
    g.save();
    for (var i = 1; i <= 7; i++) {
      var z = i * 0.96 + ((t * 1.4) % 0.96);
      if (z > 7.5) continue;
      var p = projectLane(aimX * (0.38 + 0.52 * z / 8), z);
      var a = clamp(1 - z / 8.5, 0.28, 0.92);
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
  // SCENE RENDERERS (1: Title, 2: Throw, 3: Strike, 4: Results, 5: Poses, 6: Bends)
  // =========================================================================

  function renderTitle(g, t, transOut) {
    if (IMG.bgLane && IMG.bgLane.complete) g.drawImage(IMG.bgLane, 0, 0, W, H);
    drawLivingBeachFX(g, t, true);

    // 10 gleaming bamboo pins standing in rack (ONE coconut only: held in Mina's hand!)
    for (var i = RACK.length - 1; i >= 0; i--) {
      drawPin3D(g, RACK[i][0], RACK[i][1], 0, 0, 0);
    }

    // Lively berry-coral octopus bouncing happily on the sunny right beach sand
    drawOctopus3D(g, 1160, 520, 0.88, 'idle', Math.sin(t * 3.4) * 6);

    var slide = easeInOutCubic(transOut || 0);
    var leftOff = -slide * 560;
    var alpha = 1 - slide;

    g.save();
    g.globalAlpha = alpha;
    g.translate(leftOff, 0);

    // Hero Toy-World Title Emblem
    g.save();
    g.translate(316, 118);
    g.rotate(-0.030 + Math.sin(t * 1.8) * 0.008);
    var glow = g.createRadialGradient(0, 10, 16, 0, 10, 235);
    glow.addColorStop(0, 'rgba(255, 242, 186, 0.56)');
    glow.addColorStop(1, 'rgba(255, 242, 186, 0)');
    g.fillStyle = glow;
    g.beginPath(); g.arc(0, 10, 235, 0, Math.PI * 2); g.fill();

    drawSculptedText(g, 'COCONUT', 0, -24, '400 78px "Lilita One", sans-serif', '#fffdf4', '#ffe9b2', '#632c12', 7, '#52220d', 11, 'center');
    drawSculptedText(g, 'BOWLING', 0, 44, '400 88px "Lilita One", sans-serif', '#ffe770', '#f5981f', '#5c260e', 8, '#4a1d0a', 12, 'center');
    g.restore();

    // Matte coastal-teal subtitle badge (26px sofa-legible!)
    drawMatteBadge(g, 140, 202, 352, 48, '#175760', '#0d363d', 'Swing an arm to roll!', '#fff5dd', 26, 16);

    // Rich Coral 13-joint toy character grounded firmly on warm golden sand, holding the ONE coconut & waving!
    var wave = Math.sin(t * 5.2) * 0.24;
    var breathe = Math.sin(t * 2.6) * 0.018;
    var heroPts = buildPose(314, 592, 0.85, {
      lean: -0.04 + breathe,
      lUp: 0.44, lFore: 0.22,
      rUp: 2.34 + wave * 0.45, rFore: 2.64 + wave
    });
    drawToyPuppet(g, 'coral', heroPts, {
      scale: 0.85,
      face: 'happy',
      holdingHand: 0,
      shadowY: 592,
      headNod: Math.sin(t * 2.6) * 0.04,
      leiLagX: -Math.cos(t * 2.6) * 3,
      leiLagRot: -Math.cos(t * 2.6) * 0.04,
      showJoints: state.showJoints
    });

    // Single clear matte coral clay CTA button (28px sofa-legible, inside inner 90%!)
    var pulseS = 1 + Math.sin(t * 3.8) * 0.018;
    g.save();
    g.translate(314, 648);
    g.scale(pulseS, pulseS);
    drawMatteBadge(g, -172, -30, 344, 60, '#d6334a', '#8c1a2c', 'Raise a hand to play', '#fff8ec', 28, 18);
    g.restore();

    g.restore();
  }

  function renderGameplayAndStrike(g, localT) {
    // Timeline inside gameplay+strike (localT: 0.0 .. 5.45s, corresponding to clip t = 2.50 .. 7.95s):
    //   0.00 .. 1.05s: Anticipation & wind-up (weight back on right foot, coconut pulled back low!)
    //   1.05 .. 1.82s: Explosive forward bowling swing & lunge onto planted front left foot!
    //   1.82s: BALL RELEASES VISIBLY FROM HAND! (Hero 02-throw.png at localT = 1.92s: big follow-through, head tracking ball!)
    //   1.82 .. 3.40s: Coconut rockets down the oak planks, camera pushes in dramatically (1.0x -> 1.70x)
    //   3.40s: IMPACT! 3-frame hit-stop + golden flash + camera punch, then juicy 0.40x slow-mo beat -> full bounce/roll/settle!
    //   (Hero 03-strike.png at localT = 4.02s: huge foreground & mid-lane flying pins, sunburst, dust puffs, confetti!)

    var releaseT = 1.80;
    var impactT = 3.40;
    var hitStop = 0.08;

    // Dramatic camera tracking push-in toward the pin deck!
    var zoomIn = smoothstep(invLerp(2.35, 3.55, localT));
    var camZoom = 1.0 + zoomIn * 0.68;
    var camFocusX = 835;
    var camFocusY = 398;

    var hitElapsed = localT - impactT;
    var shakeX = 0, shakeY = 0;
    if (hitElapsed > 0 && hitElapsed < 0.48) {
      var decay = Math.pow(1 - hitElapsed / 0.48, 2);
      shakeX = Math.sin(hitElapsed * 78) * 11 * decay;
      shakeY = Math.cos(hitElapsed * 64) * 8 * decay;
    }

    // --- 3-Beat Athletic Bowling Throw Kinematics (Anticipation -> Big Swing -> Follow-Through!) ---
    var windP   = smoothstep(invLerp(0.15, 1.05, localT));   // Wind-up backswing
    var swingP  = smoothstep(invLerp(1.05, 1.86, localT));   // Explosive lunge + arm whip
    var followP = smoothstep(invLerp(1.86, 2.48, localT));   // High follow-through & watch shot
    var cheerP  = smoothstep(invLerp(3.55, 4.05, localT));

    // Weight shifts back right on wind-up, then lunges forward onto the planted left foot!
    var weightShift = lerp(0, -14, windP) + lerp(0, 34, swingP);
    var leanAng = lerp(0.02, -0.14, windP) + lerp(0, 0.44, swingP) - followP * 0.06 - cheerP * 0.30;
    var duckAmt = lerp(0.08, 0.24, windP) + lerp(0, 0.26, swingP) * (1 - followP * 0.45);
    var backHeelLift = lerp(0, 26, swingP) * (1 - followP * 0.35); // Right back foot lifts as weight plants on front left foot!

    // Secondary motion lag: lei & head lag a fraction of a second behind torso acceleration!
    var swingVel = (swingP > 0.02 && swingP < 0.98) ? Math.sin(swingP * Math.PI) : 0;
    var leiLagX = -swingVel * 14 - followP * 5;
    var leiLagRot = -swingVel * 0.24;
    var headLagRot = -swingVel * 0.12;

    // Right throwing arm: pulls far back-down during wind-up, whips powerfully forward-and-up across release!
    var rUp   = lerp(0.35, -0.35, windP) + lerp(0, 1.82, swingP) + followP * 0.72 + cheerP * 0.4;
    var rFore = lerp(0.18, -0.10, windP) + lerp(0, 2.38, swingP) + followP * 0.48 + cheerP * 0.3;
    // Left balance arm sweeps wide backward during the lunge!
    var lUp   = lerp(0.42, 0.85, windP) + lerp(0, 0.92, swingP) + cheerP * 0.85;
    var lFore = lerp(0.24, 0.95, windP) + lerp(0, 1.18, swingP) + cheerP * 0.85;

    var bowlerPts = buildPose(682, 668, 0.90, {
      lean: leanAng,
      duck: duckAmt,
      weightShift: weightShift,
      strideX: lerp(6, 36, swingP),
      lFootX: lerp(0, -10, swingP),
      rFootX: lerp(0, 12, swingP),
      rLift: backHeelLift,
      lKneeX: lerp(0, 14, swingP),
      rKneeX: lerp(0, -10, swingP),
      lUp: lUp, lFore: lFore,
      rUp: rUp, rFore: rFore
    });

    // --- WORLD LAYER (with dramatic strike camera push & impact punch) ---
    g.save();
    g.translate(camFocusX + shakeX, camFocusY + shakeY);
    g.scale(camZoom, camZoom);
    g.translate(-camFocusX, -camFocusY);

    if (IMG.bgLane && IMG.bgLane.complete) g.drawImage(IMG.bgLane, 0, 0, W, H);
    drawLivingBeachFX(g, localT + 2.5, false);

    // Aiming ribbon fades cleanly right as the ball releases
    if (localT < releaseT + 0.12) {
      g.save();
      g.globalAlpha = 1 - smoothstep(invLerp(releaseT - 0.15, releaseT + 0.12, localT));
      drawAimTrail(g, 0.14, localT);
      g.restore();
    }

    // Slow-motion time curve for the ONE great strike moment:
    // 0.40x heroic slow-mo for the first 0.65s after hit-stop, then accelerates smoothly into full bounce, roll & settle!
    var rawAfter = hitElapsed <= hitStop ? 0 : (hitElapsed - hitStop);
    var simT = rawAfter <= 0 ? 0 : (rawAfter < 0.65 ? rawAfter * 0.42 : 0.273 + (rawAfter - 0.65) * 1.15);

    var pinsNow = samplePins(simT);
    var drawList = [];
    for (var i = 0; i < pinsNow.length; i++) {
      var pn = pinsNow[i];
      drawList.push({ type: 'pin', x: pn[0], z: pn[1], lift: pn[2], pitch: pn[3], yaw: pn[4] });
    }

    // Rolling 3D coconut visibly leaves Mina's right paw and accelerates into the 1-3 pocket!
    var ballState = null;
    if (localT >= releaseT) {
      var rollP = invLerp(releaseT, impactT, localT);
      var bx, bz, blift = 0, turns = 0;
      if (localT <= impactT) {
        var easeR = Math.pow(rollP, 0.88);
        // Launches cleanly in front of Mina's open right hand so ball & hand are 100% distinct!
        bx = lerp(0.28, 0.14, easeR);
        bz = lerp(1.55, 8.15, easeR);
        blift = Math.sin(clamp(rollP / 0.14, 0, 1) * Math.PI) * 0.18;
        turns = rollP * 4.2;
      } else {
        bx = 0.14 + simT * 0.28;
        bz = Math.min(10.8, 8.15 + simT * 3.1);
        turns = 4.2 + simT * 1.6;
      }
      if (bz < 11.2) {
        ballState = { type: 'ball', x: bx, z: bz, lift: blift, turns: turns };
        drawList.push(ballState);
      }
    }

    // Painter's depth sort (far z -> near z so foreground flying pins draw cleanly over back pins & ball!)
    drawList.sort(function (u, v) { return v.z - u.z; });
    for (var di = 0; di < drawList.length; di++) {
      var o = drawList[di];
      if (o.type === 'pin') drawPin3D(g, o.x, o.z, o.lift, o.pitch, o.yaw);
      else drawCoconut3D(g, o.x, o.z, o.lift, o.turns, 1.02);
    }

    // Crisp sunlit launch swoosh arc connecting Mina's open fingers to the just-released coconut!
    if (ballState && localT >= releaseT && localT < releaseT + 0.42 && bowlerPts[6]) {
      var bp0 = projectLane(ballState.x, ballState.z);
      var arcA = (1 - smoothstep(invLerp(releaseT + 0.18, releaseT + 0.42, localT))) * 0.85;
      g.save();
      g.strokeStyle = 'rgba(255, 232, 134, ' + arcA + ')';
      g.lineWidth = 6;
      g.lineCap = 'round';
      g.setLineDash([12, 10]);
      g.beginPath();
      g.moveTo(bowlerPts[6][0] + 6, bowlerPts[6][1] + 2);
      g.quadraticCurveTo((bowlerPts[6][0] + bp0[0]) * 0.5, Math.max(bowlerPts[6][1], bp0[1]) + 16, bp0[0] - 24, bp0[1] - 32 * bp0[2]);
      g.stroke();
      g.restore();
    }

    // Speed sparkles trailing behind rolling coconut
    if (localT > releaseT + 0.08 && localT < impactT + 0.04 && ballState) {
      for (var sp = 1; sp <= 5; sp++) {
        var zp = ballState.z - sp * 0.45;
        if (zp < 0.3) continue;
        var pp = projectLane(ballState.x + Math.sin(sp * 3.1) * 0.10, zp);
        g.fillStyle = 'rgba(255, 240, 175, ' + (0.60 - sp * 0.10) + ')';
        g.beginPath();
        g.arc(pp[0], pp[1] - 12 * pp[2], (7.5 - sp) * pp[2], 0, Math.PI * 2);
        g.fill();
      }
    }

    // Strike explosion sunburst, shockwave, bounce dust puffs & confetti!
    if (hitElapsed > 0) {
      var hitPt = projectLane(0.1, 8.7);
      drawStrikeBurst(g, hitElapsed, simT, hitPt[0], hitPt[1] - 22);
    }

    // Live 13-joint bowler on approach deck — head visibly turns to watch the ball down the lane!
    if (zoomIn < 0.94) {
      g.save();
      g.globalAlpha = 1 - smoothstep(invLerp(0.42, 0.90, zoomIn));
      drawToyPuppet(g, 'coral', bowlerPts, {
        scale: 0.90,
        face: localT >= releaseT - 0.12 ? 'throw_look' : 'aim',
        holdingHand: localT < releaseT ? 1 : -1,
        frontRightArm: true,
        shadowY: 668,
        headNod: lerp(0, 0.10, swingP),
        leiLagX: leiLagX,
        leiLagRot: leiLagRot,
        headLagRot: headLagRot,
        showJoints: state.showJoints
      });
      g.restore();
    }

    g.restore(); // end camera zoom transform

    // Warm golden impact flash (3 frames)
    if (hitElapsed >= 0 && hitElapsed < 0.18) {
      g.fillStyle = 'rgba(255, 244, 196, ' + (1 - hitElapsed / 0.18) * 0.36 + ')';
      g.fillRect(0, 0, W, H);
    }

    // --- SCREEN-SPACE OVERLAY LAYER (Matte/Wood UI, >= 24px Sofa Type, Inner 90% Safe Zone!) ---
    var octoMode = hitElapsed > 0.05 ? 'cheer' : 'watch';
    var octoBounce = hitElapsed > 0.05 ? Math.abs(Math.sin(hitElapsed * 9.5)) * 24 : Math.sin(localT * 3.8) * 4;
    var octoScale = hitElapsed > 0.05 ? 1.00 : 0.86;
    drawOctopus3D(g, hitElapsed > 0.05 ? 1152 : 1162, hitElapsed > 0.05 ? 556 : 522, octoScale, octoMode, octoBounce);

    // Compact Wood Scoreboard springing in from left
    var boardIn = easeOutBack(invLerp(0.0, 0.55, localT));
    var strikePop = hitElapsed > 0.08 ? Math.sin(clamp((hitElapsed - 0.08) / 0.4, 0, 1) * Math.PI) : 0;
    drawScoreboard(g, lerp(-400, 68, boardIn), 48, hitElapsed > 0.08, strikePop);

    // Friendly Matte Coastal Camera Badge (top-right, inside 90% safe zone)
    var camIn = easeOutBack(invLerp(0.05, 0.52, localT));
    drawCameraPill(g, lerp(1310, 1040, camIn), 48, bowlerPts, localT);

    // Carved Wooden Prompt Banner OR Hero "STRIKE!" Stamp!
    if (hitElapsed > 0.04) {
      var stScale = easeOutElastic(invLerp(0.04, 0.58, hitElapsed));
      g.save();
      g.translate(778, 132);
      g.scale(stScale, stScale);
      g.rotate(-0.035 + Math.sin(hitElapsed * 4) * 0.014);
      drawSculptedText(g, 'STRIKE!', 0, 0, '400 112px "Lilita One", sans-serif', '#fffbe0', '#ffbe2e', '#6d2a12', 9, '#561f0b', 14, 'center');
      drawMatteBadge(g, -110, 62, 220, 44, '#186c66', '#0e4541', 'ALL 10 PINS!', '#fff7e0', 24, 14);
      g.restore();
    } else if (localT < releaseT + 0.55) {
      var cueAlpha = smoothstep(invLerp(0.15, 0.45, localT)) * (1 - smoothstep(invLerp(releaseT + 0.25, releaseT + 0.55, localT)));
      g.save();
      g.globalAlpha = cueAlpha;
      var msg = localT < 1.15 ? 'Lean to aim · Swing!' : 'Nice throw!';
      drawWoodBanner(g, 560, 48, 344, 62, msg, '#ffe58a', 26);
      g.restore();
    }
  }

  function renderResults(g, localT) {
    if (IMG.bgResults && IMG.bgResults.complete) g.drawImage(IMG.bgResults, 0, 0, W, H);

    // Warm pulsing paper lantern halos + drifting celebratory tropical petals
    g.save();
    var lanterns = [[154,116],[234,138],[310,152],[392,163],[472,172],[556,177],[640,178],[724,176],[806,170],[888,162],[968,150],[1046,136],[1124,116]];
    for (var li = 0; li < lanterns.length; li++) {
      var glowR = 36 + Math.sin(localT * 2.8 + li) * 5;
      var lg = g.createRadialGradient(lanterns[li][0], lanterns[li][1], 4, lanterns[li][0], lanterns[li][1], glowR);
      lg.addColorStop(0, 'rgba(255, 232, 160, 0.36)');
      lg.addColorStop(1, 'rgba(255, 210, 120, 0)');
      g.fillStyle = lg;
      g.beginPath(); g.arc(lanterns[li][0], lanterns[li][1], glowR, 0, Math.PI * 2); g.fill();
    }
    var cCols = ['#ffd447', '#f04a62', '#52e0d0', '#fff4cc'];
    for (var ci = 0; ci < 20; ci++) {
      var cx = 90 + ((ci * 73 + Math.sin(localT * 1.4 + ci) * 28) % 1100);
      var cy = ((ci * 59 + localT * (38 + (ci % 4) * 14)) % 680);
      g.save();
      g.translate(cx, cy);
      g.rotate(localT * 2.2 + ci);
      g.fillStyle = cCols[ci % cCols.length];
      g.globalAlpha = 0.68;
      g.beginPath(); g.ellipse(0, 0, 6.5, 3.5, 0, 0, Math.PI * 2); g.fill();
      g.restore();
    }
    g.restore();

    // Sculpted Header tucked cleanly below lanterns
    var headIn = easeOutBack(invLerp(0.0, 0.55, localT));
    g.save();
    g.translate(640, lerp(-40, 102, headIn));
    drawSculptedText(g, 'BOWLING COMPLETE!', 0, 0, '400 62px "Lilita One", sans-serif', '#fffdf2', '#ffd966', '#693014', 6, '#51220c', 10, 'center');
    g.restore();

    // --- LEFT HALF: Live 3D Celebration Podiums (Feet planted flush in perspective on podium tops!) ---
    var pod1In = easeOutBack(invLerp(0.10, 0.68, localT));
    var pod2In = easeOutBack(invLerp(0.22, 0.78, localT));

    // 2nd Place Podium & Koa (vivid Lagoon blue!)
    var p2X = 486, p2BaseY = 638;
    var p2DeckY = p2BaseY - 76; // Center of 2nd podium wooden top deck!
    g.save();
    g.translate(0, (1 - pod2In) * 180);
    softShadow(g, p2X - 4, p2BaseY + 2, 110, 20, 0.42);
    if (IMG.podium2 && IMG.podium2.complete) {
      g.drawImage(IMG.podium2, p2X - 104, p2BaseY - 122, 208, 138);
    }
    var clap = Math.sin(localT * 7.5) * 0.22;
    var koaPts = buildPose(p2X, p2DeckY, 0.76, {
      lean: -0.04,
      lUp: 1.55 + clap, lFore: 1.95 - clap,
      rUp: 1.55 - clap, rFore: 1.95 + clap
    });
    drawToyPuppet(g, 'lagoon', koaPts, { scale: 0.76, face: 'happy', shadowY: p2DeckY, showJoints: state.showJoints });
    drawMatteBadge(g, p2X - 72, p2BaseY - 46, 144, 38, '#0f73a6', '#084769', '2ND · KOA', '#fff8ea', 24, 12);
    g.restore();

    // 1st Place Tall Podium & Mina (vivid Coral!) hoisting Golden Coconut Trophy!
    var p1X = 276, p1BaseY = 646;
    var p1DeckY = p1BaseY - 96; // Center of 1st podium wooden top deck!
    g.save();
    g.translate(0, (1 - pod1In) * 200);
    var aura = g.createRadialGradient(p1X, p1DeckY - 155, 18, p1X, p1DeckY - 155, 180);
    aura.addColorStop(0, 'rgba(255, 232, 130, 0.52)');
    aura.addColorStop(1, 'rgba(255, 232, 130, 0)');
    g.fillStyle = aura;
    g.beginPath(); g.arc(p1X, p1DeckY - 155, 180, 0, Math.PI * 2); g.fill();

    softShadow(g, p1X - 4, p1BaseY + 2, 122, 22, 0.44);
    if (IMG.podium1 && IMG.podium1.complete) {
      g.drawImage(IMG.podium1, p1X - 118, p1BaseY - 144, 236, 156);
    }
    var hop = Math.abs(Math.sin(localT * 4.2)) * 5;
    var minaPts = buildPose(p1X, p1DeckY - hop, 0.80, {
      lean: 0.01,
      lUp: 2.66, lFore: 3.16, lLen1: 58, lLen2: 58,
      rUp: 2.66, rFore: 3.16, rLen1: 58, rLen2: 58
    });
    drawToyPuppet(g, 'coral', minaPts, {
      scale: 0.80,
      face: 'cheer',
      holdingTrophy: true,
      shadowY: p1DeckY,
      showJoints: state.showJoints
    });
    drawMatteBadge(g, p1X - 82, p1BaseY - 52, 164, 40, '#f2b824', '#9e6809', '1ST · MINA', '#361a06', 24, 12);
    g.restore();

    // Rich berry-coral cheering octopus grounded cleanly on the wooden deck!
    drawOctopus3D(g, 126, 626, 0.78, 'cheer', Math.abs(Math.sin(localT * 6.5)) * 14);

    // --- RIGHT HALF: Sofa-Legible Carved Wooden Final Scorecard (ALL text >= 24px!) ---
    var cardIn = easeOutBack(invLerp(0.18, 0.75, localT));
    g.save();
    g.translate((1 - cardIn) * 420, 0);
    var cx = 602, cy = 196, cw = 608, ch = 384;
    drawWoodCard(g, cx, cy, cw, ch, 24);

    // Header (24px!)
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.font = '700 24px Fredoka, sans-serif';
    g.fillStyle = '#8be4d6';
    g.fillText('5 FRAMES', cx + 28, cy + 44);

    g.textAlign = 'center';
    g.fillStyle = '#ffd966';
    g.fillText('TOTAL', cx + 544, cy + 44);

    var players = [
      {
        place: '1', name: 'Mina', col: '#e83d54', winner: true, total: '97',
        frames: [['X','',29], ['X','',49], ['9','/',69], ['X','',88], ['9','–',97]]
      },
      {
        place: '2', name: 'Koa', col: '#1c96c7', winner: false, total: '74',
        frames: [['8','/',17], ['7','2',26], ['X','',45], ['8','1',54], ['9','/',74]]
      }
    ];

    for (var pi = 0; pi < players.length; pi++) {
      var pl = players[pi];
      var ry = cy + 76 + pi * 116;

      roundRectPath(g, cx + 22, ry, cw - 44, 102, 16);
      g.fillStyle = pl.winner ? 'rgba(255, 214, 92, 0.16)' : 'rgba(255, 255, 255, 0.05)';
      g.fill();
      if (pl.winner) {
        g.strokeStyle = 'rgba(255, 216, 99, 0.48)';
        g.lineWidth = 2;
        g.stroke();
      }

      // Rank badge + 30px Name
      g.fillStyle = pl.winner ? '#f5c038' : '#7ec2c9';
      g.beginPath(); g.arc(cx + 48, ry + 51, 17, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#182b2e';
      g.font = '700 24px Fredoka, sans-serif';
      g.textAlign = 'center';
      g.fillText(pl.place, cx + 48, ry + 52);

      g.textAlign = 'left';
      g.font = '700 30px Fredoka, sans-serif';
      g.fillStyle = pl.winner ? '#fff8df' : '#dff2ee';
      g.fillText(pl.name, cx + 76, ry + 43);
      g.fillStyle = pl.col;
      roundRectPath(g, cx + 76, ry + 64, 52, 7, 3.5);
      g.fill();

      // 5 Frame Boxes (24px marks & totals!)
      g.textAlign = 'center';
      for (var f = 0; f < 5; f++) {
        var bx = cx + 166 + f * 66;
        var by = ry + 13;
        roundRectPath(g, bx, by, 60, 76, 10);
        g.fillStyle = pl.winner ? '#1f595d' : '#16454a';
        g.fill();
        g.strokeStyle = 'rgba(255, 245, 215, 0.20)';
        g.lineWidth = 1;
        g.beginPath(); g.moveTo(bx + 5, by + 37); g.lineTo(bx + 55, by + 37); g.stroke();

        var fm = pl.frames[f];
        g.font = '700 24px Fredoka, sans-serif';
        if (fm[1]) {
          g.fillStyle = '#fff5dd';
          g.fillText(fm[0], bx + 18, by + 19);
          g.fillStyle = fm[1] === '/' ? '#80f0dc' : '#d8e8e2';
          g.fillText(fm[1], bx + 42, by + 19);
        } else {
          g.fillStyle = fm[0] === 'X' ? '#ffd863' : '#fff5dd';
          g.fillText(fm[0], bx + 30, by + 19);
        }
        g.fillStyle = pl.winner ? '#ffe58f' : '#eef8f5';
        g.fillText(String(fm[2]), bx + 30, by + 58);
      }

      // Big 44px Total
      g.font = '700 44px Fredoka, sans-serif';
      g.fillStyle = pl.winner ? '#ffd863' : '#e5f5f1';
      g.fillText(pl.total, cx + 544, ry + 52);
    }

    // Winner summary footer (25px!)
    g.textAlign = 'left';
    g.font = '600 25px Fredoka, sans-serif';
    g.fillStyle = '#9ce8dc';
    g.fillText('Mina wins by 23  ·  3 strikes!', cx + 28, cy + 344);

    // Matte coral clay CTA button (28px, inside 90% safe zone!)
    drawMatteBadge(g, cx + 292, cy + ch + 20, 316, 62, '#d6334a', '#8c1a2c', 'Play Again · OK', '#fff9ee', 28, 18);
    g.restore();
  }

  // --- Scene 5: Standalone 13-Joint Figure in 5 Required Poses ---
  function renderPosesSheet(g, t) {
    var bg = g.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#d8f0f2');
    bg.addColorStop(0.55, '#fff4de');
    bg.addColorStop(0.75, '#f0d09e');
    bg.addColorStop(1, '#dead74');
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);

    var sun = g.createRadialGradient(980, 110, 20, 980, 110, 520);
    sun.addColorStop(0, 'rgba(255, 246, 206, 0.72)');
    sun.addColorStop(1, 'rgba(255, 246, 206, 0)');
    g.fillStyle = sun;
    g.fillRect(0, 0, W, H);

    g.fillStyle = 'rgba(162, 112, 62, 0.20)';
    g.fillRect(0, 540, W, 2);

    drawSculptedText(g, '13-JOINT TOY PUPPET · FIVE CAMERA POSES', 640, 72, '400 44px "Lilita One", sans-serif', '#174e57', '#0f363d', '#ffffff', 3, null, 0, 'center');
    g.font = '600 24px Fredoka, sans-serif';
    g.fillStyle = '#5c412a';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('Solid directionally-lit limbs · zero cap seams · grounded perspective soles', 640, 120);

    var bob = Math.sin(t * 2.4) * 0.03;
    var poses = [
      {
        label: '1. Arms Up',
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
        face: 'throw_look',
        holdingHand: 1,
        frontRightArm: true,
        x: 398,
        pts: buildPose(398, 540, 0.84, {
          lean: 0.28, duck: 0.28, strideX: 20, weightShift: 16, rLift: 16,
          lUp: 1.15, lFore: 1.52,
          rUp: 0.65, rFore: 1.48
        })
      },
      {
        label: '3. Lean',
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
        label: '4. Sit on Stool',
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
        face: 'oops',
        frontLeftArm: true,
        frontRightArm: true,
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
        frontLeftArm: !!p.frontLeftArm,
        frontRightArm: !!p.frontRightArm,
        shadowY: 540,
        showJoints: state.showJoints
      });

      drawMatteBadge(g, p.x - 102, 588, 204, 48, '#175760', '#0d363d', p.label, '#fff7e0', 24, 14);
    }
  }

  // --- Scene 6: 0° to 150° Limb Bend Verification Strip (Proves ZERO cap seams at every bend!) ---
  function renderBendStrip(g) {
    var bg = g.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#eef7f8');
    bg.addColorStop(1, '#f7e6c9');
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);

    drawSculptedText(g, 'SOLID LIMB BEND CHECK · 0° TO 150°', 640, 68, '400 44px "Lilita One", sans-serif', '#174e57', '#0f363d', '#ffffff', 3, null, 0, 'center');
    g.font = '600 24px Fredoka, sans-serif';
    g.fillStyle = '#5c412a';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('Single continuous volume clipped with source-atop · upper-right sun · zero cap edges', 640, 114);

    var angles = [0, 30, 60, 90, 120, 150];
    var rows = [
      { name: 'coral',  y: 270, w: 34, hand: true,  label: 'Coral Arm' },
      { name: 'lagoon', y: 505, w: 38, hand: false, label: 'Lagoon Leg' }
    ];

    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      g.font = '700 24px Fredoka, sans-serif';
      g.fillStyle = '#184b52';
      g.textAlign = 'left';
      g.fillText(row.label, 84, row.y - 96);

      for (var i = 0; i < angles.length; i++) {
        var deg = angles[i];
        var rad = deg * Math.PI / 180;
        var cx = 166 + i * 192;
        var p0 = [cx - 42, row.y - 54];
        var p1 = [cx - 12, row.y + 12];
        // Base direction from p0 to p1, then bend inward by deg!
        var baseAng = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
        var seg2Ang = baseAng - rad;
        var len2 = 62;
        var p2 = [p1[0] + Math.cos(seg2Ang) * len2, p1[1] + Math.sin(seg2Ang) * len2];

        // Subtle studio backing tile
        roundRectPath(g, cx - 84, row.y - 78, 168, 174, 18);
        g.fillStyle = 'rgba(255, 252, 244, 0.72)';
        g.fill();
        g.strokeStyle = 'rgba(130, 98, 66, 0.22)';
        g.lineWidth = 1.5;
        g.stroke();

        drawSolidLimb(g, row.name, p0, p1, p2, row.w, row.hand, -1);

        if (r === 1) {
          drawMatteBadge(g, cx - 54, 628, 108, 44, '#175760', '#0d363d', deg + '°', '#fff7e0', 24, 12);
        }
      }
    }
  }

  // --- Transition 3 -> 4: Warm Golden Sunset Wave Wipe ---
  function drawGoldenWaveWipe(g, p) {
    if (p <= 0 || p >= 1) return;
    g.save();
    var center = lerp(-240, W + 240, easeInOutCubic(p));
    var halfBand = 190;
    var gr = g.createLinearGradient(center - halfBand, 0, center + halfBand, 0);
    gr.addColorStop(0, 'rgba(255, 196, 86, 0)');
    gr.addColorStop(0.35, 'rgba(255, 198, 92, 0.92)');
    gr.addColorStop(0.5, 'rgba(255, 244, 196, 0.98)');
    gr.addColorStop(0.65, 'rgba(222, 74, 86, 0.92)');
    gr.addColorStop(1, 'rgba(222, 74, 86, 0)');
    g.fillStyle = gr;
    g.fillRect(center - halfBand, 0, halfBand * 2, H);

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

  // --- Master Frame Renderer (0.0s .. 10.5s) ---
  function renderClipAt(g, t) {
    t = clamp(t, 0, CLIP_LEN);
    if (t < 2.50) {
      renderTitle(g, t, invLerp(2.05, 2.50, t));
    } else if (t < 7.95) {
      renderGameplayAndStrike(g, t - 2.50);
    } else {
      renderResults(g, t - 7.95);
    }
    if (t > 7.55 && t < 8.35) {
      drawGoldenWaveWipe(g, invLerp(7.55, 8.35, t));
    }
  }

  // --- Optional WebAudio Island Soundscape ---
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
      [523.25, 659.25, 783.99, 1046.5].forEach(function (f, i) { playTone(f, 0.45, 'triangle', 0.10, i * 0.08); });
    }
    if (t >= 4.30 && soundStage < 2) {
      soundStage = 2;
      playTone(170, 0.22, 'sine', 0.18, 0);
      playTone(125, 0.45, 'triangle', 0.12, 0.12);
    }
    if (t >= 5.90 && soundStage < 3) {
      soundStage = 3;
      [340, 480, 620, 410, 560].forEach(function (f, i) { playTone(f, 0.14, 'triangle', 0.14, i * 0.028); });
      [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach(function (f, i) { playTone(f, 0.65, 'sine', 0.11, 0.12 + i * 0.065); });
    }
    if (t >= 8.15 && soundStage < 4) {
      soundStage = 4;
      [587.33, 739.99, 880.0, 1174.66].forEach(function (f, i) { playTone(f, 0.75, 'triangle', 0.09, i * 0.09); });
    }
  }

  // --- Draw-Call Instrumentation (counts BOTH main canvas and offscreen limb buffer!) ---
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
    instrumentContext(lctx);
  }

  var state = {
    mode: Q.scene || 'clip',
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
      renderGameplayAndStrike(ctx, state.t || 2.12);
    } else if (state.mode === 'strike') {
      renderGameplayAndStrike(ctx, state.t || 4.35);
    } else if (state.mode === 'results') {
      renderResults(ctx, state.t || 1.85);
    } else if (state.mode === 'poses') {
      renderPosesSheet(ctx, state.t || 0.4);
    } else if (state.mode === 'bends') {
      renderBendStrip(ctx);
    }

    var ms = performance.now() - t0;
    if (statEl && Q.capture !== '1') {
      statEl.textContent = (state.mode === 'clip' ? state.t.toFixed(2) + 's / ' + CLIP_LEN + 's' : state.mode) + ' · ' + ms.toFixed(1) + ' ms';
    }
    return { ms: ms, calls: drawCallCount };
  }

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
      'btn-throw':   function () { state.mode = 'throw'; state.t = 2.12; state.playing = false; },
      'btn-strike':  function () { state.mode = 'strike'; state.t = 4.35; state.playing = false; },
      'btn-results': function () { state.mode = 'results'; state.t = 1.85; state.playing = true; },
      'btn-poses':   function () { state.mode = 'poses'; state.t = 0.4; state.playing = true; },
      'btn-bends':   function () { state.mode = 'bends'; state.t = 0; state.playing = false; }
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
    // Full-size pre-decode of backdrops & sprites into GPU cache once at boot so transitions never stall!
    var keys = Object.keys(IMG);
    for (var wi = 0; wi < keys.length; wi++) {
      var im = IMG[keys[wi]];
      if (im && im.complete && im.width) {
        ctx.drawImage(im, 0, 0, Math.min(W, im.width), Math.min(H, im.height));
      }
    }
    ctx.clearRect(0, 0, W, H);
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
