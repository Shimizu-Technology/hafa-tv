import { icon } from './parts.js'
import { switchLabel } from './people.js'

// What somebody without access sees: joining with an invite, waiting for a yes, and why it didn't work.
// Also the line for a screen this person may not use, and for a server that doesn't answer.
export function entryScreens({
  main, node, box, button, status, setStatus, submit, inputWithDraft, readDraft, saveDraft, api, notify, problem, focusHeading,
  load, place, address, isBlocked, comeBack, wasIn, isSure, startedOver
}) {
  const root = node('div', '', 'entry-root')
  let poll
  let recheckSignIn = null

  // One thing at a time: a picture, a few words, and at most one thing to do. `picture` is the name of an icon.
  function show(picture, title, ...content) {
    const heading = node('h1', title)
    const mark = node('span', '', 'entry-mark')
    mark.append(icon(picture))
    const entry = node('section', '', 'stack entry')
    entry.append(mark, heading, ...content)
    fill(entry)
    document.title = heading.textContent + ' · Hafa TV'
    main.setAttribute('aria-busy', 'false')
    window.scrollTo(0, 0)
    focusHeading(heading)
  }
  const showEntry = (title, ...content) => show('tv', title, ...content)

  // The hidden screens stay beside it, so uploads go on while this shows.
  function fill(...content) {
    if (root.parentElement !== main) main.replaceChildren(root)
    root.replaceChildren(...content)
  }

  // A phone's browser can open the page before its saved sign-in is ready. So look again by
  // itself twice, and whenever somebody comes back to the page, before anyone asks for a new invite.
  // A phone that was in here before has tried to come back by itself already (sign-back.js), and does so with every look.
  function signedOut(wanted) {
    const line = status()
    line.hidden = false // Empty until there's something to say, so a screen reader hears the change.
    const again = button('Check again', () => void check(true))
    const before = wasIn()
    showEntry(before ? 'Almost there' : 'Hafa TV',
      before ? node('p', 'This phone was in here before, but its browser has lost track of that. Tap “Check again”. If that doesn’t help, close the browser completely and open it again. ' +
        (isSure() ? 'You don’t need a new invite.' : 'If that doesn’t help either, ask somebody who’s already here for a new invite.'))
        : node('p', 'The family’s photos on the TV at home. To come in, ask somebody who’s already here for an invite, and open the link they send you.'),
      ...(place() === 'away' && address() ? [newAddress()] : place() === 'away' ? [node('p', 'Signed in on the home Wi-Fi page? Open it at home and tap “Use this away from home”.')] : []),
      box(...(before ? [] : [node('p', 'Been here before on this phone?')]), again, line))
    const notYet = before ? 'Not yet. Close the browser completely, open it again, and come back here.'
      : 'This phone isn’t signed in here. If it was, close the browser completely and open it again. Use the same one as when you joined, such as Safari or Chrome.'
    if (startedOver()) line.textContent = notYet // Their tap still gets its answer.
    let checking = null
    let tapped = false
    function check(byHand = false) {
      if (byHand) { // Also during a check: the tap still gets its answer.
        tapped = true
        line.textContent = ''
        again.textContent = 'Checking…'
      }
      return checking ??= ask() // One at a time. Whoever asks meanwhile waits for the same answer.
    }
    async function ask() {
      try {
        let current = await api('/api/session')
        if (!wanted()) return
        if (current.state === 'signed-out') current = await comeBack(current, tapped) ?? current
        if (!wanted() || current === 'reloading') return
        if (current.state !== 'signed-out') await load()
        else if (tapped) line.textContent = notYet
      } catch (error) {
        if (tapped && wanted()) setStatus(line, error)
      } finally {
        checking = null
        tapped = false
        again.textContent = 'Check again'
      }
    }
    recheckSignIn = () => void check()
    poll = setTimeout(async () => {
      await check()
      if (wanted()) poll = setTimeout(() => void check(), 4000)
    }, 1000)
  }

  function newAddress() {
    const line = node('p', 'Hafa TV has one address now, at home and away: ')
    const link = node('a', address())
    link.href = address() + '/'
    line.append(link)
    return line
  }

  function clearInvite(error) {
    history.replaceState(error ? { inviteError: error } : null, '', '/join')
  }

  function joinForm(secret, wanted) {
    const form = node('form')
    const draft = 'join:name'
    const saved = readDraft(draft)
    const { wrapper, input } = inputWithDraft('What should we call you?', draft)
    let touched = saved !== null && saved !== ''
    input.addEventListener('input', () => { touched = true })
    const error = status()
    form.append(box(wrapper, node('p', 'The family sees this name, such as Tomas’ phone.', 'details')))
    submit(form, 'Ask to join', error, async () => {
      const name = input.value
      if (!name.trim()) throw Error('invalid-name')
      async function ask() {
        if (!wanted()) return
        await api('/api/join-cookie', {})
        if (!wanted()) return
        return api('/api/join', { secret, name })
      }
      try {
        // Serialize cookie initialization and enrollment across tabs in this browser.
        const result = navigator.locks ? await navigator.locks.request('hafa-control-join', ask) : await ask()
        if (!wanted()) return
        saveDraft(draft, null)
        clearInvite()
        if (result.state === 'waiting') waiting(result, wanted)
        else if (result.state === 'active') await load()
        else terminal(result.state)
      } catch (failure) {
        if (!wanted()) return
        if (failure.message === 'already-approved') return load()
        if (failure.message === 'already-waiting') return load()
        if (!['expired', 'used', 'cancelled', 'invalid-invite', 'invite-full'].includes(failure.message)) throw failure
        clearInvite(failure.message)
        terminal(failure.message)
      }
    })
    showEntry('Join Hafa TV',
      node('p', 'You’re invited to the family’s photos on the TV at home. See them here, and send your own.'),
      form,
      node('p', 'You join with this phone only. Keep using it for Hafa TV.', 'details'))
    // Someone with a finished link should hear that now, not after naming the device.
    function unusable(state) {
      if (!wanted() || !form.isConnected) return
      clearInvite(state)
      terminal(state)
    }
    void api('/api/join-preview', { secret }).then(info => {
      if (['cancelled', 'expired', 'used'].includes(info?.state)) return unusable(info.state)
      if (!wanted() || touched || input.value) return
      if (info?.name) input.value = info.name
    }).catch(error => {
      if (error.message === 'invalid-invite') unusable(error.message)
    })
  }

  const newLink = 'Ask whoever invited you for a new link.'
  const endings = {
    'invite-full': ['This invite is full', 'Too many people asked with this link. ' + newLink],
    expired: ['This invite has ended', 'It worked for 24 hours. ' + newLink],
    used: ['This invite was already used', 'Each link lets one person in. ' + newLink],
    cancelled: ['This invite was cancelled', newLink],
    declined: ['You weren’t let in', 'Somebody else may have joined with this link. If you still want to come in, ask for a new one.'],
    removed: ['Your access ended', 'This phone can’t open Hafa TV any more. To come back, ask somebody who can manage for a new invite.'],
    'invalid-invite': ['This link doesn’t work', 'Part of it may be missing. Open it again from the message, or ask for a new link.']
  }

  function terminal(state) {
    const [title, text] = endings[state] ?? ['Ask for an invite', problem[state] ?? problem['invalid-invite']]
    show(state === 'expired' ? 'clock' : 'alert', title, node('p', text))
    if (['cancelled', 'declined', 'expired'].includes(state)) notify(title + '.', true)
  }

  function waiting(session, wanted) {
    clearTimeout(poll)
    const line = status()
    const retry = button('Check again', () => void check())
    retry.hidden = true
    const code = node('output', session.code, 'code')
    code.setAttribute('aria-label', 'Your code: ' + [...session.code].join(' '))
    show('people', 'Show this code',
      node('p', 'Whoever invited you sees the same code on their phone, and lets you in.'),
      code, node('p', 'Keep this page open. It goes on by itself.', 'entry-wait'), line, retry)
    notify('Waiting for them to let you in.', true)

    async function check() {
      clearTimeout(poll)
      retry.disabled = true
      try {
        const current = await api('/api/session')
        if (!wanted()) return
        if (current.state === 'active') {
          await load('You’re in. Save this page on your phone, so you find it again.')
          return
        }
        if (current.state !== 'waiting') {
          terminal(current.state)
          return
        }
        setStatus(line)
        retry.hidden = true
      } catch (error) {
        setStatus(line, error)
        retry.hidden = false
      } finally {
        retry.disabled = false
      }
      if (wanted()) poll = setTimeout(check, 2000)
    }
    poll = setTimeout(check, 2000)
  }

  // The page a member opens without the switch for it. It opens by itself once an owner turns that on.
  function showBlocked(title, right) {
    clearTimeout(poll)
    const back = node('a', 'Back to TV', 'button-link')
    back.href = '/'
    show({ Remote: 'remote', Games: 'games', Albums: 'album' }[title] ?? 'info', title,
      node('p', 'You can’t use this yet. Somebody who can manage can turn on “' + switchLabel(right) + '” for you under People. Then it opens here by itself.'), back)
    poll = setInterval(async () => {
      if (document.visibilityState !== 'visible') return
      try {
        const session = await api('/api/session')
        if (isBlocked() && session.state !== 'active') await load()
      } catch { /* The next one may get through. */ }
    }, 3000)
  }

  // The connection usually comes back by itself, and then so does the page.
  function loadWhenBack(wanted) {
    let checking = false
    async function check() {
      if (checking) return
      checking = true
      const back = await api('/api/session').then(() => true, () => false)
      checking = false
      if (wanted() && back) void load()
    }
    recheckSignIn = () => void check()
    poll = setInterval(() => {
      if (document.visibilityState === 'visible') void check()
    }, 3000)
  }

  return {
    show: showEntry,
    blocked: showBlocked,
    say(text) { fill(node('p', text)) },
    // What somebody who isn't signed in sees. `secret` is from an invite link.
    open(viewer, secret, wanted) {
      if (viewer.state === 'waiting') {
        if (secret) clearInvite()
        waiting(viewer, wanted)
      } else if (secret) joinForm(secret, wanted)
      else if (history.state?.inviteError) terminal(history.state.inviteError)
      else if (viewer.state === 'signed-out') signedOut(wanted)
      else terminal(viewer.state)
    },
    failed(error, wanted) {
      const words = problem[error.message] ?? problem['try-again']
      show('alert', 'Couldn’t load Hafa TV', node('p', error.reason ? words + ' This page keeps trying.' : words),
        button('Try again', () => void load(), 'primary'))
      if (error.reason) loadWhenBack(wanted)
    },
    // Somebody came back to the page, or the connection did.
    recheck() { recheckSignIn?.() },
    stop() {
      clearTimeout(poll)
      recheckSignIn = null
    },
    // A screen takes over.
    clear() {
      clearTimeout(poll)
      fill()
    }
  }
}
