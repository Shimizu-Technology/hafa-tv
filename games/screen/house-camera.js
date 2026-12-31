// The house's camera on the TV ("The house camera" in games/camera/README.md): what a game says while it waits for it,
// and the small mark beside the list of games. ES5, like every script of the TV's page.
(function (root) {
  'use strict'

  var MARKS = { ready: 'Ready', on: 'On now', tap: 'Tap it once', stuck: 'Can\u2019t turn on', asleep: 'Asleep' }

  // The camera is on its way, or somebody has to do something with that one device. Never both.
  function wordsFor(view) {
    var house = view.house
    if (house.doing === 'asleep') return ['Open Hafa TV on the ' + house.name, 'It\u2019s the camera, and it\u2019s asleep']
    if (house.doing === 'tap') return ['Tap the ' + house.name, 'It asks for its camera once']
    if (house.doing === 'stuck') return ['Look at the ' + house.name, 'Its camera can\u2019t turn on yet']
    return ['The ' + house.name + ' is turning on', 'Stand in front of the TV']
  }

  // Set up once, it needs none of the pictures for setting up. Those are for a house without any, and for a new one,
  // as soon as nobody has to do anything with it first.
  function waits(view) {
    var house = view.house
    return Boolean(house) && (!house.isNew || (house.doing !== 'ready' && house.doing !== 'on'))
  }

  function keyOf(view, picture) {
    return ['house', view.house.name, view.house.doing, Boolean(picture), picture && picture.width > picture.height].join()
  }

  // Into the empty cover of the game. Returns where its picture goes, or null.
  function fill(cover, view, picture, tools) {
    var words = wordsFor(view)
    var place = null
    cover.className += ' house-cover is-' + view.house.doing
    if (picture) {
      var film = tools.el('div', 'house-film' + (picture.width > picture.height ? ' is-lying' : ''))
      film.appendChild(tools.drawn(picture.width, picture.height, function (c) { place = c }))
      cover.appendChild(film)
    } else {
      var device = tools.el('div', 'house-device')
      device.setAttribute('aria-hidden', 'true')
      device.appendChild(tools.el('span', 'house-lens'))
      cover.appendChild(device)
    }
    cover.appendChild(tools.el('div', 'house-title', words[0]))
    cover.appendChild(tools.el('div', 'house-more', words[1]))
    cover.appendChild(tools.el('div', 'house-or', view.thumb === false ? 'Another device? Tap that on the phone that chooses.' : 'Or play with your thumb, on your phone'))
    return place
  }

  // Only where there's something to say: without a camera the games themselves ask for one.
  function mark(node, house) {
    node.hidden = !house
    if (!house) return
    var text = house.name + ' is the camera \u00b7 ' + MARKS[house.doing]
    if (node.textContent !== text) node.textContent = text
    node.className = 'house-mark is-' + house.doing
  }

  root.HafaHouse = { waits: waits, keyOf: keyOf, fill: fill, mark: mark }
}(typeof window !== 'undefined' ? window : this))
