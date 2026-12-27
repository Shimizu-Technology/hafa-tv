import { listCard, listRow } from './parts.js'

const ANSWER_MS = 4_000

// Whether a page answers at another address, asked before going there: a browser would just hang.
export async function answers(address, patience = ANSWER_MS) {
  try {
    const reply = await fetch(new URL('/api/reach', address).href, { mode: 'cors', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(patience) })
    return reply.ok
  } catch { return false }
}

// Everything on the page about where it works. With one address for home and away (`address`), that's said in passing,
// and the addresses from before lead to it. Without, there can be a second address for away from home (`place` says
// which one this is).
//   unsent()   whether photos wait here that another address wouldn't know of
export function awayScreens({ node, box, button, api, showDialog, showEntry, reload, place, address, unsent, remember, recall, run, status, newNumber }) {
  const words = {
    home: {
      action: 'Use this away from home',
      about: 'Hafa TV has a second address that works anywhere this phone or computer has Tailscale on, at home too. You won’t need a new invite.',
      ask: 'Is Tailscale on?',
      explain: 'Turn on Tailscale on this device first. The next page can’t open without it. If it doesn’t open, come back here.',
      open: 'Open the away page',
      arrived: 'This address works on home Wi-Fi, with Tailscale off.',
      invite: 'Works on home Wi-Fi'
    },
    away: {
      action: 'Use this without Tailscale',
      about: 'Hafa TV’s home address works on home Wi-Fi with Tailscale off. You won’t need a new invite.',
      ask: 'Are you at home?',
      explain: 'The home page only opens on home Wi-Fi. If it doesn’t open, come back here.',
      open: 'Open the home page',
      arrived: 'Save this page on your phone. With Tailscale on, it works at home and away.',
      invite: 'Works with Tailscale'
    }
  }
  const noAnswer = {
    offline: {
      home: 'No connection. Check the Wi-Fi.',
      away: 'No connection. Check the Wi-Fi or mobile data.'
    },
    unreachable: {
      home: 'Can’t reach Hafa TV. Check that you’re on home Wi-Fi.',
      away: 'Can’t reach Hafa TV. Check that Tailscale is on.',
      either: 'Can’t reach Hafa TV. Check that you’re on home Wi-Fi, or that Tailscale is on.',
      one: 'Can’t reach Hafa TV. Check that you’re on home Wi-Fi, or that Tailscale is on. At home it also works with Tailscale off.'
    }
  }
  const awayPage = 'away-page', onePage = 'one-address'
  const isOld = () => Boolean(address()) && address() !== location.origin
  // An icon on the Home Screen stays at its address. Leaving it would bring in the browser's bars.
  const isIcon = () => navigator.standalone === true || Boolean(window.matchMedia?.('(display-mode: standalone)').matches)
  let justArrived = false

  function cross(opener) {
    const here = words[place()]
    showDialog(opener, here.ask, node('p', here.explain), here.open, async () => {
      const { link } = await api('/api/crossing', {})
      location.assign(link)
      return 'Opening…'
    })
  }

  // From the away address of before to the one address, signed in there too. It first looks whether that one answers.
  function toOneAddress() {
    const problem = status()
    const go = button('Go to the new address', () => void run(go, problem, async () => {
      if (!await answers(address())) {
        problem.textContent = 'The new address doesn’t open on this phone yet. You can stay here, and try again later.'
        problem.hidden = false
        return
      }
      const { link } = await api('/api/crossing', {})
      location.assign(link)
    }))
    go.dataset.control = 'cross'
    return [node('p', 'Hafa TV has one address now, at home and away. You won’t need a new invite.'), go, problem]
  }

  function crossRow(details) {
    if (address()) return box(...toOneAddress())
    const row = listRow({ picture: 'away', title: words[place()].action, details, onTap: () => cross(row) })
    row.dataset.control = 'cross'
    return listCard(row)
  }

  function card(title, text) {
    const element = node('section', '', 'panel away-card')
    const heading = node('h2', title)
    const actions = node('div', '', 'actions')
    const close = button('OK', () => {
      justArrived = false
      element.remove()
      document.querySelector('main h1')?.focus({ preventScroll: true })
    })
    actions.append(close)
    element.append(box(heading, node('p', text)), actions)
    return element
  }

  return {
    // Beside an invite: where its link works. Nothing with one address, except for an old link.
    inviteKind: where => (address() ? where === 'away' : place()) ? words[where].invite : '',
    // For whoever makes an invite, and for whoever gets it. That one may not have Tailscale, so home Wi-Fi comes first.
    inviteNote: () => address() ? 'It opens on the home Wi-Fi, and anywhere with Tailscale on. '
      : place() === 'away' ? 'For someone without Tailscale, make the link on the home page. ' : '',
    inviteMessage: link => (!address() && place() === 'away' ? 'Turn on Tailscale and open this' : 'Open this on the home Wi-Fi') +
      ', then press Ask to join:\n' + link + '\nIt works once, for 24 hours. Open it on the phone you’ll use for Hafa TV.' +
      (address() ? ' Away from home it only opens with the family’s Tailscale on.' : ''),
    // Above the photos, right after arriving at either address.
    cards() {
      if (justArrived && address()) return [card('You’re signed in here too', 'Save this page on your phone. It works on the home Wi-Fi, and anywhere with Tailscale on.')]
      if (!place()) return []
      if (justArrived) return [card('You’re signed in here too', words[place()].arrived)]
      if (address()) {
        const element = node('section', '', 'panel away-card')
        element.append(...toOneAddress())
        return [element]
      }
      return [] // The way to the other address is under "This phone" and under People.
    },
    // Under People, for good.
    panels() {
      return place() ? [crossRow(words[place()].about)] : []
    },
    // In the sheet "This phone", for everybody.
    button() {
      if (place()) return crossRow()
      return isOld() && isIcon() ? node('p', 'Hafa TV’s address is ' + address() + ' now. It works away from home too, with Tailscale on. Open it in your browser and add it to your Home Screen.', 'details') : null
    },
    // From the port of before to the one address, before anything shows, so nothing is lost. True when it's on its way.
    async moved() {
      if (!isOld() || place() || isIcon() || unsent() || !await answers(address(), 2_000)) return false
      location.replace(address() + location.pathname + location.search + location.hash)
      return true
    },
    // No answer came. What to check depends on the address, and here the page may not know it yet.
    noAnswer(code) {
      const one = address() ? place() !== 'away' : place() === undefined && recall(onePage)
      if (one) return code === 'offline' ? noAnswer.offline.away : noAnswer.unreachable.one
      const where = place() ?? (recall(awayPage) ? 'away' : location.pathname === '/across' ? 'either' : 'home')
      return noAnswer[code][where] ?? noAnswer[code].away
    },
    signedIn() {
      if (place() === 'away') remember(awayPage)
      else if (address()) remember(onePage)
    },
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
          node('p', 'On this page, this phone is ' + link.here + ' now. If you switch, it becomes ' + link.name + ' here.'),
          node('p', link.here + ' stays under People until somebody removes it.'),
          go, problem, button('Stay ' + link.here, () => {
            leaveLink()
            reload()
          }))
      } else {
        showEntry('Use this as ' + link.name + '?',
          node('p', 'This phone signs in as ' + link.name + ' on this page too.'),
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
