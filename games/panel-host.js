/* Shows a new game's own panel, on a phone and on the TV (old-browser-safe style, shared by both).
 *
 *   panel = { mount(root, ctx), update(view), unmount() }
 *
 * - mount once, then update with every view, then unmount when the game is over.
 * - A panel that can't load or throws is put away and `problem()` is shown in its place. Nothing
 *   else on the page is touched, so End game, leaving and the connection keep working.
 */
(function (root) {
  'use strict'

  function createPanelHost(options) {
    var current = null

    function putAway(mine) {
      if (!mine.mounted) return
      mine.mounted = false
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

    function draw(mine) {
      if (mine !== current || mine.broken || !mine.panel) return
      try {
        if (!mine.mounted) {
          mine.mounted = true
          mine.panel.mount(mine.el, mine.ctx)
        }
        mine.panel.update(mine.view)
      } catch (error) {
        broke(mine, error)
      }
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
        var mine = { id: id, el: document.createElement('div'), view: view, panel: null, mounted: false, broken: false }
        mine.el.className = 'game-panel game-' + id
        mine.ctx = options.makeCtx(id, function () { return mine.view })
        current = mine
        options.load(id).then(function (panel) {
          mine.panel = panel
          draw(mine)
        }).catch(function (error) { broke(mine, error) })
      }
      current.view = view
      if (current.el.parentNode !== slot) slot.appendChild(current.el)
      draw(current)
    }

    return { show: show, hide: hide }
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
    return out
  }

  root.HafaPanels = { createPanelHost: createPanelHost, panelView: panelView }
}(typeof window !== 'undefined' ? window : this))
