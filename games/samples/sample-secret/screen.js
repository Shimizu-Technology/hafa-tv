/* The TV's part of Secret Clue. The TV's browser is old: var, function and no arrow functions. */
(function () {
  'use strict'
  var root
  var ctx

  function find(players, id) {
    for (var i = 0; i < players.length; i++) if (players[i].id === id) return players[i]
    return null
  }

  function title(view) {
    if (view.step === 'write') return 'One of you knows the word. Type a clue!'
    if (view.step === 'vote') return 'Which clue is true?'
    return 'The word was ' + view.word
  }

  // Nobody types on the TV, so it can draw everything again each time.
  function update(view) {
    while (root.firstChild) root.removeChild(root.firstChild)
    root.appendChild(ctx.el('h1', 'secret-title', title(view)))
    var list = ctx.el('div', 'secret-list')
    for (var i = 0; i < view.entries.length; i++) {
      var entry = view.entries[i]
      var row = ctx.el('div', entry.right ? 'secret-entry is-right' : 'secret-entry')
      row.appendChild(ctx.el('span', 'secret-text', entry.text === null ? 'Hidden' : entry.text))
      var by = entry.by && find(view.players, entry.by)
      if (by) row.appendChild(ctx.el('span', 'secret-by', ctx.name(by)))
      list.appendChild(row)
    }
    root.appendChild(list)
    root.appendChild(ctx.strip({ done: view.done }))
  }

  HafaGames.add('sample-secret', {
    mount: function (to, tools) {
      root = to
      ctx = tools
    },
    update: update,
    unmount: function () {}
  })
}())
