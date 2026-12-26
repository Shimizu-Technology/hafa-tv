import { icon, initial, listCard, listRow } from './parts.js'
import { aboutFamily, accessChooser, accessSummary, endsText, isUsual, personScreen, roleName } from './people.js'
import { qrSvg } from './qr.js'
import { familyRights, familyTv, switches, withRight } from './rights.js'

// People, for owners: who waits for a yes, the family and what each may do, invites, and this page away from home.
export function peopleScreen({
  main, viewer, isShown, awake, node, box, button, status, run, inputWithDraft, readDraft, saveDraft, rowButton,
  api, read, changeNumber, problem, notify, toast, strip, enterScreen, openModal, closeModal, showDialog, dialog, findControl,
  onAccessLost, away, reload, tell
}) {
  let devicesView
  let inviteLink
  let inviteExpiry
  let shareSheet = null // What's in the sheet with the link, as long as there's a link.
  let inviteGeneration = 0
  let refreshSequence = 0

  const ownerDraft = item => 'owner:' + viewer.id + ':' + item

  function inviteShareLinks(link, name) {
    const subject = name ? 'Join Hafa TV — ' + name : 'Join Hafa TV'
    const body = (viewer.place === 'away' ? 'Turn on Tailscale and open this' : 'Open this on the home Wi-Fi') + ', then press Ask to join:\n' + link +
      '\nIt works once, for 24 hours. Open it on the phone you’ll use for Hafa TV.'
    return {
      mailto: 'mailto:?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body),
      sms: 'sms:?&body=' + encodeURIComponent(body)
    }
  }

  const sheetTitle = text => {
    const title = node('h2', text)
    title.id = 'dialog-title'
    title.tabIndex = -1
    return title
  }

  // Who, and what they may do. The link comes in the same sheet.
  function openInvite(opener) {
    const title = sheetTitle('Invite somebody')
    const form = node('form')
    const nameDraft = ownerDraft('invite-name')
    const nameWrapper = node('label', 'Who is it for? (optional)')
    const nameInput = node('input')
    nameInput.maxLength = 64
    nameInput.autocomplete = 'off'
    nameInput.value = readDraft(nameDraft) ?? ''
    nameInput.addEventListener('input', () => saveDraft(nameDraft, nameInput.value))
    nameWrapper.append(nameInput)
    const draft = ownerDraft('invite-access')
    const starting = { role: 'member', rights: familyRights }
    let access = starting
    try {
      const { role, rights } = JSON.parse(readDraft(draft))
      access = { role: role === 'owner' ? role : 'member', rights: [...switches, familyTv].filter(right => rights.includes(right)) }
    } catch { /* Start with Family. */ }
    const chooser = accessChooser({ node }, 'invite', {
      onRole: role => choose({ ...access, role }),
      onRight: (right, on) => choose({ ...access, rights: withRight(access.rights, right, on) })
    })
    function choose(next) {
      access = next
      saveDraft(draft, access === starting ? null : JSON.stringify(access))
      chooser.update(access)
    }
    choose(access)
    const error = status()
    const control = node('button', 'Create invite link', 'primary')
    control.type = 'submit'
    control.dataset.singleTap = ''
    form.append(title, nameWrapper, chooser.element, control, error)
    let finished = false // One form makes one invite, however often it's pressed.
    form.addEventListener('submit', event => {
      event.preventDefault()
      if (control.disabled || finished) return
      void run(control, error, async () => {
        const generation = inviteGeneration
        const rawName = nameInput.value
        const payload = { role: access.role }
        if (access.role === 'member') payload.rights = access.rights
        if (rawName) payload.name = rawName
        const content = JSON.stringify(payload)
        // Tapping again after no answer came asks for the same invite, not for a second one.
        const view = devicesView
        if (view.lastInvite?.content !== content) view.lastInvite = { content, number: changeNumber() }
        const invitation = await api('/api/invites', payload, view.lastInvite.number)
        finished = true
        view.lastInvite = null
        if (generation !== inviteGeneration) return
        saveDraft(draft, null) // The next invite shouldn't make an owner by accident.
        saveDraft(nameDraft, null)
        setInviteLink({
          id: invitation.id,
          url: location.origin + '/join#' + invitation.secret,
          name: invitation.name ?? null,
          expires: invitation.expires
        }, invitation.expires)
        if (dialog.open && dialog.firstChild === form) openShare(control)
        else toast({ text: 'The invite is ready.', tone: 'good', ...(isShown() && !dialog.open && { action: { label: 'Show it', onClick: () => openShare(devicesView?.invite) } }) })
        await refresh()
      })
    })
    openModal(opener, form, { focus: () => title.focus() })
  }

  const inviteLife = 24 * 60 * 60 * 1000

  function setInviteLink(link, expires) {
    clearTimeout(inviteExpiry)
    inviteLink = link
    if (!link) return
    // Take a finished link away even when the server can't be reached to say so.
    const left = expires - Date.now()
    inviteExpiry = setTimeout(removeInviteLink, left > 0 && left < inviteLife ? left : inviteLife)
  }

  function removeInviteLink() {
    const showing = shareSheet
    setInviteLink(null)
    shareSheet = null
    if (!showing || !dialog.open || dialog.firstChild !== showing) return
    closeModal(showing)
    notify('That invite is finished.')
  }

  function openShare(opener) {
    if (!inviteLink) return
    const { id, url: link, name, expires } = inviteLink
    const title = sheetTitle(name ? 'Invite for ' + name : 'The invite is ready')
    const content = box(title, node('p', 'Point the other phone’s camera at this, or send the link.'))
    content.classList.add('invite-share')
    const label = node('label', 'Invite link')
    const input = node('input')
    input.readOnly = true
    input.value = link
    label.append(input)
    label.hidden = true // Only for when copying doesn't work.
    try {
      const code = node('div', '', 'invite-qr')
      code.append(qrSvg(link, { label: 'QR code for the invite link' }))
      content.append(code)
    } catch {
      label.hidden = false // An address too long for a code. The link still works.
    }
    const actions = node('div', '', 'invite-ways')
    const { mailto, sms } = inviteShareLinks(link, name)
    const email = node('a', 'Email', 'button-link')
    email.href = mailto
    const smsLink = node('a', 'Message', 'button-link')
    smsLink.href = sms
    actions.append(smsLink, email, button('Copy link', async () => {
      try {
        await navigator.clipboard.writeText(link)
        notify('Invite link copied.')
      } catch {
        label.hidden = false
        input.focus()
        input.select()
        notify('Select and copy the invite link.')
      }
    }))
    if (navigator.share) actions.append(button('Share link', async () => {
      try {
        await navigator.share({ title: 'Join Hafa TV', url: link })
      } catch (error) {
        if (error.name !== 'AbortError') notify('Sharing is unavailable. Copy the link instead.')
      }
    }))
    actions.dataset.count = String(actions.childElementCount)
    const cancel = button('Cancel this invite', event => cancelInvite(event.currentTarget, { id, name }), 'danger')
    cancel.dataset.control = 'cancel:' + id
    const until = 'It works once, until ' + endsText(expires) + (viewer.place ? '. ' + away.inviteKind(viewer.place) : '') + '. ' +
      (viewer.place === 'away' ? 'For someone without Tailscale, make the link on the home page. ' : '') +
      'When they ask to join, you see their code here.'
    content.append(actions, label, node('p', until, 'details'), cancel)
    shareSheet = content
    openModal(opener, content, { focus: () => title.focus() })
  }

  // An invite that's still open. Its link is only known where it was made, and only until that page closes.
  function openOpenInvite(opener, item) {
    if (inviteLink?.id === item.id) openShare(opener)
    else cancelInvite(opener, item, 'This link can’t be shown again. If it got lost, cancel this invite and make a new one. ')
  }

  function cancelInvite(opener, item, before = '') {
    showDialog(opener, before ? inviteTitle(item) : 'Cancel this invite?', node('p', before + 'Anyone waiting on this link will need a new invite.'), 'Cancel invite', async () => {
      if (devicesView) devicesView.lastInvite = null // It may be this one, and it won't work anymore.
      try { await api('/api/invites/cancel', { id: item.id }) } catch (error) {
        if (error.message !== 'cancelled') throw error // Somebody else did it, or an earlier try did.
      }
      if (inviteLink?.id === item.id) removeInviteLink()
      return 'Invite cancelled.'
    }, { danger: true })
  }

  const inviteTitle = item => 'Invite for ' + (item.name || (item.role === 'owner' ? 'somebody who can manage' : 'Family'))

  function rename(opener, device) {
    const draft = ownerDraft('rename:' + device.id)
    const field = inputWithDraft('Name', draft, device.name)
    showDialog(opener, 'Rename', node('p', 'A name everybody recognizes, such as Grandma’s phone.'), 'Save name', async () => {
      const name = checkedName(field)
      await api('/api/devices/rename', { id: device.id, name })
      if (readDraft(draft) === name) saveDraft(draft, null)
      return 'Name saved.'
    }, { field, discard: () => saveDraft(draft, null) })
  }

  function checkedName({ input }) {
    if (!input.reportValidity()) throw Error('invalid-name')
    return input.value
  }

  // Whoever has the link can ask. The same code on both screens says it's the phone in front of them.
  function letIn(opener, item) {
    devicesView?.asking?.close()
    const draft = ownerDraft('confirm:' + item.id)
    const field = inputWithDraft('Name', draft, item.name)
    showDialog(opener, 'Is this the code on that phone?', box(node('output', item.code, 'code'),
      node('p', item.role === 'owner' ? 'They can manage then: everything, also inviting, changing and removing people, including you.'
        : 'They’ll be Family. ' + (isUsual(item) ? aboutFamily : accessSummary(item) + '.'), 'details'),
      node('p', 'Another code there? Then it’s somebody else. Go back and cancel the invite.', 'details')),
    'Same code, let in', async () => {
      const name = checkedName(field)
      let message = name.trim() + ' is in.'
      try {
        const reply = await api('/api/joins/confirm', { id: item.id, name, code: item.code })
        if (reply.alreadyApproved) message = 'Somebody already let them in.'
      } catch (error) {
        const ended = {
          used: 'Somebody else already joined with this invite.',
          cancelled: 'This invite was cancelled.',
          expired: 'This invite expired.',
          'join-unavailable': 'They aren’t waiting any more.'
        }[error.message]
        if (!ended) throw error
        message = ended
      }
      if (readDraft(draft) === name) saveDraft(draft, null)
      return message
    }, { field, explicit: true })
  }

  function removeDevice(opener, device) {
    const self = device.id === viewer.id
    showDialog(opener, 'Remove ' + (self ? 'yourself' : device.name) + '?',
      node('p', (self ? 'You' : 'They') + ' will need a new invite to use Hafa TV again. The photos stay.'),
      'Remove', async () => {
        await api('/api/devices/remove', { id: device.id })
        const message = device.name + ' was removed.'
        if (self) await reload(message)
        return message
      }, { danger: true })
  }

  function changeRole(opener, device, role) {
    const self = device.id === viewer.id
    const owner = role === 'owner'
    const text = owner
      ? 'They can do everything then. They can also invite, change and remove people, including you.'
      : self
        ? 'You won’t see People any more, and only somebody else who can manage can change that back. Invites you made are cancelled.'
        : device.name + ' won’t be able to change settings, check photos or invite people any more. Invites they made are cancelled. They keep the TV, sending photos and games.'
    showDialog(opener, owner ? 'Let ' + device.name + ' manage?' : 'Make ' + (self ? 'yourself' : device.name) + ' Family?',
      node('p', text), owner ? 'Let them manage' : 'Make Family', async () => {
        await api('/api/devices/role', { id: device.id, role })
        if (self) return // The page has just told them what they can do now.
        return device.name + (owner ? ' can manage now.' : ' is Family now.')
      }, { explicit: owner })
  }

  function personFragment() {
    return /^#device=([\w-]+)$/.exec(location.hash)?.[1]
  }

  function showPerson(view, device) {
    view.scroll = window.scrollY
    history.pushState({ device: device.id }, '', '#device=' + device.id)
    renderPerson(view)
  }

  function backToDevices(view) {
    if (history.state?.device && history.state.device === personFragment()) history.back()
    else {
      history.replaceState(null, '', location.pathname)
      renderPerson(view)
    }
  }

  // Devices is a list, or one person from it. The address says which, so Back and reload work.
  function renderPerson(view) {
    if (!view.overview || !isShown()) return // The address belongs to the tab that's open.
    const { devices } = view.overview
    const id = personFragment()
    const person = devices.find(device => device.id === id)
    if (id && !person) {
      history.replaceState(null, '', location.pathname)
      if (!document.querySelector('#notice').textContent) notify('That person was removed.')
    }
    const previous = view.screen
    if (previous && previous.id !== person?.id) {
      previous.stop()
      view.screen = null
      view.person.replaceChildren()
    }
    view.header.hidden = view.lists.hidden = Boolean(person)
    view.person.hidden = !person
    if (person && !view.screen) {
      view.screen = personScreen({
        node, box, button, api, toast, isViewer: device => device.id === viewer.id,
        onBack: () => backToDevices(view), onRename: rename,
        onRole: changeRole, onRemove: removeDevice, onSaved: () => void refresh(),
        errorText: error => problem[error.message] ?? problem['try-again']
      }, person)
      view.person.append(view.screen.element)
      window.scrollTo(0, 0)
      enterScreen(view.screen.heading)
    }
    view.screen?.update(person, devices.filter(device => device.role === 'owner').length === 1)
    if (previous && !person) {
      enterScreen(view.heading) // Also for the next time somebody comes back to this tab.
      window.scrollTo(0, view.scroll ?? 0)
      if (!dialog.open) restoreControl(view, 'person:' + previous.id)
    }
  }

  function personRow(item) {
    const row = listRow({
      picture: initial(item.name), title: item.name,
      details: (item.role === 'owner' || isUsual(item) ? roleName(item.role) : 'Family · ' + accessSummary(item)) + (item.id === viewer.id ? ' · You' : ''),
      onTap: () => showPerson(devicesView, item)
    })
    row.dataset.control = 'person:' + item.id
    return row
  }

  function waitingCard(item) {
    const card = node('div', '', 'panel waiting')
    const words = node('div', '', 'waiting-words')
    const question = node('p', 'Is the code on that phone ')
    question.append(node('strong', item.code, 'waiting-code'), node('span', '?'))
    words.append(node('strong', item.name + ' wants to join'), question)
    if (item.role === 'owner') words.append(node('p', 'Can manage then', 'details'))
    card.append(initial(item.name), words, rowButton('review:' + item.id, 'Let in', opener => letIn(opener, item), 'primary'))
    return card
  }

  function inviteRow(item) {
    const row = listRow({
      title: inviteTitle(item),
      details: (item.role === 'owner' || isUsual(item) ? '' : accessSummary(item) + ' · ') + 'Ends ' + endsText(item.expires) +
        (viewer.place ? ' · ' + away.inviteKind(item.place) : ''),
      onTap: () => openOpenInvite(row, item)
    })
    row.dataset.control = 'open-invite:' + item.id
    return row
  }

  // Each part of the list, and what it's made of. A part with nothing in it isn't there.
  const parts = {
    waiting: items => items.map(waitingCard),
    devices: items => [node('h2', 'Family'), listCard(...[...items].sort((a, b) => (b.id === viewer.id) - (a.id === viewer.id)).map(personRow))],
    invites: items => [node('h2', 'Open invites'), listCard(...items.map(inviteRow))]
  }

  function mountDevices() {
    const heading = node('h1', 'People')
    const back = node('a', '', 'people-back')
    back.href = '/'
    back.setAttribute('aria-label', 'Back to TV')
    back.append(icon('left'))
    const invite = rowButton('invite-open', '', openInvite, 'primary pill')
    invite.append(icon('plus'), node('span', 'Invite'))
    const header = node('div', '', 'heading people-heading')
    header.append(back, heading, invite)
    const loading = node('p', 'Looking who’s here…')
    loading.role = 'status'
    const error = node('p', '', 'inline-error')
    error.role = 'status'
    const recovery = box(error, button('Try again', () => void refresh()))
    recovery.hidden = true
    const slots = Object.fromEntries(Object.keys(parts).map(kind => {
      const slot = node('section', '', 'people-part people-' + kind)
      slot.hidden = true
      return [kind, slot]
    }))
    const lists = node('div', '', 'people-lists')
    const other = node('div', '', 'people-other')
    other.append(slots.invites, ...away.panels())
    lists.append(loading, recovery, slots.waiting, slots.devices, other)
    const person = node('div')
    person.hidden = true
    main.replaceChildren(header, lists, person)
    devicesView = { slots, header, lists, person, loading, recovery, error, heading, invite, overview: null, screen: null, told: new Set() }
    enterScreen(heading)
  }

  function updateDevices(view, overview) {
    if (inviteLink && !overview.invites.some(item => item.id === inviteLink.id)) removeInviteLink()
    // An invite that's gone may be the one that got no answer. Asking for it again would bring back a dead link.
    if (view.invites?.some(old => !overview.invites.some(item => item.id === old.id))) view.lastInvite = null
    view.invites = overview.invites
    const active = document.activeElement
    for (const [kind, render] of Object.entries(parts)) {
      const slot = view.slots[kind]
      const items = overview[kind]
      // Last seen changes all the time and the list doesn't show it.
      // What it does show is when an invite ends, and tomorrow that's "today".
      const signature = JSON.stringify(items.map(({ lastSeen, ...item }) => [item, item.expires && endsText(item.expires)]))
      if (slot.dataset.signature === signature) continue
      slot.dataset.signature = signature
      slot.hidden = !items.length
      slot.replaceChildren(...items.length ? render(items) : [])
    }
    if (!dialog.open && active.dataset.control && !active.isConnected) restoreControl(view, active.dataset.control)
    view.loading.hidden = true
    view.overview = overview
    tell({ joining: overview.waiting.length })
    tellWaiting(view, overview.waiting)
    renderPerson(view)
  }

  // Somebody asks while the sheet with their link is still open over the list. It's said there, with the way on.
  function tellWaiting(view, waiting) {
    const next = waiting.find(item => !view.told.has(item.id))
    if (!next || !shareSheet || !dialog.open || dialog.firstChild !== shareSheet) return
    view.told.add(next.id)
    view.asking = toast({ text: [{ name: next.name }, ' wants to join.'], stays: true, action: { label: 'Check the code', onClick: opener => letIn(opener, next) } })
  }

  function restoreControl(view, key) {
    if (!view) return
    const target = findControl(main, key) ?? view.screen?.back ?? view.heading
    target.focus({ preventScroll: true })
  }

  async function refresh({ automatic = false } = {}) {
    const view = devicesView
    if (!view || (automatic && view.refreshing)) return
    view.refreshing = true
    const sequence = ++refreshSequence
    const current = () => view === devicesView && sequence === refreshSequence
    try {
      const overview = await read('/api/devices', current)
      if (!current()) return
      const lost = document.activeElement !== document.body && view.recovery.contains(document.activeElement)
      view.recovery.hidden = true
      if (lost && !dialog.open) view.heading.focus()
      strip('')
      updateDevices(view, overview)
    } catch (error) {
      if (!current()) return
      if (error.message === 'access-denied') await onAccessLost()
      else {
        view.loading.hidden = true
        // With the list on the screen a line over it is enough: it's asked for again every few seconds.
        if (view.overview) strip('Couldn’t refresh People. Trying again.')
        else {
          view.error.textContent = 'Couldn’t open People.' + (error.reason ? ' ' + error.reason : '')
          view.recovery.hidden = false
        }
      }
    } finally {
      if (current()) view.refreshing = false
    }
  }

  mountDevices()
  void refresh()
  const poll = setInterval(() => {
    if (awake()) void refresh({ automatic: true })
  }, 3000)

  return {
    refresh: ({ changed = false } = {}) => refresh({ automatic: !changed }),
    onShow: () => renderPerson(devicesView),
    onHashChange: () => renderPerson(devicesView),
    // The list under the sheet says it too.
    onDialogChange() { if (!dialog.open) devicesView?.asking?.close() },
    returnFocus: key => restoreControl(devicesView, key),
    // Only this page has the link.
    wouldLose: () => inviteLink && 'The invite link you made can’t be shown again. You’d have to make a new one.',
    stop() {
      inviteGeneration++
      clearInterval(poll)
      setInviteLink(null)
      devicesView?.screen?.stop() // Nobody looks up any more whether a switch was saved.
      shareSheet = devicesView = null
    }
  }
}
