/* TV panel for Photo Reveal (`photo`).
 * Old-browser-safe ES5: var and function only, textContent only, no arrow functions or template strings.
 */
(function () {
  'use strict'

  /* Fallback longest-side sizes matching p7.22 (12, 24, 48, 96 px for steps 0..3, then sharp). */
  var BLUR_SIZES = [12, 24, 48, 96, 512]
  var CANVAS_W = 768
  var CANVAS_H = 480
  var RETRY_DELAY_MS = 500
  var MAX_RETRIES = 10

  var STEP_NAMES = ['Blurriest', 'Clearing', 'Closer', 'Last chance']
  var WHEN_NAMES = ['In the blur!', 'While clearing', 'Up close', 'Last chance']

  var root = null
  var ctx = null
  var drawnPhase = null
  var drawnStage = null
  var refs = null
  var loadedId = null
  var loadedImg = null
  var lastPhotoKey = null
  var displayedPhotoId = null
  var lastLiveNode = null
  var loadSeq = 0
  var retryTimer = null

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild)
  }

  function clearRetry() {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  function findPlayer(players, id) {
    for (var i = 0; i < players.length; i++) {
      if (players[i].id === id) return players[i]
    }
    return null
  }

  function stepLabel(step) {
    return STEP_NAMES[step] || ('Step ' + String(step + 1))
  }

  function whenLabel(step) {
    return WHEN_NAMES[step] || ('Step ' + String(step + 1))
  }

  function colorSlotClass(player) {
    var slot = player && typeof player.colorSlot === 'number' ? (player.colorSlot % 8) : 0
    return 'photo-tv-slot-' + String(slot)
  }

  /* Draws the whole photo (never cropped) with a cheap soft blurred-edge mat for portrait or landscape. */
  function paintContained(canvas, img, step) {
    if (!canvas || !img || !img.complete || img.naturalWidth === 0 || img.naturalHeight === 0) return
    var displayCtx = canvas.getContext('2d')
    if (!displayCtx) return

    var w = canvas.width
    var h = canvas.height
    var iw = img.naturalWidth
    var ih = img.naturalHeight
    var scale = Math.min(w / iw, h / ih)
    var drawW = Math.round(iw * scale)
    var drawH = Math.round(ih * scale)
    var dx = Math.round((w - drawW) / 2)
    var dy = Math.round((h - drawH) / 2)

    displayCtx.clearRect(0, 0, w, h)

    /* Cheap soft edge fill using a tiny 12x9 offscreen stretch so portrait/landscape mats stay warm. */
    var bg = document.createElement('canvas')
    bg.width = 12
    bg.height = 9
    var bgCtx = bg.getContext('2d')
    if (bgCtx) {
      bgCtx.imageSmoothingEnabled = true
      bgCtx.drawImage(img, 0, 0, 12, 9)
      displayCtx.save()
      displayCtx.globalAlpha = 0.35
      displayCtx.imageSmoothingEnabled = true
      displayCtx.drawImage(bg, 0, 0, 12, 9, 0, 0, w, h)
      displayCtx.restore()
    }

    var target = BLUR_SIZES[step] || BLUR_SIZES[BLUR_SIZES.length - 1]
    if (target >= 512) {
      displayCtx.imageSmoothingEnabled = true
      displayCtx.drawImage(img, dx, dy, drawW, drawH)
      return
    }

    var tinyW = Math.max(4, Math.round(target * (iw >= ih ? 1 : iw / ih)))
    var tinyH = Math.max(4, Math.round(target * (ih >= iw ? 1 : ih / iw)))
    var tiny = document.createElement('canvas')
    tiny.width = tinyW
    tiny.height = tinyH
    var tinyCtx = tiny.getContext('2d')
    if (!tinyCtx) return
    tinyCtx.imageSmoothingEnabled = true
    tinyCtx.drawImage(img, 0, 0, tinyW, tinyH)
    displayCtx.imageSmoothingEnabled = true
    displayCtx.drawImage(tiny, 0, 0, tinyW, tinyH, dx, dy, drawW, drawH)
  }

  function swapLiveNode(frameEl, node, photoId) {
    clearRetry()
    clear(frameEl)
    frameEl.appendChild(node)
    displayedPhotoId = photoId
    lastLiveNode = node
  }

  /* Loads live photo(id, step) with retry on failure (~500 ms) while that step is still showing. */
  function loadLivePhoto(frameEl, photoId, photoStep, seq, attempt) {
    if (seq !== loadSeq || !refs || refs.photoFrame !== frameEl) return
    var media = ctx.photo(photoId, photoStep)

    function scheduleRetry() {
      if (seq !== loadSeq || !refs || refs.photoFrame !== frameEl) return
      if (attempt >= MAX_RETRIES) return
      clearRetry()
      retryTimer = setTimeout(function () {
        retryTimer = null
        loadLivePhoto(frameEl, photoId, photoStep, seq, attempt + 1)
      }, RETRY_DELAY_MS)
    }

    if (typeof media === 'string') {
      var nextImg = document.createElement('img')
      nextImg.className = 'photo-tv-img'
      nextImg.alt = 'Mystery photo'
      nextImg.onload = function () {
        if (seq !== loadSeq || !refs || refs.photoFrame !== frameEl) return
        swapLiveNode(frameEl, nextImg, photoId)
      }
      nextImg.onerror = scheduleRetry
      nextImg.src = media
      if (nextImg.complete && nextImg.naturalWidth > 0) {
        swapLiveNode(frameEl, nextImg, photoId)
      }
      return
    }

    if (media && media.nodeType === 1) {
      media.className = media.className ? media.className + ' photo-tv-img' : 'photo-tv-img'
      if (media.tagName === 'IMG') {
        if (media.complete && media.naturalWidth > 0) {
          swapLiveNode(frameEl, media, photoId)
        } else {
          media.onload = function () {
            if (seq !== loadSeq || !refs || refs.photoFrame !== frameEl) return
            swapLiveNode(frameEl, media, photoId)
          }
          media.onerror = scheduleRetry
        }
      } else {
        swapLiveNode(frameEl, media, photoId)
      }
      return
    }

    scheduleRetry()
  }

  function updatePhotoFrame(frameEl, photoId, photoStep) {
    if (!frameEl || !photoId) return
    var key = String(photoId) + ':' + String(photoStep)
    if (key === lastPhotoKey) return
    lastPhotoKey = key
    clearRetry()

    var isNewPhoto = displayedPhotoId !== photoId
    if (isNewPhoto) {
      /* Never leave a previous round's photo on screen for a new round. */
      clear(frameEl)
      displayedPhotoId = null
      lastLiveNode = null
    } else if (!frameEl.firstChild && lastLiveNode) {
      /* Keep the prior step visible across the blur->reveal frame rebuild until step 4 loads. */
      frameEl.appendChild(lastLiveNode)
    }

    var seq = ++loadSeq

    /* Live photo path (supplied by p7.22): TV asks for photo(id, step) with steps 0..3 (blur) or 4 (reveal). */
    if (ctx && typeof ctx.photo === 'function') {
      loadLivePhoto(frameEl, photoId, photoStep, seq, 0)
      return
    }

    /* Drawn test picture fallback: preserve full image aspect ratio (never cropped) with zero blank flash. */
    var canvas = frameEl.querySelector('canvas')
    if (!canvas) {
      clear(frameEl)
      canvas = document.createElement('canvas')
      canvas.className = 'photo-tv-canvas'
      canvas.width = CANVAS_W
      canvas.height = CANVAS_H
      canvas.setAttribute('aria-label', 'Mystery photo')
      frameEl.appendChild(canvas)
    }

    if (loadedId !== photoId || !loadedImg) {
      loadedId = photoId
      loadedImg = ctx.art('cards/' + photoId + '.svg', '')
      loadedImg.onload = function () {
        if (loadedId === photoId && refs && refs.photoFrame) {
          var targetCanvas = refs.photoFrame.querySelector('canvas')
          if (targetCanvas) {
            paintContained(targetCanvas, loadedImg, refs.currentStep)
            displayedPhotoId = photoId
          }
        }
      }
      loadedImg.onerror = function () {
        if (seq !== loadSeq || !refs || refs.photoFrame !== frameEl) return
        clearRetry()
        retryTimer = setTimeout(function () {
          retryTimer = null
          loadedId = null
          lastPhotoKey = null
          updatePhotoFrame(frameEl, photoId, photoStep)
        }, RETRY_DELAY_MS)
      }
    }
    if (loadedImg.complete && loadedImg.naturalWidth > 0) {
      paintContained(canvas, loadedImg, photoStep)
      displayedPhotoId = photoId
    }
  }

  function drawBlur(view) {
    clear(root)
    var wrap = ctx.el('div', 'photo-tv-play')
    var main = ctx.el('div', 'photo-tv-main')
    var prompt = view.prompt || 'Who is it?'

    var frameWrap = ctx.el('div', 'photo-tv-polaroid')
    var photoFrame = ctx.el('div', 'photo-tv-frame')
    frameWrap.appendChild(photoFrame)
    var caption = ctx.el('p', 'photo-tv-caption', prompt + ' Tap when you know!')
    frameWrap.appendChild(caption)

    var side = ctx.el('div', 'photo-tv-side')
    var nowBox = ctx.el('div', 'photo-tv-now-box')
    nowBox.appendChild(ctx.el('span', 'photo-tv-now-label', 'Up to'))
    var nowVal = ctx.el('span', 'photo-tv-now-value', '+' + String(view.pointsNow) + ' pts')
    nowBox.appendChild(nowVal)
    side.appendChild(nowBox)

    var ladderEl = ctx.el('div', 'photo-tv-ladder')
    var ladder = view.pointsLadder || [5, 4, 3, 2]
    var rungEls = []
    for (var i = 0; i < ladder.length; i++) {
      var rung = ctx.el('div', 'photo-tv-rung')
      rung.appendChild(ctx.el('span', 'photo-tv-rung-step', stepLabel(i)))
      rung.appendChild(ctx.el('span', 'photo-tv-rung-pts', '+' + String(ladder[i])))
      ladderEl.appendChild(rung)
      rungEls.push(rung)
    }
    side.appendChild(ladderEl)

    main.appendChild(frameWrap)
    main.appendChild(side)

    var stripSlot = ctx.el('div', 'photo-tv-strip')
    wrap.appendChild(main)
    wrap.appendChild(stripSlot)
    root.appendChild(wrap)

    refs = {
      kind: 'blur',
      photoFrame: photoFrame,
      caption: caption,
      nowBox: nowBox,
      nowVal: nowVal,
      rungEls: rungEls,
      stripSlot: stripSlot,
      currentStep: view.photoStep || 0
    }
    lastPhotoKey = null
  }

  function drawReveal(view) {
    clear(root)
    var winners = view.winners || []
    var compact = winners.length > 4

    var wrap = ctx.el('div', 'photo-tv-play is-reveal')
    var main = ctx.el('div', 'photo-tv-main')

    var frameWrap = ctx.el('div', compact ? 'photo-tv-polaroid is-reveal is-compact' : 'photo-tv-polaroid is-reveal')
    var photoFrame = ctx.el('div', 'photo-tv-frame')
    frameWrap.appendChild(photoFrame)
    var answerEl = ctx.el('h1', 'photo-tv-answer', view.name || '')
    frameWrap.appendChild(answerEl)

    var side = ctx.el('div', compact ? 'photo-tv-side is-reveal is-compact' : 'photo-tv-side is-reveal')
    var headText = view.skipped
      ? 'Round skipped'
      : (winners.length > 0 ? 'Who got it when' : 'Tough one!')
    side.appendChild(ctx.el('h2', 'photo-tv-winners-head', headText))

    var list = ctx.el('div', compact ? 'photo-tv-winners is-compact' : 'photo-tv-winners')
    var fastestStep = winners.length > 0 ? winners[0].step : null
    if (winners.length === 0) {
      list.appendChild(ctx.el('p', 'photo-tv-nobody', view.skipped ? 'No points for this photo.' : 'Nobody spotted this one!'))
    } else {
      for (var i = 0; i < winners.length; i++) {
        var entry = winners[i]
        var player = findPlayer(view.players, entry.id)
        if (!player) continue
        var rowCls = 'photo-tv-winner ' + colorSlotClass(player)
        if (entry.step === fastestStep) rowCls += ' is-fastest'
        if (compact) rowCls += ' is-compact'
        var row = ctx.el('div', rowCls)
        var avatar = ctx.art(player.avatar, ctx.name(player))
        avatar.className = 'photo-tv-winner-avatar'
        row.appendChild(avatar)
        var meta = ctx.el('div', 'photo-tv-winner-meta')
        meta.appendChild(ctx.el('span', 'photo-tv-winner-name', ctx.name(player)))
        meta.appendChild(ctx.el('span', 'photo-tv-winner-when', whenLabel(entry.step)))
        row.appendChild(meta)
        list.appendChild(row)
      }
    }
    side.appendChild(list)

    main.appendChild(frameWrap)
    main.appendChild(side)

    /* No per-round point badges on TV strip so Little players are never singled out. */
    var stripSlot = ctx.el('div', 'photo-tv-strip')
    stripSlot.appendChild(ctx.strip({}))
    wrap.appendChild(main)
    wrap.appendChild(stripSlot)
    root.appendChild(wrap)

    refs = {
      kind: 'reveal',
      photoFrame: photoFrame,
      stripSlot: stripSlot,
      currentStep: view.photoStep || 4
    }
    lastPhotoKey = null
    updatePhotoFrame(photoFrame, view.photoId, view.photoStep || 4)
  }

  function refreshBlur(view) {
    if (!refs || refs.kind !== 'blur') return
    var totalSteps = view.stepCount || 4
    var step = view.photoStep || 0
    var lastStep = step >= totalSteps - 1
    var prompt = view.prompt || 'Who is it?'
    refs.currentStep = step
    updatePhotoFrame(refs.photoFrame, view.photoId, step)

    refs.caption.textContent = lastStep
      ? prompt + ' Last chance!'
      : (view.replaced && step === 0 ? 'Fresh photo \u2014 ' + prompt : prompt + ' Tap when you know!')
    refs.nowVal.textContent = '+' + String(view.pointsNow) + ' pts'
    refs.nowBox.className = lastStep ? 'photo-tv-now-box is-last' : 'photo-tv-now-box'

    for (var i = 0; i < refs.rungEls.length; i++) {
      var cls = 'photo-tv-rung'
      if (i < step) cls += ' is-past'
      else if (i === step) cls += lastStep ? ' is-now is-last' : ' is-now'
      refs.rungEls[i].className = cls
    }

    clear(refs.stripSlot)
    refs.stripSlot.appendChild(ctx.strip({ done: view.done || [] }))
  }

  function update(view) {
    var needDraw = view.stageNumber !== drawnStage || view.phase !== drawnPhase
    if (needDraw) {
      drawnStage = view.stageNumber
      drawnPhase = view.phase
      if (view.phase === 'blur') drawBlur(view)
      else if (view.phase === 'reveal') drawReveal(view)
      else {
        clearRetry()
        clear(root)
        refs = null
      }
    }
    if (view.phase === 'blur') refreshBlur(view)
    else if (view.phase === 'reveal' && refs && refs.kind === 'reveal') {
      clear(refs.stripSlot)
      refs.stripSlot.appendChild(ctx.strip({}))
    }
  }

  HafaGames.add('photo', {
    mount: function (to, tools) {
      root = to
      ctx = tools
      drawnPhase = null
      drawnStage = null
      refs = null
      loadedId = null
      loadedImg = null
      lastPhotoKey = null
      displayedPhotoId = null
      lastLiveNode = null
      loadSeq = 0
      clearRetry()
    },
    update: update,
    unmount: function () {
      clearRetry()
      refs = null
      drawnPhase = null
      drawnStage = null
      loadedId = null
      loadedImg = null
      lastPhotoKey = null
      displayedPhotoId = null
      lastLiveNode = null
      loadSeq++
    }
  })
}())
