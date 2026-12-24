/* TV panel for Photo Reveal (`photo`).
 * Old-browser-safe ES5: var and function only, textContent only, no arrow functions or template strings.
 */
(function () {
  'use strict'

  /* Pixelation widths simulating 5 progressive sizes (16..1280) when ctx.photo() is not yet supplied. */
  var BLUR_SIZES = [12, 22, 42, 92, 256]
  var DISPLAY_SIZE = 512

  var root = null
  var ctx = null
  var drawnPhase = null
  var drawnStage = null
  var refs = null
  var loadedId = null
  var loadedImg = null
  var lastPhotoKey = null

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild)
  }

  function findPlayer(players, id) {
    for (var i = 0; i < players.length; i++) {
      if (players[i].id === id) return players[i]
    }
    return null
  }

  function stepLabel(step) {
    return 'Step ' + String(step + 1)
  }

  function paintBlurred(canvas, img, step) {
    if (!canvas || !img || !img.complete || img.naturalWidth === 0) return
    var size = BLUR_SIZES[step] || BLUR_SIZES[BLUR_SIZES.length - 1]
    var displayCtx = canvas.getContext('2d')
    if (!displayCtx) return
    displayCtx.clearRect(0, 0, canvas.width, canvas.height)
    if (size >= 256) {
      displayCtx.imageSmoothingEnabled = true
      displayCtx.drawImage(img, 0, 0, canvas.width, canvas.height)
      return
    }
    var tiny = document.createElement('canvas')
    tiny.width = size
    tiny.height = size
    var tinyCtx = tiny.getContext('2d')
    if (!tinyCtx) return
    tinyCtx.imageSmoothingEnabled = true
    tinyCtx.drawImage(img, 0, 0, size, size)
    displayCtx.imageSmoothingEnabled = true
    displayCtx.drawImage(tiny, 0, 0, size, size, 0, 0, canvas.width, canvas.height)
  }

  function updatePhotoFrame(frameEl, photoId, photoStep) {
    if (!frameEl || !photoId) return
    var key = String(photoId) + ':' + String(photoStep)
    if (key === lastPhotoKey) return
    lastPhotoKey = key

    /* Live photo path (supplied by p7.22): TV asks for photo(id, step) for step 0..4. */
    if (ctx && typeof ctx.photo === 'function') {
      var media = ctx.photo(photoId, photoStep)
      clear(frameEl)
      if (typeof media === 'string') {
        var img = document.createElement('img')
        img.className = 'photo-tv-img'
        img.alt = 'Mystery photo'
        img.src = media
        frameEl.appendChild(img)
      } else if (media && media.nodeType === 1) {
        media.className = media.className ? media.className + ' photo-tv-img' : 'photo-tv-img'
        frameEl.appendChild(media)
      }
      return
    }

    /* Drawn test picture fallback: stretch tiny offscreen canvas so blur clears step by step. */
    var canvas = frameEl.querySelector('canvas')
    if (!canvas) {
      clear(frameEl)
      canvas = document.createElement('canvas')
      canvas.className = 'photo-tv-canvas'
      canvas.width = DISPLAY_SIZE
      canvas.height = DISPLAY_SIZE
      canvas.setAttribute('aria-label', 'Mystery photo')
      frameEl.appendChild(canvas)
    }

    if (loadedId !== photoId || !loadedImg) {
      loadedId = photoId
      loadedImg = ctx.art('cards/' + photoId + '.svg', '')
      loadedImg.onload = function () {
        if (loadedId === photoId && refs && refs.photoFrame) {
          paintBlurred(refs.photoFrame.querySelector('canvas'), loadedImg, refs.currentStep)
        }
      }
    }
    if (loadedImg.complete && loadedImg.naturalWidth > 0) {
      paintBlurred(canvas, loadedImg, photoStep)
    }
  }

  function drawIntro(view) {
    clear(root)
    var stage = ctx.el('div', 'photo-tv-intro')
    var icon = ctx.art('icon.svg', 'Photo Reveal')
    icon.className = 'photo-tv-intro-icon'
    stage.appendChild(icon)
    stage.appendChild(ctx.el('p', 'photo-tv-eyebrow', 'Photo Reveal'))
    stage.appendChild(ctx.el('h1', 'photo-tv-intro-title', 'Who is it? Tap when you know!'))

    var ladder = view.pointsLadder || [6, 5, 4, 3, 2]
    var row = ctx.el('div', 'photo-tv-intro-steps')
    for (var i = 0; i < ladder.length; i++) {
      var chip = ctx.el('div', i === 0 ? 'photo-tv-intro-chip is-top' : 'photo-tv-intro-chip')
      chip.appendChild(ctx.el('span', 'photo-tv-intro-step', stepLabel(i)))
      chip.appendChild(ctx.el('span', 'photo-tv-intro-pts', '+' + String(ladder[i])))
      row.appendChild(chip)
    }
    stage.appendChild(row)
    stage.appendChild(ctx.el('p', 'photo-tv-intro-sub', String(view.total) + ' photos \u00b7 One tap per photo'))
    root.appendChild(stage)
    refs = { kind: 'intro' }
    lastPhotoKey = null
  }

  function drawBlur(view) {
    clear(root)
    var wrap = ctx.el('div', 'photo-tv-play')
    var main = ctx.el('div', 'photo-tv-main')

    var frameWrap = ctx.el('div', 'photo-tv-polaroid')
    var photoFrame = ctx.el('div', 'photo-tv-frame')
    frameWrap.appendChild(photoFrame)
    var caption = ctx.el('p', 'photo-tv-caption', 'Who is it? Tap when you know!')
    frameWrap.appendChild(caption)

    var side = ctx.el('div', 'photo-tv-side')
    var nowBox = ctx.el('div', 'photo-tv-now-box')
    nowBox.appendChild(ctx.el('span', 'photo-tv-now-label', 'Worth right now'))
    var nowVal = ctx.el('span', 'photo-tv-now-value', '+' + String(view.pointsNow) + ' pts')
    nowBox.appendChild(nowVal)
    side.appendChild(nowBox)

    var ladderEl = ctx.el('div', 'photo-tv-ladder')
    var ladder = view.pointsLadder || [6, 5, 4, 3, 2]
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
    var wrap = ctx.el('div', 'photo-tv-play is-reveal')
    var main = ctx.el('div', 'photo-tv-main')

    var frameWrap = ctx.el('div', 'photo-tv-polaroid is-reveal')
    var photoFrame = ctx.el('div', 'photo-tv-frame')
    frameWrap.appendChild(photoFrame)
    var answerEl = ctx.el('h1', 'photo-tv-answer', view.name || '')
    frameWrap.appendChild(answerEl)

    var side = ctx.el('div', 'photo-tv-side is-reveal')
    var headText = view.skipped
      ? 'Round skipped'
      : (view.winners && view.winners.length > 0 ? 'Who got it when' : 'Tough one!')
    side.appendChild(ctx.el('h2', 'photo-tv-winners-head', headText))

    var list = ctx.el('div', 'photo-tv-winners')
    var winners = view.winners || []
    if (winners.length === 0) {
      list.appendChild(ctx.el('p', 'photo-tv-nobody', view.skipped ? 'No points for this photo.' : 'Nobody spotted this one!'))
    } else {
      for (var i = 0; i < winners.length; i++) {
        var entry = winners[i]
        var player = findPlayer(view.players, entry.id)
        if (!player) continue
        var row = ctx.el('div', i === 0 ? 'photo-tv-winner is-fastest' : 'photo-tv-winner')
        var avatar = ctx.art(player.avatar, ctx.name(player))
        avatar.className = 'photo-tv-winner-avatar'
        row.appendChild(avatar)
        var meta = ctx.el('div', 'photo-tv-winner-meta')
        meta.appendChild(ctx.el('span', 'photo-tv-winner-name', ctx.name(player)))
        meta.appendChild(ctx.el('span', 'photo-tv-winner-when', stepLabel(entry.step)))
        row.appendChild(meta)
        row.appendChild(ctx.el('span', 'photo-tv-winner-pts', '+' + String(entry.points)))
        list.appendChild(row)
      }
    }
    side.appendChild(list)

    main.appendChild(frameWrap)
    main.appendChild(side)

    var stripSlot = ctx.el('div', 'photo-tv-strip')
    stripSlot.appendChild(ctx.strip({ points: view.points || {} }))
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
    var step = view.photoStep || 0
    var lastStep = step >= (view.stepCount || 5) - 1
    refs.currentStep = step
    updatePhotoFrame(refs.photoFrame, view.photoId, step)

    refs.caption.textContent = lastStep
      ? 'Last chance \u2014 tap now!'
      : (view.replaced && step === 0 ? 'Fresh photo \u2014 tap when you know!' : 'Who is it? Tap when you know!')
    refs.nowVal.textContent = '+' + String(view.pointsNow) + ' pts'
    refs.nowBox.className = lastStep ? 'photo-tv-now-box is-last' : 'photo-tv-now-box'

    for (var i = 0; i < refs.rungEls.length; i++) {
      var cls = 'photo-tv-rung'
      if (i < step) cls += ' is-past'
      else if (i === step) cls += ' is-now'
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
      if (view.phase === 'intro') drawIntro(view)
      else if (view.phase === 'blur') drawBlur(view)
      else if (view.phase === 'reveal') drawReveal(view)
      else {
        clear(root)
        refs = null
      }
    }
    if (view.phase === 'blur') refreshBlur(view)
    else if (view.phase === 'reveal' && refs && refs.kind === 'reveal') {
      clear(refs.stripSlot)
      refs.stripSlot.appendChild(ctx.strip({ points: view.points || {} }))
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
    },
    update: update,
    unmount: function () {
      refs = null
      drawnPhase = null
      drawnStage = null
      loadedId = null
      loadedImg = null
      lastPhotoKey = null
    }
  })
}())
