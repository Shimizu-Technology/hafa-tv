const main = document.querySelector('main')
const nav = document.querySelector('nav')
const dialog = document.querySelector('dialog')
const notice = document.querySelector('#notice')
const devicesPage = location.pathname === '/devices'
const inviteSecret = location.pathname === '/join' ? location.hash.slice(1) : ''
const draftPrefix = 'hafa-control:'
let viewer
let poll
let toast
let overview
let inviteLink

const problem = {
  'invalid-name': 'Enter a device name with up to 64 characters.',
  'invalid-invite': 'This invite link doesn’t work. Ask for a new link.',
  expired: 'This invite expired. Ask for a new link.',
  used: 'Someone already used this invite. Ask for a new link for this device.',
  cancelled: 'This invite was cancelled. Ask for a new link.',
  declined: 'This request was declined. Ask for a new invite if you still need access.',
  removed: 'This device’s access ended. Ask an owner for a new invite.',
  'last-owner': 'Add another owner before removing this device.',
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

function notify(message) {
  clearTimeout(toast)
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
    if (['access-denied', 'already-approved'].includes(error.message)) {
      await load()
    } else {
      setStatus(errorLine, error)
    }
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

function showEntry(title, ...content) {
  const entry = panel(node('h1', title), ...content)
  entry.classList.add('entry')
  main.replaceChildren(entry)
}

function signedOut() {
  showEntry('Ask to join Hafa TV', node('p', 'Open an invite link from a Hafa TV owner to ask for access on this device. After you join, save this page as a browser bookmark.'))
}

function joinForm() {
  const form = node('form')
  const draft = 'join:name'
  const { wrapper, input } = inputWithDraft('Name this device', draft)
  const error = status()
  form.append(wrapper)
  submit(form, 'Ask to join', error, async () => {
    if (!input.value.trim()) throw Error('invalid-name')
    await api('/api/join-cookie', {})
    history.replaceState({ attemptedInvite: true }, '')
    try {
      const result = await api('/api/join', { secret: inviteSecret, name: input.value })
      saveDraft(draft, null)
      if (result.state === 'waiting') waiting(result)
      else terminal(result.state)
    } catch (failure) {
      if (!['expired', 'used', 'cancelled', 'invalid-invite'].includes(failure.message)) throw failure
      history.replaceState({ attemptedInvite: true, inviteError: failure.message }, '')
      terminal(failure.message)
    }
  })
  showEntry('Join Hafa TV', node('p', 'Ask for access on this phone or computer.'), form)
}

function terminal(state) {
  const titles = {
    expired: 'Invite expired',
    used: 'Invite already used',
    cancelled: 'Invite cancelled',
    declined: 'Request declined',
    removed: 'Device removed',
    'invalid-invite': 'Invite link unavailable'
  }
  showEntry(titles[state] ?? 'Ask for an invite', node('p', problem[state] ?? problem['invalid-invite']))
}

function waiting(session) {
  clearTimeout(poll)
  const line = status()
  const retry = button('Check again', () => void check())
  retry.hidden = true
  showEntry('Waiting for approval',
    node('p', 'Show this code to the person who invited you. This page will update when they approve your device.'),
    node('output', session.code, 'code'), line, retry)

  async function check() {
    clearTimeout(poll)
    retry.disabled = true
    try {
      const current = await api('/api/session')
      if (current.state === 'active') {
        location.replace('/')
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
    poll = setTimeout(check, 2000)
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
  main.replaceChildren(panel(node('h1', 'Photos'),
    node('p', 'Photo controls are coming soon. You can bookmark this page to return on this device.')))
}

const roleName = role => role === 'owner' ? 'Owner' : 'Member'
const ownerDraft = item => 'owner:' + viewer.id + ':' + item

function inviteForm() {
  const form = node('form')
  const label = node('label', 'Access')
  const select = node('select')
  for (const role of ['member', 'owner']) {
    const option = node('option', roleName(role))
    option.value = role
    select.append(option)
  }
  const draft = ownerDraft('invite-role')
  select.value = readDraft(draft) === 'owner' ? 'owner' : 'member'
  select.addEventListener('change', () => saveDraft(draft, select.value))
  label.append(select)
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
    const invitation = await api('/api/invites', { role: select.value })
    inviteLink = { id: invitation.id, url: location.origin + '/join#' + invitation.secret }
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

function showDialog(title, description, label, action, field = null) {
  const heading = node('h2', title)
  heading.id = 'dialog-title'
  const form = node('form')
  const error = status()
  const cancel = button('Back', () => dialog.close())
  form.append(heading, description)
  if (field) form.append(field.wrapper)
  submit(form, label, error, action)
  form.append(cancel)
  dialog.replaceChildren(form)
  dialog.showModal()
  if (field) field.input.focus()
  else cancel.focus()
}

function editName(device, approval) {
  const draft = ownerDraft((approval ? 'confirm:' : 'rename:') + device.id)
  const field = inputWithDraft('Device name', draft, device.name)
  const description = approval
    ? box(node('p', 'Check that they see this same code on their device.'), node('output', device.code, 'code'))
    : node('p', 'Use a name that helps you recognize this device.')
  showDialog(approval ? 'Match the codes' : 'Rename device', description,
    approval ? 'Codes match' : 'Save name', async () => {
      const payload = { id: device.id, name: field.input.value }
      if (approval) payload.code = device.code
      try {
        await api(approval ? '/api/joins/confirm' : '/api/devices/rename', payload)
      } catch (error) {
        if (approval && ['used', 'cancelled', 'expired', 'join-unavailable'].includes(error.message)) {
          dialog.close()
          await refresh()
          notify(problem[error.message])
          return
        }
        throw error
      }
      saveDraft(draft, null)
      dialog.close()
      await refresh()
      notify(approval ? 'Device approved.' : 'Name saved.')
    }, field)
}

function removeDevice(device) {
  showDialog('Remove device?', node('p', device.name + ' will need a new invite to use Hafa TV again.'),
    'Remove device', async () => {
      await api('/api/devices/remove', { id: device.id })
      dialog.close()
      if (device.id === viewer.id) await load()
      else {
        await refresh()
        notify('Device removed.')
      }
    })
}

function renderDevices() {
  const invite = panel(node('h2', 'Invite a device'), node('p', 'Each link works once and lasts 24 hours.'), inviteForm())
  if (inviteLink) invite.append(sharePanel())
  const open = box(node('h2', 'Open invites'), rows(overview.invites, 'No open invites.', item => {
    const expires = new Date(item.expires).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
    return row(roleName(item.role) + ' invite', 'Expires ' + expires, button('Cancel invite', () => {
      showDialog('Cancel invite?', node('p', 'Anyone waiting on this link will need a new invite.'), 'Cancel invite', async () => {
        await api('/api/invites/cancel', { id: item.id })
        dialog.close()
        await refresh()
        notify('Invite cancelled.')
      })
    }, 'danger'))
  }))
  const waitingList = box(node('h2', 'Waiting for approval'), rows(overview.waiting, 'New requests will appear here after you refresh.',
    item => row(item.name, roleName(item.role) + ' · Code ' + item.code, button('Review code', () => editName(item, true), 'primary'))))
  const current = box(node('h2', 'Approved devices'), rows(overview.devices, 'No approved devices.', item =>
    row(item.name, roleName(item.role) + (item.id === viewer.id ? ' · This device' : ''),
      button('Rename', () => editName(item, false)),
      button('Remove', () => removeDevice(item), 'danger'))))
  const columns = node('div', '', 'controls')
  columns.append(invite, panel(waitingList, current, open))
  const heading = node('div', '', 'heading')
  const error = status()
  const refreshButton = button('Refresh', () => void run(refreshButton, error, refresh))
  heading.append(node('h1', 'Devices'), refreshButton)
  main.replaceChildren(heading, error, columns)
}

async function refresh() {
  try {
    overview = await api('/api/devices')
    if (inviteLink && !overview.invites.some(item => item.id === inviteLink.id)) inviteLink = null
    renderDevices()
  } catch (error) {
    if (error.message === 'access-denied') await load()
    else throw error
  }
}

async function load() {
  clearTimeout(poll)
  nav.hidden = true
  if (dialog.open) dialog.close()
  main.setAttribute('aria-busy', 'true')
  try {
    viewer = await api('/api/session')
    if (viewer.state === 'active') {
      clearOwnerDrafts(viewer.role === 'owner' ? viewer.id : null)
      if (location.pathname === '/join' || (devicesPage && viewer.role !== 'owner')) {
        location.replace('/')
        return
      }
      renderNav()
      if (devicesPage) {
        overview = await api('/api/devices')
        renderDevices()
      } else photos()
      return
    }
    clearOwnerDrafts()
    inviteLink = null
    if (viewer.state === 'waiting') waiting(viewer)
    else if (inviteSecret && !history.state?.attemptedInvite) joinForm()
    else if (inviteSecret && history.state?.inviteError) terminal(history.state.inviteError)
    else if (inviteSecret && viewer.state === 'signed-out') joinForm()
    else if (viewer.state === 'signed-out') signedOut()
    else terminal(viewer.state)
  } catch (error) {
    if (error.message === 'access-denied') {
      clearOwnerDrafts()
      inviteLink = null
      nav.hidden = true
    }
    showEntry('Couldn’t load Hafa TV', node('p', problem[error.message] ?? problem['try-again']),
      button('Try again', () => void load(), 'primary'))
  } finally {
    main.setAttribute('aria-busy', 'false')
  }
}

window.addEventListener('pagehide', () => {
  clearTimeout(poll)
  main.hidden = true
  nav.hidden = true
  if (dialog.open) dialog.close()
})
window.addEventListener('pageshow', event => {
  main.hidden = false
  if (event.persisted) void load()
})
void load()
