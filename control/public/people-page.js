import { accessChooser, accessSummary, personScreen, roleName } from './people.js'
import { qrSvg } from './qr.js'
import { switches, withRight } from './rights.js'

// People, for owners: who waits for a yes, everybody and what they may do, invites, and this device away from home.
export function peopleScreen({
  main, viewer, isShown, awake, node, box, panel, button, status, run, inputWithDraft, readDraft, saveDraft, rowButton,
  api, read, changeNumber, problem, notify, enterScreen, showDialog, dialog, findControl, onAccessLost, away, reload, tell
}) {
  let devicesView
  let inviteLink
  let inviteExpiry
  let inviteGeneration = 0
  let refreshSequence = 0

  const ownerDraft = item => 'owner:' + viewer.id + ':' + item

  function inviteShareLinks(link, name) {
    const subject = name ? 'Join Hafa TV — ' + name : 'Join Hafa TV'
    const body = (viewer.place === 'away' ? 'Turn on Tailscale and open this' : 'Open this on the home Wi-Fi') + ', then press Ask to join:\n' + link +
      '\nIt works once and lasts 24 hours. Keep using the same browser.'
    return {
      mailto: 'mailto:?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body),
      sms: 'sms:?&body=' + encodeURIComponent(body)
    }
  }

  function inviteForm() {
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
    const starting = { role: 'member', rights: switches }
    let access = starting
    try {
      const { role, rights } = JSON.parse(readDraft(draft))
      access = { role: role === 'owner' ? role : 'member', rights: switches.filter(right => rights.includes(right)) }
    } catch { /* Start with a member who may do everything. */ }
    const chooser = accessChooser({ node, button }, 'invite', {
      onRole: role => choose({ ...access, role }),
      onRight: (right, on) => choose({ ...access, rights: withRight(access.rights, right, on) })
    })
    function choose(next) {
      access = next
      saveDraft(draft, access === starting ? null : JSON.stringify(access))
      chooser.update(access)
    }
    choose(access)
    form.append(nameWrapper, chooser.element)
    const error = status()
    const control = node('button', 'Create invite link', 'primary')
    control.type = 'submit'
    control.dataset.singleTap = ''
    form.append(control, error)
    let cooldownUntil = -Infinity
    form.addEventListener('submit', event => {
      event.preventDefault()
      if (control.disabled || performance.now() < cooldownUntil) return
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
        view.lastInvite = null
        cooldownUntil = performance.now() + 600
        if (generation !== inviteGeneration) return
        choose(starting) // The next invite shouldn't make an owner by accident.
        nameInput.value = ''
        saveDraft(nameDraft, null)
        setInviteLink({
          id: invitation.id,
          url: location.origin + '/join#' + invitation.secret,
          name: invitation.name ?? null
        }, invitation.expires)
        devicesView.share.replaceChildren(sharePanel())
        if (!dialog.open && (document.activeElement === document.body || form.contains(document.activeElement))) {
          const linkInput = devicesView.share.querySelector('input')
          linkInput.focus()
          linkInput.setSelectionRange?.(0, 0)
          devicesView.share.querySelector('svg')?.scrollIntoView({ block: 'nearest' })
        }
        notify('Invite link created.')
        await refresh()
      })
    })
    return form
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
    setInviteLink(null)
    if (!devicesView) return
    const returnFocus = devicesView.share.contains(document.activeElement)
    devicesView.share.replaceChildren()
    if (returnFocus) devicesView.heading.focus()
  }

  function sharePanel() {
    const link = inviteLink.url
    const name = inviteLink.name
    const qrWrap = node('div', '', 'invite-qr')
    try {
      qrWrap.append(qrSvg(link, { label: 'QR code for the invite link' }))
    } catch {
      // Keep the link and share actions available if a host address exceeds QR capacity.
    }
    const label = node('label', 'Invite link')
    const input = node('input')
    input.readOnly = true
    input.value = link
    label.append(input)
    const actions = node('div', '', 'actions')
    actions.append(button('Copy link', async () => {
      try {
        await navigator.clipboard.writeText(link)
        notify('Invite link copied.')
      } catch {
        input.focus()
        input.select()
        notify('Select and copy the invite link.')
      }
    }, 'primary'))
    const { mailto, sms } = inviteShareLinks(link, name)
    const email = node('a', 'Email', 'button-link')
    email.href = mailto
    const smsLink = node('a', 'Text message', 'button-link')
    smsLink.href = sms
    actions.append(email, smsLink)
    if (navigator.share) actions.append(button('Share link', async () => {
      try {
        await navigator.share({ title: 'Join Hafa TV', url: link })
      } catch (error) {
        if (error.name !== 'AbortError') notify('Sharing is unavailable. Copy the link instead.')
      }
    }))
    const details = box(label, ...(viewer.place ? [node('p', away.inviteKind(viewer.place) + '.', 'details')] : []), actions)
    details.classList.add('invite-share-details')
    const result = node('div', '', 'invite-link')
    if (qrWrap.childElementCount) result.append(qrWrap)
    result.append(details)
    return result
  }

  function rows(items, empty, render) {
    if (!items.length) return node('p', empty)
    const list = node('ul', '', 'rows')
    for (const item of items) {
      const entry = node('li')
      entry.append(render(item))
      list.append(entry)
    }
    return list
  }

  function row(title, details, ...buttons) {
    const element = node('div', '', 'row')
    const description = node('div')
    description.append(node('strong', title), node('p', details, 'details'))
    const actions = node('div', '', 'actions')
    actions.append(...buttons)
    element.append(description, actions)
    return element
  }

  function editName(opener, device, approval) {
    const draft = ownerDraft((approval ? 'confirm:' : 'rename:') + device.id)
    const field = inputWithDraft('Device name', draft, device.name)
    const description = approval
      ? box(node('p', 'Check that they see this same code on their device.'), node('output', device.code, 'code'),
        node('p', roleName(device.role) + ' · ' + accessSummary(device), 'details'))
      : node('p', 'Use a name that helps you recognize this device.')
    showDialog(opener, approval ? 'Match the codes' : 'Rename device', description,
      approval ? 'Codes match' : 'Save name', async () => {
        if (!field.input.reportValidity()) throw Error('invalid-name')
        const payload = { id: device.id, name: field.input.value }
        if (approval) payload.code = device.code
        let message = approval ? 'Device approved.' : 'Name saved.'
        try {
          const reply = await api(approval ? '/api/joins/confirm' : '/api/devices/rename', payload)
          if (reply.alreadyApproved) message = 'This device was already approved.'
        } catch (error) {
          if (!approval || !['used', 'cancelled', 'expired', 'join-unavailable'].includes(error.message)) throw error
          message = {
            used: 'Someone already approved a device with this invite.',
            cancelled: 'This invite was cancelled.',
            expired: 'This invite expired.',
            'join-unavailable': 'This request is no longer waiting for approval.'
          }[error.message]
        }
        if (readDraft(draft) === payload.name) saveDraft(draft, null)
        return message
      }, { field, explicit: approval, discard: approval ? undefined : () => saveDraft(draft, null) })
  }

  function removeDevice(opener, device) {
    showDialog(opener, 'Remove device?', node('p', device.name + ' will need a new invite to use Hafa TV again.'),
      'Remove device', async () => {
        await api('/api/devices/remove', { id: device.id })
        if (device.id === viewer.id) await reload('Device removed.')
        return 'Device removed.'
      })
  }

  function changeRole(opener, device, role) {
    const self = device.id === viewer.id
    const owner = role === 'owner'
    const text = owner
      ? 'Owners can do everything. They can also invite, change and remove people, including you.'
      : self
        ? 'You won’t see People any more, and only another owner can change that back. Invites you made are cancelled.'
        : device.name + ' won’t be able to invite, change or remove people any more. Invites they made are cancelled. You can choose what else they can do next.'
    showDialog(opener, 'Make ' + (self ? 'yourself' : device.name) + (owner ? ' an owner?' : ' a member?'),
      node('p', text), owner ? 'Make owner' : 'Make member', async () => {
        await api('/api/devices/role', { id: device.id, role })
        return owner ? device.name + ' is an owner now.' : device.name + ' is a member now.'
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
      if (!document.querySelector('#notice').textContent) notify('That device was removed.')
    }
    const previous = view.screen
    if (previous && previous.id !== person?.id) {
      previous.stop()
      view.screen = null
      view.person.replaceChildren()
    }
    view.header.hidden = view.columns.hidden = Boolean(person)
    view.person.hidden = !person
    if (person && !view.screen) {
      view.screen = personScreen({
        node, panel, button, api, notify, isViewer: device => device.id === viewer.id,
        onBack: () => backToDevices(view),
        onRename: (opener, device) => editName(opener, device, false),
        onRole: changeRole, onRemove: removeDevice, onSaved: () => void refresh(),
        errorText: error => problem[error.message] ?? problem['try-again']
      }, person)
      view.person.append(view.screen.element)
      window.scrollTo(0, 0)
      enterScreen(view.screen.heading)
    }
    view.screen?.update(person, devices.filter(device => device.role === 'owner').length === 1)
    if (previous && !person) {
      document.title = 'People · Hafa TV'
      window.scrollTo(0, view.scroll ?? 0)
      if (!dialog.open) restoreControl(view, 'person:' + previous.id)
    }
  }

  function rowButton(key, label, action, className) {
    const control = button(label, event => action(event.currentTarget), className)
    control.dataset.control = key
    return control
  }

  const deviceSections = [
    ['waiting', 'Waiting for approval', 'No devices waiting for approval.', item =>
      row(item.name, roleName(item.role) + ' · Code ' + item.code,
        rowButton('review:' + item.id, 'Review code', opener => editName(opener, item, true), 'primary'))],
    ['devices', 'People', 'No approved devices.', item => {
      const control = rowButton('person:' + item.id, '', () => showPerson(devicesView, item), 'person-row')
      const text = node('span', '', 'person-row-text')
      text.append(node('strong', item.name),
        node('span', roleName(item.role) + ' · ' + accessSummary(item) + (item.id === viewer.id ? ' · This device' : ''), 'details'))
      const arrow = node('span', '', 'person-row-arrow')
      arrow.setAttribute('aria-hidden', 'true')
      control.append(text, arrow)
      return control
    }],
    ['invites', 'Open invites', 'No open invites.', item => {
      const expires = new Date(item.expires).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
      const recovery = inviteLink?.id === item.id ? '' : '. This link can’t be shown again. If you lost it, cancel this invite and make a new one.'
      const title = item.name ? item.name + ' · ' + roleName(item.role) : roleName(item.role) + ' invite'
      return row(title, (viewer.place ? away.inviteKind(item.place) + ' · ' : '') + accessSummary(item) + '. Expires ' + expires + recovery,
        rowButton('cancel:' + item.id, 'Cancel invite', opener => {
          showDialog(opener, 'Cancel invite?', node('p', 'Anyone waiting on this link will need a new invite.'), 'Cancel invite', async () => {
            if (devicesView) devicesView.lastInvite = null // It may be this one, and it won't work anymore.
            try { await api('/api/invites/cancel', { id: item.id }) } catch (error) {
              if (error.message !== 'cancelled') throw error // Somebody else did it, or an earlier try did.
            }
            if (inviteLink?.id === item.id) {
              setInviteLink(null)
              devicesView?.share.replaceChildren()
            }
            return 'Invite cancelled.'
          })
        }, 'danger'))
    }]
  ]

  function mountDevices() {
    const share = node('div', '', 'share-slot')
    if (inviteLink) share.append(sharePanel())
    const invite = panel(node('h2', 'Invite a device'), node('p', 'Each link works once and lasts 24 hours.' +
      (viewer.place === 'away' ? ' Links made on this page need Tailscale. For someone without it, make the link on the home page.' : '')), inviteForm(), share)
    const sections = deviceSections.map(([, title]) => panel(node('h2', title), node('div')))
    const columns = node('div', '', 'controls')
    const [waiting, people, openInvites] = sections
    people.firstChild.after(node('p', 'Tap somebody to change what they can do.', 'details'))
    columns.append(box(waiting, people), box(invite, openInvites, ...away.panels()))
    const heading = node('h1', 'People')
    const error = node('p', 'Couldn’t refresh People.', 'inline-error')
    error.role = 'status'
    const retry = button('Try again', event => void refresh({ opener: event.currentTarget }))
    const recovery = box(error, retry)
    recovery.hidden = true
    const loading = node('p', 'Loading devices…')
    loading.role = 'status'
    const header = box(heading, loading)
    header.classList.add('heading')
    const person = node('div')
    main.replaceChildren(header, recovery, columns, person)
    columns.hidden = person.hidden = true
    devicesView = {
      lists: sections.map(section => section.lastChild), header, columns, person, loading, recovery, error, retry, heading, share,
      overview: null, screen: null
    }
    enterScreen(heading)
  }

  function updateDevices(view, overview) {
    if (inviteLink && !overview.invites.some(item => item.id === inviteLink.id)) removeInviteLink()
    // An invite that's gone may be the one that got no answer. Asking for it again would bring back a dead link.
    if (view.invites?.some(old => !overview.invites.some(item => item.id === old.id))) view.lastInvite = null
    view.invites = overview.invites
    const active = document.activeElement
    for (const [index, [kind, , empty, render]] of deviceSections.entries()) {
      const list = view.lists[index]
      const items = overview[kind]
      // Last seen changes all the time and the list doesn't show it.
      const signature = JSON.stringify([items.map(({ lastSeen, ...item }) => item), kind === 'invites' ? inviteLink?.id : null])
      if (list.dataset.signature === signature) continue
      list.dataset.signature = signature
      list.parentElement.classList.toggle('empty-list', !items.length)
      list.parentElement.firstChild.hidden = !items.length
      list.replaceChildren(rows(items, empty, render))
    }
    if (!dialog.open && active.dataset.control && !active.isConnected) restoreControl(view, active.dataset.control)
    view.loading.hidden = true
    view.overview = overview
    tell({ joining: overview.waiting.length })
    renderPerson(view)
  }

  function restoreControl(view, key) {
    if (!view) return
    const target = findControl(main, key) ?? view.screen?.back ?? view.heading
    target.focus({ preventScroll: true })
  }

  async function refresh({ automatic = false, opener } = {}) {
    const view = devicesView
    if (!view || (automatic && view.refreshing)) return
    view.refreshing = true
    const sequence = ++refreshSequence
    const current = () => view === devicesView && sequence === refreshSequence
    const active = document.activeElement
    try {
      const overview = await read('/api/devices', current)
      if (!current()) return
      if (!dialog.open && (document.activeElement === view.retry ||
          (opener === view.retry && document.activeElement === active))) (view.screen?.back ?? view.heading).focus()
      view.recovery.hidden = true
      updateDevices(view, overview)
    } catch (error) {
      if (!current()) return
      if (error.message === 'access-denied') await onAccessLost()
      else {
        view.loading.hidden = true
        view.error.textContent = 'Couldn’t refresh People.' + (error.reason ? ' ' + error.reason : '')
        view.recovery.hidden = false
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
    returnFocus: key => restoreControl(devicesView, key),
    stop() {
      inviteGeneration++
      clearInterval(poll)
      setInviteLink(null)
      devicesView = null
    }
  }
}
