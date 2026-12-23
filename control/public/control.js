const main = document.querySelector('main')
const nav = document.querySelector('nav')
const dialog = document.querySelector('dialog')
const notice = document.querySelector('#notice')
const draftPrefix = 'hafa-control:'
let viewer
let poll
let toast
let inviteLink
let screenGeneration = 0
let refreshSequence = 0
let devicesView
let discardDialogDraft
let dialogOpener

const problem = {
  'invalid-name': 'Enter a device name with up to 64 characters.',
  'invalid-invite': 'This invite link doesn’t work. Ask for a new link.',
  expired: 'This invite expired. Ask for a new link.',
  used: 'Someone already used this invite. Ask for a new link for this device.',
  cancelled: 'This invite was cancelled. Ask for a new link.',
  declined: 'This request was declined. Ask for a new invite if you still need access.',
  removed: 'This device’s access ended. Ask an owner for a new invite.',
  'last-owner': 'Add another owner before removing this device.',
  'code-mismatch': 'The codes don’t match. Check the code on the other device.',
  'already-approved': 'This device already has access.',
  'join-unavailable': 'This request has changed. Refresh Devices to see who is waiting.',
  'device-unavailable': 'This device was already removed. Refresh Devices to see the current list.',
  'invite-unavailable': 'This invite is gone. Refresh Devices to see the current list.',
  'already-waiting': 'This device is already waiting for approval. Reload to see its code.',
  'fresh-cookie-required': 'Open a new invite to ask to join again.',
  'cookie-required': 'Allow cookies for Hafa TV and try again.',
  'invite-full': 'This invite has too many requests. Ask for a new link.',
  'slow-down': 'Wait a minute and try again.',
  'access-denied': 'Access changed. Reload the page to continue.',
  'try-again': 'Couldn’t connect to Hafa TV. Try again.'
}

function node(tag, text, className) {
  const element = document.createElement(tag)
  if (text) element.textContent = text
  if (className) element.className = className
  return element
}

function box(...children) {
  const element = node('div', '', 'stack')
  element.append(...children)
  return element
}

function panel(...children) {
  const element = node('section', '', 'panel stack')
  element.append(...children)
  return element
}

function button(text, action, className) {
  const element = node('button', text, className)
  element.type = 'button'
  element.addEventListener('click', action)
  return element
}

function status() {
  const line = node('p', '', 'inline-error')
  line.role = 'status'
  line.hidden = true
  return line
}

function setStatus(line, error) {
  line.hidden = !error
  line.textContent = error ? (problem[error.message] ?? problem['try-again']) : ''
}

function notify(message, announceOnly = false) {
  clearTimeout(toast)
  notice.classList.toggle('sr-only', announceOnly)
  notice.textContent = message
  toast = setTimeout(() => { notice.textContent = '' }, 4000)
}

async function api(path, data) {
  const options = { signal: AbortSignal.timeout(10_000) }
  if (data !== undefined) {
    options.method = 'POST'
    options.headers = { 'Content-Type': 'application/json' }
    options.body = JSON.stringify(data)
  }
  const reply = await fetch(path, options)
  if (reply.status === 204) return {}
  const value = await reply.json()
  if (!reply.ok) throw Error(value.error)
  return value
}

async function run(control, errorLine, action) {
  if (control.disabled) return
  control.disabled = true
  setStatus(errorLine)
  try { await action() } catch (error) {
    if (error.message === 'access-denied' && errorLine.isConnected) await load()
    else setStatus(errorLine, error)
  } finally {
    control.disabled = false
  }
}

function submit(form, text, errorLine, action) {
  const control = node('button', text, 'primary')
  control.type = 'submit'
  form.append(control, errorLine)
  form.addEventListener('submit', event => {
    event.preventDefault()
    void run(control, errorLine, action)
  })
}

function inputWithDraft(label, key, initial = '') {
  const wrapper = node('label', label)
  const input = node('input')
  input.required = true
  input.maxLength = 64
  input.autocomplete = 'off'
  input.value = readDraft(key) ?? initial
  input.addEventListener('input', () => saveDraft(key, input.value))
  wrapper.append(input)
  return { wrapper, input }
}

function readDraft(key) {
  try { return sessionStorage.getItem(draftPrefix + key) } catch { return null }
}

function saveDraft(key, value) {
  try {
    if (value == null) sessionStorage.removeItem(draftPrefix + key)
    else sessionStorage.setItem(draftPrefix + key, value)
  } catch {
    // The page still works if the browser disables tab storage.
  }
}

function clearOwnerDrafts(owner = null) {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(draftPrefix + 'owner:') && (!owner || !key.startsWith(draftPrefix + 'owner:' + owner + ':'))) {
        sessionStorage.removeItem(key)
      }
    }
  } catch {
    // Tab storage is optional.
  }
}

function enterScreen(heading) {
  document.title = heading.textContent + ' · Hafa TV'
  main.setAttribute('aria-busy', 'false')
  focusHeading(heading)
}

function focusHeading(heading) {
  heading.tabIndex = -1
  heading.focus()
}

function showEntry(title, ...content) {
  const heading = node('h1', title)
  const entry = panel(heading, ...content)
  entry.classList.add('entry')
  main.replaceChildren(entry)
  enterScreen(heading)
}

function signedOut() {
  showEntry('Ask to join Hafa TV', node('p', 'Open an invite link from a Hafa TV owner to ask for access on this device. After you join, save this page as a browser bookmark.'))
}

function clearInvite(error) {
  history.replaceState(error ? { inviteError: error } : null, '', '/join')
}

function joinForm(secret, generation) {
  const form = node('form')
  const draft = 'join:name'
  const { wrapper, input } = inputWithDraft('Name this device', draft)
  const error = status()
  form.append(wrapper)
  submit(form, 'Ask to join', error, async () => {
    const name = input.value
    if (!name.trim()) throw Error('invalid-name')
    async function ask() {
      if (generation !== screenGeneration) return
      await api('/api/join-cookie', {})
      if (generation !== screenGeneration) return
      return api('/api/join', { secret, name })
    }
    try {
      // Serialize cookie initialization and enrollment across tabs in this browser.
      const result = navigator.locks ? await navigator.locks.request('hafa-control-join', ask) : await ask()
      if (generation !== screenGeneration) return
      saveDraft(draft, null)
      clearInvite()
      if (result.state === 'waiting') waiting(result, generation)
      else if (result.state === 'active') await load()
      else terminal(result.state)
    } catch (failure) {
      if (generation !== screenGeneration) return
      if (failure.message === 'already-approved') return load()
      if (failure.message === 'already-waiting') return load()
      if (!['expired', 'used', 'cancelled', 'invalid-invite', 'invite-full'].includes(failure.message)) throw failure
      clearInvite(failure.message)
      terminal(failure.message)
    }
  })
  showEntry('Join Hafa TV', node('p', 'Ask for access on this phone or computer.'), form)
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

function waiting(session, generation) {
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
      if (generation !== screenGeneration) return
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
    if (generation === screenGeneration) poll = setTimeout(check, 2000)
  }
  poll = setTimeout(check, 2000)
}

function renderNav() {
  const owner = viewer.role === 'owner'
  nav.hidden = !owner
  for (const anchor of nav.querySelectorAll('a')) {
    if (anchor.pathname === location.pathname) anchor.setAttribute('aria-current', 'page')
    else anchor.removeAttribute('aria-current')
  }
}

function photos() {
  const heading = node('h1', 'Photos')
  main.replaceChildren(panel(heading,
    node('p', 'Photo controls are coming soon. You can bookmark this page to return on this device.')))
  enterScreen(heading)
}

const roleName = role => role === 'owner' ? 'Owner' : 'Member'
const ownerDraft = item => 'owner:' + viewer.id + ':' + item

function inviteForm() {
  const form = node('form')
  const label = node('label', '', 'access-field')
  const labelText = node('span', 'Access')
  labelText.id = 'invite-access-label'
  const select = node('select')
  select.setAttribute('aria-labelledby', labelText.id)
  for (const role of ['member', 'owner']) {
    const option = node('option', roleName(role))
    option.value = role
    select.append(option)
  }
  const draft = ownerDraft('invite-role')
  select.value = readDraft(draft) === 'owner' ? 'owner' : 'member'
  select.addEventListener('change', () => saveDraft(draft, select.value))
  label.append(labelText, select)
  const explanation = node('p', '', 'details')
  function explain() {
    explanation.textContent = select.value === 'owner'
      ? 'Owners can invite, approve, and remove devices.'
      : 'Members can use Hafa TV without managing devices.'
  }
  select.addEventListener('change', explain)
  explain()
  form.append(label, explanation)
  const error = status()
  submit(form, 'Create invite link', error, async () => {
    const generation = screenGeneration
    const invitation = await api('/api/invites', { role: select.value })
    if (generation !== screenGeneration) return
    inviteLink = { id: invitation.id, url: location.origin + '/join#' + invitation.secret }
    devicesView.share.replaceChildren(sharePanel())
    if (!dialog.open && (document.activeElement === document.body || form.contains(document.activeElement))) {
      devicesView.share.querySelector('input').focus()
    }
    notify('Invite link created.')
    await refresh()
  })
  return form
}

function sharePanel() {
  const label = node('label', 'Invite link')
  const input = node('input')
  input.readOnly = true
  input.value = inviteLink.url
  label.append(input)
  const actions = node('div', '', 'actions')
  const link = inviteLink.url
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
  if (navigator.share) actions.append(button('Share link', async () => {
    try {
      await navigator.share({ title: 'Join Hafa TV', url: link })
    } catch (error) {
      if (error.name !== 'AbortError') notify('Sharing is unavailable. Copy the link instead.')
    }
  }))
  const result = box(label, actions)
  result.classList.add('invite-link')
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

function showDialog(opener, title, description, label, action, { field, explicit = false, discard } = {}) {
  const heading = node('h2', title)
  heading.id = 'dialog-title'
  const form = node('form')
  const error = status()
  const back = button('Back', dismissDialog)
  const generation = screenGeneration
  dialogOpener = opener
  async function finish() {
    const message = await action()
    if (generation !== screenGeneration) return
    if (dialog.open && dialog.firstChild === form) closeDialog()
    notify(message)
    await refresh()
  }
  form.append(heading, description)
  if (field) form.append(field.wrapper)
  if (explicit) {
    const confirm = button(label, () => void run(confirm, error, finish), 'primary')
    form.append(confirm, error)
    form.addEventListener('submit', event => event.preventDefault())
  } else submit(form, label, error, finish)
  form.append(back)
  discardDialogDraft = discard
  dialog.replaceChildren(form)
  dialog.showModal()
  if (explicit) focusHeading(heading)
  else if (field) field.input.focus()
  else back.focus()
}

function closeDialog() {
  dialog.close()
  if (dialogOpener.isConnected) dialogOpener.focus()
  else restoreControl(devicesView, dialogOpener.dataset.control)
}

function dismissDialog() {
  discardDialogDraft?.()
  closeDialog()
}

dialog.addEventListener('cancel', event => {
  event.preventDefault()
  dismissDialog()
})

function editName(opener, device, approval) {
  const draft = ownerDraft((approval ? 'confirm:' : 'rename:') + device.id)
  const field = inputWithDraft('Device name', draft, device.name)
  const description = approval
    ? box(node('p', 'Check that they see this same code on their device.'), node('output', device.code, 'code'))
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
      if (device.id === viewer.id) await load('Device removed.')
      return 'Device removed.'
    })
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
  ['devices', 'Approved devices', 'No approved devices.', (item, soleOwner) => {
    const onlyOwner = item.role === 'owner' && soleOwner
    const details = roleName(item.role) + (item.id === viewer.id ? ' · This device' : '')
    return row(item.name, details + (onlyOwner ? ' · Add another owner before removing this device.' : ''),
      rowButton('rename:' + item.id, 'Rename', opener => editName(opener, item, false)),
      ...(onlyOwner ? [] : [rowButton('remove:' + item.id, 'Remove', opener => removeDevice(opener, item), 'danger')]))
  }],
  ['invites', 'Open invites', 'No open invites.', item => {
    const expires = new Date(item.expires).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
    const recovery = inviteLink?.id === item.id ? '' : '. This link can’t be shown again. If you lost it, cancel this invite and make a new one.'
    return row(roleName(item.role) + ' invite', 'Expires ' + expires + recovery,
      rowButton('cancel:' + item.id, 'Cancel invite', opener => {
        showDialog(opener, 'Cancel invite?', node('p', 'Anyone waiting on this link will need a new invite.'), 'Cancel invite', async () => {
          await api('/api/invites/cancel', { id: item.id })
          if (inviteLink?.id === item.id) {
            inviteLink = null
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
  const invite = panel(node('h2', 'Invite a device'), node('p', 'Each link works once and lasts 24 hours.'), inviteForm(), share)
  const sections = deviceSections.map(([, title]) => panel(node('h2', title), node('div')))
  const columns = node('div', '', 'controls')
  const [waiting, approved, openInvites] = sections
  columns.append(box(waiting, invite), box(approved, openInvites))
  const heading = node('h1', 'Devices')
  const refreshButton = button('Refresh', () => void refresh())
  const error = node('p', 'Couldn’t refresh Devices.', 'inline-error')
  error.role = 'status'
  const retry = button('Try again', event => void refresh({ opener: event.currentTarget }))
  const recovery = box(error, retry)
  recovery.hidden = true
  const loading = node('p', 'Loading devices…')
  loading.role = 'status'
  main.replaceChildren(box(heading, loading), recovery, columns)
  main.firstChild.classList.add('heading')
  main.firstChild.append(refreshButton)
  columns.hidden = true
  devicesView = { lists: sections.map(section => section.lastChild), columns, loading, recovery, retry, refreshButton, share }
  enterScreen(heading)
}

function updateDevices(view, overview) {
  if (inviteLink && !overview.invites.some(item => item.id === inviteLink.id)) {
    const returnFocus = view.share.contains(document.activeElement)
    inviteLink = null
    view.share.replaceChildren()
    if (returnFocus) view.refreshButton.focus()
  }
  const active = document.activeElement
  const soleOwner = overview.devices.filter(device => device.role === 'owner').length === 1
  for (const [index, [kind, , empty, render]] of deviceSections.entries()) {
    const list = view.lists[index]
    const items = overview[kind]
    const signature = JSON.stringify([items, kind === 'invites' ? inviteLink?.id : null])
    if (list.dataset.signature === signature) continue
    list.dataset.signature = signature
    list.parentElement.classList.toggle('empty-list', !items.length)
    list.parentElement.firstChild.hidden = !items.length
    list.replaceChildren(rows(items, empty, item => render(item, soleOwner)))
  }
  if (!dialog.open && active.dataset.control && !active.isConnected) restoreControl(view, active.dataset.control)
  view.loading.hidden = true
  view.columns.hidden = false
}

function restoreControl(view, key) {
  if (!view) return
  const replacement = Array.from(view.columns.querySelectorAll('[data-control]'))
    .find(control => control.dataset.control === key)
  const target = replacement ?? view.refreshButton
  target.focus()
}

async function refresh({ automatic = false, opener } = {}) {
  const view = devicesView
  if (!view || (automatic && view.refreshing)) return
  view.refreshing = true
  const sequence = ++refreshSequence
  const current = () => view === devicesView && sequence === refreshSequence
  const active = document.activeElement
  try {
    const overview = await api('/api/devices')
    if (!current()) return
    if (!dialog.open && (document.activeElement === view.retry ||
        (opener === view.retry && document.activeElement === active))) view.refreshButton.focus()
    view.recovery.hidden = true
    updateDevices(view, overview)
  } catch (error) {
    if (!current()) return
    if (error.message === 'access-denied') await load()
    else {
      view.loading.hidden = true
      view.recovery.hidden = false
    }
  } finally {
    if (current()) view.refreshing = false
  }
}

async function load(message) {
  const generation = ++screenGeneration
  const inviteSecret = location.pathname === '/join' ? location.hash.slice(1) : ''
  clearTimeout(poll)
  devicesView = null
  nav.hidden = true
  if (dialog.open) dialog.close()
  main.setAttribute('aria-busy', 'true')
  try {
    const session = await api('/api/session')
    if (generation !== screenGeneration) return
    viewer = session
    if (viewer.state === 'active') {
      clearOwnerDrafts(viewer.role === 'owner' ? viewer.id : null)
      if (location.pathname === '/join') {
        history.replaceState(null, '', '/')
        message ??= 'This device already has access.'
      } else if (location.pathname === '/devices' && viewer.role !== 'owner') history.replaceState(null, '', '/')
      renderNav()
      if (location.pathname === '/devices') {
        mountDevices()
        void refresh()
        poll = setInterval(() => {
          if (document.visibilityState === 'visible') void refresh({ automatic: true })
        }, 3000)
      } else photos()
      if (message) notify(message)
      return
    }
    clearOwnerDrafts()
    inviteLink = null
    if (viewer.state === 'waiting') {
      if (inviteSecret) clearInvite()
      waiting(viewer, generation)
    } else if (inviteSecret) joinForm(inviteSecret, generation)
    else if (history.state?.inviteError) terminal(history.state.inviteError)
    else if (viewer.state === 'signed-out') signedOut()
    else terminal(viewer.state)
    if (message) notify(message)
  } catch (error) {
    if (generation !== screenGeneration) return
    showEntry('Couldn’t load Hafa TV', node('p', problem[error.message] ?? problem['try-again']),
      button('Try again', () => void load(), 'primary'))
  }
}

window.addEventListener('hashchange', () => {
  if (location.pathname === '/join') void load()
})
window.addEventListener('pagehide', () => {
  ++screenGeneration
  clearTimeout(poll)
  devicesView = null
  main.hidden = true
  nav.hidden = true
  if (dialog.open) dialog.close()
})
window.addEventListener('pageshow', event => {
  main.hidden = false
  if (event.persisted) void load()
})
document.querySelector('#reload').addEventListener('click', () => location.reload())
focusHeading(main.querySelector('h1'))
void load()
