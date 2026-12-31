// The house's camera on the play page ("The house camera" in games/camera/README.md): its row over the list of games for
// whoever chooses, what a camera game says while it waits, and the way to its own page when this very phone is the camera.
// The server decides who may; here is only what to tap.
(function (root) {
  'use strict'

  const MINE = 'hafa-house-camera' // The camera's page writes it: this device is the camera.
  const LEFT = 'hafa-camera-left' // It was left by hand in this tab, so nothing leads back by itself.
  const WENT = 'hafa-camera-went' // The last game this page went there for.
  const SURE_MS = 4_000
  const AGAIN_MS = 1_200
  const STATES = { ready: 'Ready under the TV', on: 'On now', tap: 'Tap it once', asleep: 'Asleep. Open Hafa TV on it' }

  const read = (storage, key) => { try { return root[storage].getItem(key) } catch { return null } }
  const isIPad = () => /iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  const thisOne = () => isIPad() ? 'this iPad' : 'this phone'
  const mineIs = () => `T${thisOne().slice(1)} is the camera`

  // What a waiting game says, on every phone.
  function waitingWords({ name, doing }, mine) {
    if (mine) return { title: mineIs(), words: 'Open its page, then stand it under the TV.' }
    if (doing === 'asleep') return { title: `Open Hafa TV on the ${name}`, words: 'Its camera is asleep.' }
    if (doing === 'tap') return { title: `Tap the ${name}`, words: 'It asks for its camera once.' }
    return { title: `The ${name} is turning on`, words: 'Look at the TV!' }
  }

  // rows: '0101…', one text for each, as the server sends them.
  function drawCode(rows) {
    const NS = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(NS, 'svg')
    const path = document.createElementNS(NS, 'path')
    const quiet = 4
    svg.setAttribute('viewBox', `0 0 ${rows.length + 2 * quiet} ${rows.length + 2 * quiet}`)
    svg.setAttribute('role', 'img')
    svg.setAttribute('aria-label', 'Code to scan')
    let d = ''
    rows.forEach((row, y) => [...row].forEach((on, x) => { if (on === '1') d += `M${x + quiet} ${y + quiet}h1v1h-1z` }))
    path.setAttribute('d', d)
    svg.append(path)
    return svg
  }

  function create({ el, post, view, connection, openSheet }) {
    const isMine = () => read('localStorage', MINE) === 'yes'
    let row = null
    let rowKey = null

    function button(text, className, tap) {
      const node = el('button', className, text)
      node.type = 'button'
      node.addEventListener('click', () => tap(node))
      return node
    }
    // Once more when the line blinked, or somebody was too quick for the server.
    async function ask(name) {
      const answer = await post('/api/camera/' + name, { connection: connection() })
      if (answer.status !== 0 && answer.status !== 429) return answer
      await new Promise(done => setTimeout(done, AGAIN_MS))
      return post('/api/camera/' + name, { connection: connection() })
    }
    const open = () => root.location.assign('/camera')

    // A server or a line that can't give a code: then this seat is the camera, for this game.
    async function use(node) {
      node.disabled = true
      const { ok, data } = await ask('code')
      root.location.assign(ok && data ? '/camera#' + data.code : '/camera#now')
      node.disabled = false // For whoever comes back to this page just as it was.
    }

    // Fills itself, and once more when the code is too old.
    function codeBox() {
      const box = el('div', 'house-code')
      async function fill() {
        const { ok, data } = await ask('code')
        if (!box.isConnected) return
        box.replaceChildren(ok && data ? drawCode(data.qr) : el('p', '', 'The code didn’t come. Close this and try again.'))
        if (ok && data) setTimeout(() => { if (box.isConnected) void fill() }, Math.max(1_000, data.msLeft))
      }
      box.append(el('p', '', 'One moment'))
      setTimeout(fill, 0)
      return box
    }

    function openChange(opener) {
      const { house } = view()
      const card = el('div', 'dialog-card menu-card house-sheet')
      const title = el('h2', 'dialog-title', house ? 'Change the camera' : 'Add a camera')
      title.id = 'house-title'
      card.setAttribute('aria-labelledby', title.id)
      const buttons = []
      if (isMine()) buttons.push(button('Open the camera', 'btn btn-primary', open))
      else buttons.push(button(`Use ${thisOne()}`, 'btn btn-primary', use))
      if (house) buttons.push(remover(house, () => close()))
      buttons.push(button('Close', 'btn btn-secondary', () => close()))
      card.append(title, el('p', 'menu-body', 'A phone or iPad that stands under the TV. Hafa TV remembers it.'),
        codeBox(), el('p', 'house-how', 'Scan this with the one you want to use.'), ...buttons)
      const said = JSON.stringify([house?.name, house?.isNew])
      const close = openSheet(opener, card, {
        stops: () => buttons,
        still: () => JSON.stringify([view()?.house?.name, view()?.house?.isNew]) === said && view()?.house !== undefined,
        focus: buttons[0],
      })
    }

    function remover({ name }, done) {
      let sure = null
      return button(`Remove the ${name}`, 'btn btn-secondary house-remove', async node => {
        if (sure === null) {
          node.textContent = 'Tap again to remove it'
          sure = setTimeout(() => { sure = null; node.textContent = `Remove the ${name}` }, SURE_MS)
          return
        }
        clearTimeout(sure)
        sure = null
        node.disabled = true
        const { ok } = await ask('remove')
        if (ok) return done()
        node.disabled = false
        node.textContent = 'That didn’t work. Try again'
      })
    }

    return {
      isMine,
      use,
      codeBox,
      // For whoever chooses: the first thing over the games. A server without the camera's page says nothing of it.
      row(host) {
        const { house } = view()
        const mine = Boolean(house) && isMine() && house.doing === 'asleep'
        const key = JSON.stringify([house, mine])
        if (house === undefined) {
          row?.remove()
          return
        }
        row ??= el('section', 'house-row')
        if (key !== rowKey) {
          rowKey = key
          const words = el('div', 'house-words')
          words.append(el('b', '', mine ? mineIs() : house ? `${house.name} is the camera` : 'No camera yet'),
            el('small', '', mine ? 'It turns on when a camera game starts' : house ? STATES[house.doing] : 'For the games you play with your body'))
          const mark = el('span', 'house-mark')
          mark.setAttribute('aria-hidden', 'true')
          row.dataset.doing = mine ? 'ready' : house ? house.doing : 'none'
          row.replaceChildren(mark, words, button(house ? 'Change' : 'Add a camera', 'btn btn-secondary house-change', openChange))
        }
        if (host.firstChild !== row) host.prepend(row)
      },
      // For the panel of a game that waits for the house's camera: what its page says, or null when there's none.
      waits(panel, { another, thumb = [], redraw }) {
        const { house, you, stageNumber } = panel
        if (!house) return null
        if (another) {
          return {
            title: 'Use another device', words: 'Scan this with the one you want to use.', extra: codeBox(),
            buttons: [button(`Use ${thisOne()}`, 'btn btn-primary', use), button('Back', 'btn btn-secondary', () => redraw(false))],
          }
        }
        const mine = isMine() && house.doing === 'asleep'
        if (mine && read('sessionStorage', WENT) !== String(stageNumber)) {
          try { root.sessionStorage.setItem(WENT, String(stageNumber)) } catch {}
          open()
        }
        return {
          ...waitingWords(house, mine),
          buttons: [
            ...(mine ? [button('Open the camera', 'btn btn-primary', open)] : []),
            ...thumb,
            ...(you.isHost ? [button('Use another device', 'btn btn-secondary', () => redraw(true))] : []),
          ],
        }
      },
      // Opened on the camera's own device by somebody who isn't in the game: its page is the one they want.
      goBack() {
        if (!isMine() || read('sessionStorage', LEFT) === 'yes') return false
        root.location.replace('/camera')
        return true
      },
      // Where nobody is in the game: the way back, for whoever left it by hand.
      link: () => (isMine() ? button('Open the camera', 'btn btn-secondary', open) : null),
    }
  }

  root.HafaHouseCamera = { create, drawCode, waitingWords }
})(globalThis)
