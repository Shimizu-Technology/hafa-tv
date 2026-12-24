// Everything on the page about its second address, which works away from home with Tailscale.
// The server only says which address this is (`place`) when there are two. Otherwise nothing here shows.
export function awayScreens({ node, box, panel, button, api, showDialog, showEntry, reload, place, remember, recall, run, status, newNumber }) {
  const words = {
    home: {
      action: 'Use this away from home',
      about: 'Hafa TV has a second address that works anywhere this device has Tailscale on, at home too. You’ll be signed in there already.',
      ask: 'Is Tailscale on?',
      explain: 'Turn on Tailscale on this device first. The next page can’t open without it. If it doesn’t open, come back here.',
      open: 'Open the away page',
      arrived: 'This address works on home Wi-Fi, with Tailscale off.',
      invite: 'Works on home Wi-Fi'
    },
    away: {
      action: 'Use this without Tailscale',
      about: 'Hafa TV’s home address works on home Wi-Fi with Tailscale off. You’ll be signed in there already.',
      ask: 'Are you at home?',
      explain: 'The home page only opens on home Wi-Fi. If it doesn’t open, come back here.',
      open: 'Open the home page',
      arrived: 'Bookmark this page. With Tailscale on, it works at home and away.',
      invite: 'Works with Tailscale'
    }
  }
  const noAnswer = {
    offline: {
      home: 'This device isn’t connected. Check its Wi-Fi.',
      away: 'This device isn’t connected. Check its Wi-Fi or mobile data.'
    },
    unreachable: {
      home: 'Can’t reach Hafa TV. Check that you’re on home Wi-Fi.',
      away: 'Can’t reach Hafa TV. Check that Tailscale is on.',
      either: 'Can’t reach Hafa TV. Check that you’re on home Wi-Fi, or that Tailscale is on.'
    }
  }
  const hintDone = 'away-hint-done'
  const awayPage = 'away-page'
  let justArrived = false

  function crossButton(label = words[place()].action) {
    const control = button(label, event => {
      const here = words[place()]
      const opener = event.currentTarget
      showDialog(opener, here.ask, node('p', here.explain), here.open, async () => {
        const { link } = await api('/api/crossing', {})
        remember(hintDone)
        location.assign(link)
        return 'Opening…'
      })
    })
    control.dataset.control = 'cross'
    return control
  }

  function card(title, text, ...buttons) {
    const element = node('section', '', 'panel away-card')
    const heading = node('h2', title)
    const actions = node('div', '', 'actions')
    const close = button(buttons.length ? 'Not now' : 'OK', () => {
      justArrived = false
      remember(hintDone)
      element.remove()
      document.querySelector('main h1')?.focus({ preventScroll: true })
    })
    actions.append(...buttons, close)
    element.append(box(heading, node('p', text)), actions)
    return element
  }

  return {
    inviteKind: where => words[where].invite,
    // Above the photos: once at the home address, and right after arriving at either one.
    cards() {
      if (!place()) return []
      if (justArrived) return [card('You’re signed in here too', words[place()].arrived)]
      if (place() === 'away' || recall(hintDone)) return []
      return [card(words.home.action, 'With Tailscale on, this device can open Hafa TV from anywhere.', crossButton(words.home.open))]
    },
    // Under Devices, for good.
    panels() {
      return place() ? [panel(node('h2', words[place()].action), node('p', words[place()].about), crossButton(words[place()].open))] : []
    },
    // Members have no Devices page, so they find it at the bottom.
    footer(hasDevices) { return place() && !hasDevices ? [crossButton()] : [] },
    // No answer came. What to check depends on the address, and here the page may not know it yet.
    noAnswer(code) {
      const where = place() ?? (recall(awayPage) ? 'away' : location.pathname === '/across' ? 'either' : 'home')
      return noAnswer[code][where] ?? noAnswer[code].away
    },
    signedIn() { if (place() === 'away') remember(awayPage) },
    // The page was opened with a link from the other address. Anybody could have sent it, so ask first.
    // True means there's nothing to ask: go on and load the page.
    async arrive(wanted) {
      const secret = location.hash.slice(1)
      let link
      try { link = await api('/api/cross-preview', { secret }) } catch (error) {
        if (!wanted()) return false
        if (error.message !== 'link-finished') throw error
        finished()
        return false
      }
      if (!wanted()) return false
      if (link.already) {
        leaveLink()
        return true
      }
      const number = newNumber() // The same for every try, so signing in happens once.
      const problem = status()
      const go = button(link.here ? 'Switch' : 'Yes, sign in', () => void run(go, problem, async () => {
        try {
          if (!link.here) {
            await api('/api/join-cookie', {}).catch(error => {
              if (error.message !== 'already-approved') throw error // An earlier try did it, and its answer got lost.
            })
          }
          await api('/api/cross', { secret }, number)
        } catch (error) {
          if (!wanted()) return
          if (error.message !== 'link-finished') throw error
          return finished()
        }
        if (!wanted()) return
        justArrived = true
        leaveLink()
        reload()
      }), 'primary')
      go.dataset.singleTap = ''
      if (link.here) {
        showEntry('Switch to ' + link.name + '?',
          node('p', 'On this page, this browser is ' + link.here + ' now. If you switch, it becomes ' + link.name + ' here.'),
          node('p', link.here + ' stays under Devices until an owner removes it.'),
          go, problem, button('Stay ' + link.here, () => {
            leaveLink()
            reload()
          }))
      } else {
        showEntry('Use this as ' + link.name + '?',
          node('p', 'This browser signs in as ' + link.name + ' on this page too.'),
          node('p', 'Did somebody else send you this link? Then close this page.'), go, problem)
      }
      return false
    }
  }

  function leaveLink() { history.replaceState(null, '', '/') }

  function finished() {
    leaveLink()
    showEntry('This link is finished',
      node('p', 'It works once, for 2 minutes. Go back to the Hafa TV page you came from and open this page from there again.'),
      button('Check if I’m signed in', reload))
  }
}
