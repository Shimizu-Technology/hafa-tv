import { switchLabel } from './people.js'

// What somebody without access sees: joining with an invite, waiting for a yes, and why it didn't work.
// Also the line for a screen this person may not use, and for a server that doesn't answer.
export function entryScreens({
  main, node, box, panel, button, status, setStatus, submit, inputWithDraft, readDraft, saveDraft, api, notify, problem, focusHeading,
  load, place, isBlocked
}) {
  const root = node('div', '', 'entry-root')
  let poll
  let recheckSignIn = null

  function showEntry(title, ...content) {
    const heading = node('h1', title)
    const entry = panel(heading, ...content)
    entry.classList.add('entry')
    fill(entry)
    document.title = heading.textContent + ' · Hafa TV'
    main.setAttribute('aria-busy', 'false')
    focusHeading(heading)
  }

  // The hidden screens stay beside it, so uploads go on while this shows.
  function fill(...content) {
    if (root.parentElement !== main) main.replaceChildren(root)
    root.replaceChildren(...content)
  }

  // A phone's browser can open the page before its saved sign-in is ready. So look again by
  // itself twice, and whenever somebody comes back to the page, before anyone asks for a new invite.
  function signedOut(wanted) {
    const line = status()
    line.hidden = false // Empty until there's something to say, so a screen reader hears the change.
    const again = button('Check again', () => void check(true))
    showEntry('Ask to join Hafa TV',
      node('p', 'Open an invite link from a Hafa TV owner to ask for access on this device. After you join, save this page as a browser bookmark.'),
      ...(place() === 'away' ? [node('p', 'Signed in on the home Wi-Fi page? Open it at home and tap “Use this away from home”.')] : []),
      node('p', 'Already joined on this device?'), again, line)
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
        const current = await api('/api/session')
        if (!wanted()) return
        if (current.state !== 'signed-out') await load()
        else if (tapped) line.textContent = 'This device isn’t signed in here. Use a normal tab, not a private one, in the browser you joined with.'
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

  function clearInvite(error) {
    history.replaceState(error ? { inviteError: error } : null, '', '/join')
  }

  function joinForm(secret, wanted) {
    const form = node('form')
    const draft = 'join:name'
    const saved = readDraft(draft)
    const { wrapper, input } = inputWithDraft('Name this device', draft)
    let touched = saved !== null && saved !== ''
    input.addEventListener('input', () => { touched = true })
    const error = status()
    form.append(wrapper)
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
      node('p', 'Ask for access on this phone or computer.'),
      node('p', "This works in this browser only. Bookmark the page after you're approved.", 'details'),
      form)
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

  function terminal(state) {
    const titles = {
      'invite-full': 'Invite is full',
      expired: 'Invite expired',
      used: 'Invite already used',
      cancelled: 'Invite cancelled',
      declined: 'Request declined',
      removed: 'Device removed',
      'invalid-invite': 'Invite link unavailable'
    }
    showEntry(titles[state] ?? 'Ask for an invite', node('p', problem[state] ?? problem['invalid-invite']))
    if (['cancelled', 'declined', 'expired'].includes(state)) notify(titles[state] + '.')
  }

  function waiting(session, wanted) {
    clearTimeout(poll)
    const line = status()
    const retry = button('Check again', () => void check())
    retry.hidden = true
    showEntry('Waiting for approval',
      node('p', 'Show this code to the person who invited you. This page will update when they approve your device.'),
      node('output', session.code, 'code'), line, retry)
    notify('Waiting for approval.', true)

    async function check() {
      clearTimeout(poll)
      retry.disabled = true
      try {
        const current = await api('/api/session')
        if (!wanted()) return
        if (current.state === 'active') {
          await load('Device approved.')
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
    const back = node('a', 'Back to Photos', 'text-link')
    back.href = '/photos'
    const linkLine = node('p')
    linkLine.append(back)
    showEntry(title,
      node('p', 'This device can’t do this yet. An owner can turn on “' + switchLabel(right) + '” for it under People.'),
      linkLine)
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
      showEntry('Couldn’t load Hafa TV', node('p', error.reason ? words + ' This page keeps trying.' : words),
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
