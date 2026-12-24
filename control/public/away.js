// Everything on the page about its second address, which works away from home with Tailscale.
// The server only says which address this is (`place`) when there are two. Otherwise nothing here shows.
export function awayScreens({ node, box, panel, button, api, showDialog, showEntry, reload, place, remember, recall }) {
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
  const hintDone = 'away-hint-done'
  let justArrived = false
  let crossed = false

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
    // The page was opened with a link from the other address. True means go on and load the page.
    async arrive(wanted) {
      const secret = location.hash.slice(1)
      try {
        // First a cookie, then the link. If the second answer gets lost, trying again finds this device signed in.
        await api('/api/join-cookie', {})
        crossed = true
        await api('/api/cross', { secret })
      } catch (error) {
        if (!wanted()) return false
        if (error.message === 'link-finished') {
          history.replaceState(null, '', '/')
          showEntry('This link is finished',
            node('p', 'It works once, for 2 minutes. Go back to the Hafa TV page you came from and open this page from there again.'),
            button('Check if I’m signed in', reload))
          return false
        }
        if (error.message !== 'already-approved') throw error
      }
      if (!wanted()) return false
      justArrived = crossed // Someone who was signed in here before knows this page.
      history.replaceState(null, '', '/')
      return true
    }
  }
}
