/* Shows a new game's own panel, on a phone and on the TV (old-browser-safe style, shared by both).
 *
 *   panel = { mount(root, ctx), update(view), unmount(), note(numbers)? }
 *
 * - mount once, then update with every view, then unmount when the game is over.
 * - On a phone, note(numbers) gets what a live round has for this player alone, and null when that's gone. It
 *   comes after the update() of its stage, and before the next stage's update() it's taken back. It's for showing
 *   only: a note that throws is written down and changes nothing else.
 * - Where the page has `again(id, wanted)`, a panel that didn't load is loaded again when that resolves.
 * - A panel that can't load or throws is put away and `problem()` is shown in its place. Nothing
 *   else on the page is touched, so End game, leaving and the connection keep working.
 * - With `stays: true` a panel that throws shows the last view it could draw instead, and tries again with the next
 *   one. problem() is shown only when there was none.
 */
(function (root) {
  'use strict'

  function createPanelHost(options) {
    var current = null

    function putAway(mine) {
      if (!mine.mounted) return
      mine.mounted = false
      mine.told = null
      try { mine.panel.unmount() } catch (_) {}
    }

    function broke(mine, error) {
      if (mine !== current || mine.broken) return
      mine.broken = true
      putAway(mine)
      while (mine.el.firstChild) mine.el.removeChild(mine.el.firstChild)
      mine.el.appendChild(options.problem())
      if (typeof console !== 'undefined') console.error('Panel ' + mine.id, error)
    }

    function tell(mine) {
      if (!mine.mounted || mine.told === mine.note) return
      mine.told = mine.note
      if (typeof mine.panel.note !== 'function') return
      try { mine.panel.note(mine.note) } catch (error) {
        if (typeof console !== 'undefined') console.error('Panel ' + mine.id + ', a note', error)
      }
    }

    // `stage` is the one it was for: an old one says nothing any more.
    function note(stage, numbers) {
      if (!current || current.view.stageNumber !== stage) return
      current.note = numbers
      tell(current)
    }

    function put(mine) {
      if (!mine.mounted) {
        while (mine.el.firstChild) mine.el.removeChild(mine.el.firstChild)
        mine.mounted = true
        mine.panel.mount(mine.el, mine.ctx)
      }
      mine.panel.update(mine.view)
    }

    // What was on, again. When the panel is too broken for that, from the beginning.
    function putBack(mine, error) {
      if (!options.stays || !mine.good) return false
      if (typeof console !== 'undefined') console.warn('Panel ' + mine.id + ', a view', error)
      mine.view = {}
      for (var key in mine.good) mine.view[key] = mine.good[key]
      if (typeof mine.good.timeLeftMs === 'number') mine.view.timeLeftMs = Math.max(0, mine.good.timeLeftMs - (Date.now() - mine.goodAt))
      for (var tries = 0; tries < 2; tries++) {
        try {
          put(mine)
          return true
        } catch (_) { putAway(mine) }
      }
      return false
    }

    function draw(mine) {
      if (mine !== current || !mine.panel || (mine.broken && !options.stays)) return
      mine.broken = false
      try {
        put(mine)
        mine.good = mine.view
        mine.goodAt = Date.now()
      } catch (error) {
        if (!putBack(mine, error)) {
          broke(mine, error)
          return
        }
      }
      tell(mine)
    }

    function load(mine) {
      options.load(mine.id).then(function (panel) {
        if (mine !== current) return
        while (mine.el.firstChild) mine.el.removeChild(mine.el.firstChild)
        mine.broken = false
        mine.panel = panel
        draw(mine)
      }, function (error) {
        broke(mine, error)
        if (!options.again) return
        options.again(mine.id, function () { return mine === current }).then(function () {
          if (mine === current) load(mine)
        })
      })
    }

    function hide() {
      var mine = current
      current = null
      if (!mine) return
      putAway(mine)
      if (mine.el.parentNode) mine.el.parentNode.removeChild(mine.el)
    }

    function show(slot, id, view) {
      if (!current || current.id !== id) {
        hide()
        var mine = { id: id, el: document.createElement('div'), view: view, panel: null, mounted: false, broken: false, note: null, told: null, good: null, goodAt: 0 }
        mine.el.className = 'game-panel game-' + id
        mine.ctx = options.makeCtx(id, function () { return mine.view })
        current = mine
        load(mine)
      }
      if (current.view.stageNumber !== view.stageNumber) {
        current.note = null
        tell(current)
      }
      current.view = view
      if (current.el.parentNode !== slot) slot.appendChild(current.el)
      draw(current)
    }

    return { show: show, hide: hide, note: note }
  }

  // What update() gets: the game's own view, and what the page adds to every game.
  function panelView(view) {
    var out = {}
    for (var key in view.panel) {
      if (Object.prototype.hasOwnProperty.call(view.panel, key)) out[key] = view.panel[key]
    }
    out.players = view.players || []
    out.stageNumber = view.stageNumber
    out.timeLeftMs = view.timeLeftMs
    if (view.you) out.you = view.you
    if (view.photo) out.photo = view.photo
    return out
  }

  root.HafaPanels = { createPanelHost: createPanelHost, panelView: panelView }
}(typeof window !== 'undefined' ? window : this))
