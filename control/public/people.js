import { can, earlierTv, switches, withRight } from './rights.js'

// The words for each switch, the same when inviting somebody and later.
const words = {
  photos: {
    label: 'Edit photos and albums',
    details: 'Hide, delete and approve photos, make albums and choose what plays. They see the hidden photos too.',
    does: 'edit photos and albums', short: 'edits photos'
  },
  uploads: {
    label: 'Add photos without a check',
    details: 'Photos they send go straight to Hafa TV. When this is off, somebody checks them first.',
    does: 'add photos without a check', short: 'adds photos without a check'
  },
  tv: {
    label: 'Control the TV',
    details: 'Open apps, go back to Hafa TV, pause, change the speed and put up a message.',
    does: 'control the TV', short: 'controls the TV'
  },
  games: {
    label: 'Start games',
    details: 'Start games on the TV, skip turns, remove players and end the game.',
    does: 'start games', short: 'starts games'
  }
}
const partOfTv = 'They can open apps, go back to Hafa TV and put up a message. Turn this on to add pause and speed.'

const list = (items, last = ' and ') => items.length < 2 ? items.join('') : items.slice(0, -1).join(', ') + last + items.at(-1)
const sentence = text => text[0].toUpperCase() + text.slice(1)

export const switchLabel = right => words[right].label
const nameOf = right => switchLabel(right === earlierTv ? 'tv' : right)
export const roleName = role => role === 'owner' ? 'Owner' : 'Member'

// One line about what somebody may do, for lists.
export function accessSummary({ role, rights = [] }) {
  if (role === 'owner') return 'Does everything'
  if (switches.every(right => rights.includes(right))) return 'Everything on'
  const parts = switches.filter(right => rights.includes(right)).map(right => words[right].short)
  if (rights.includes(earlierTv)) parts.push('opens apps on the TV')
  return parts.length ? sentence(parts.join(', ')) : 'Sees photos and sends them to be checked'
}

// What the person themselves reads when an owner has just changed it.
export function accessChange(before, after) {
  if (after.role === 'owner') return 'You’re an owner now. You can do everything, and invite and change people under Devices.'
  const tv = person => can(person, 'tv') ? 2 : can(person, earlierTv) ? 1 : 0
  function between(from, to) {
    const found = switches.filter(right => right !== 'tv' && can(to, right) && !can(from, right)).map(right => words[right].does)
    if (tv(to) > tv(from)) {
      found.push(...tv(from) === 1 ? ['pause the TV', 'change the speed'] : tv(to) === 1 ? ['open apps on the TV', 'put up a message'] : [words.tv.does])
    }
    return found
  }
  if (before.role === 'owner') {
    const kept = between({ role: 'member' }, after).filter(text => text !== words.uploads.does)
    return 'You’re a member now. You can ' +
      list(['see photos', can(after, 'uploads') ? 'add new ones' : 'send new ones to be checked', ...kept]) + '.'
  }
  const gained = between(before, after)
  const lost = between(after, before)
  return 'An owner changed what you can do here.' +
    (gained.length ? ' You can now ' + list(gained) + '.' : '') +
    (lost.length ? ' You can’t ' + list(lost, ' or ') + ' any more.' : '')
}

export function lastSeenText(lastSeen, now = Date.now()) {
  const minutes = Math.floor((now - lastSeen) / 60_000)
  if (minutes < 2) return 'Last seen just now' // The server notes it once a minute.
  if (minutes < 60) return 'Last seen ' + minutes + ' minutes ago'
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours === 1 ? 'Last seen an hour ago' : 'Last seen ' + hours + ' hours ago'
  return 'Last seen ' + new Date(lastSeen).toLocaleDateString([], { dateStyle: 'medium' })
}

// Owner or member, and a member's switches. `name` keeps the ids apart when two are on one page.
export function accessChooser({ node, button }, name, { onRole, onRight }) {
  const element = node('div', '', 'stack access-chooser')
  const roles = node('div', '', 'actions access-roles')
  roles.setAttribute('role', 'group')
  roles.setAttribute('aria-label', 'Owner or member')
  const roleButtons = new Map()
  for (const role of ['owner', 'member']) {
    const control = button(roleName(role), event => onRole(role, event.currentTarget))
    control.dataset.control = name + ':role:' + role
    roleButtons.set(role, control)
    roles.append(control)
  }
  const explanation = node('p', '', 'details')
  const rows = node('div', '', 'access-switches')
  const rowViews = new Map()
  for (const right of switches) {
    const control = button('', () => onRight(right, control.getAttribute('aria-checked') !== 'true'), 'access-switch')
    control.dataset.control = name + ':right:' + right
    const text = node('span', '', 'access-switch-text')
    const label = node('span', words[right].label, 'access-switch-label')
    label.id = name + '-' + right + '-label'
    const details = node('span', words[right].details, 'access-switch-details')
    details.id = name + '-' + right + '-details'
    text.append(label, details)
    const side = node('span', '', 'access-switch-side')
    const state = node('span', '', 'access-switch-state')
    state.id = name + '-' + right + '-state'
    const track = node('span', '', 'access-switch-track')
    track.setAttribute('aria-hidden', 'true')
    side.append(state, track)
    control.append(text, side)
    control.setAttribute('aria-labelledby', label.id)
    control.setAttribute('aria-describedby', state.id + ' ' + details.id)
    rowViews.set(right, { control, state, details })
    rows.append(control)
  }
  element.append(roles, explanation, rows)

  return {
    element,
    // On a small screen the message can cover the switch it's about.
    show(right) { rowViews.get(right).control.scrollIntoView({ block: 'nearest' }) },
    update({ role, rights = [], onlyOwner = false, saving = new Set() }) {
      for (const [value, control] of roleButtons) {
        control.setAttribute('aria-pressed', String(value === role))
        control.disabled = value === 'member' && onlyOwner
      }
      explanation.textContent = onlyOwner
        ? 'This is the only owner. Make somebody else an owner before changing or removing this device.'
        : role === 'owner'
          ? 'Owners can do everything, and they invite, change and remove people.'
          : 'Members can always see the photos and send new ones to be checked. Turn on what else they can do.'
      rows.hidden = role === 'owner'
      for (const [right, { control, state, details }] of rowViews) {
        const partly = right === 'tv' && rights.includes(earlierTv)
        const on = rights.includes(right)
        control.setAttribute('role', partly ? 'checkbox' : 'switch') // Only a checkbox can say it's between on and off.
        control.setAttribute('aria-checked', partly ? 'mixed' : String(on))
        control.setAttribute('aria-busy', String(saving.has(right)))
        state.textContent = saving.has(right) ? 'Saving…' : partly ? 'Partly' : on ? 'On' : 'Off'
        details.textContent = partly ? partOfTv : words[right].details
      }
    }
  }
}

// One person's own page under Devices. Each switch saves by itself as soon as it's tapped.
export function personScreen({ node, panel, button, api, notify, isViewer, onBack, onRename, onRole, onRemove, onSaved, errorText }, person) {
  const back = button('Back to Devices', onBack)
  back.dataset.control = 'person-back'
  const heading = node('h1')
  const seen = node('p', '', 'details')
  const rename = button('Rename', event => onRename(event.currentTarget, person))
  rename.dataset.control = 'rename:' + person.id
  const remove = button('Remove device', event => onRemove(event.currentTarget, person), 'danger')
  remove.dataset.control = 'remove:' + person.id
  const line = node('p', '', 'access-status')
  line.setAttribute('role', 'status')
  const undo = button('Undo', () => {
    const { right, on } = undoing
    void save(right, on)
  })
  undo.dataset.control = 'person-undo'
  undo.hidden = true
  const chooser = accessChooser({ node, button }, 'person', {
    onRole: (role, opener) => { if (role !== person.role) onRole(opener, person, role) },
    onRight: (right, on) => void save(right, on)
  })
  const saving = new Map() // What was tapped and hasn't been answered yet.
  let undoing = null
  let wasPartly = false // Until it's back the way it was, or somebody else changes it.
  const unsure = new Map() // Got no answer, so they may or may not have been saved.
  let onlyOwner = false
  let stopped = false

  const title = node('div', '', 'person-heading')
  title.append(heading, seen)
  const others = node('div', '', 'actions')
  others.append(rename, remove)
  // In view wherever the page is scrolled to, and nothing moves when it appears.
  const message = node('div', '', 'photo-message person-message')
  message.append(line, undo)
  const element = node('div', '', 'stack person')
  element.append(back, title, panel(node('h2', 'What they can do'), chooser.element), others, message)

  let clearing
  function say(text, error = false) {
    clearTimeout(clearing)
    line.textContent = text
    line.classList.toggle('inline-error', error)
    if (text.startsWith('Saved')) clearing = setTimeout(() => { if (!undoing) line.textContent = '' }, Math.max(5000, text.length * 90))
  }

  const saved = (right, on) => right === earlierTv ? 'Saved. This is how it was before.'
    : 'Saved. ' + person.name + (on ? ' can now ' : ' can’t ') + words[right].does + (on ? '.' : ' any more.')

  function render() {
    heading.textContent = person.name
    seen.textContent = lastSeenText(person.lastSeen) + (isViewer(person) ? ' · This device' : '')
    remove.hidden = onlyOwner
    undo.hidden = !undoing || saving.size > 0
    let rights = person.rights ?? []
    for (const [right, on] of saving) rights = withRight(rights, right, on)
    chooser.update({
      role: person.role, rights, onlyOwner,
      saving: new Set([...saving.keys()].map(right => right === earlierTv ? 'tv' : right))
    })
  }

  // Somebody may have left this page before the answer came. They hear it all the same.
  function tell(text, error = false) {
    say(text, error)
    if (stopped) notify(text)
  }

  function succeeded({ right, on, before }) {
    // On and off can't bring back the state in between, so this can, however often it's switched.
    const undoes = before.includes(earlierTv)
    if (right === earlierTv) wasPartly = false
    else if (right === 'tv' && (undoes || wasPartly)) {
      wasPartly = true
      undoing = { right: earlierTv, on: true }
      undo.textContent = undoes ? 'Undo' : 'Back to “Partly”'
    }
    tell(saved(right, on))
  }

  async function save(right, on) {
    if (saving.has(right) || (right === 'tv' && saving.has(earlierTv)) || (right === earlierTv && saving.has('tv'))) return
    const before = person.rights ?? []
    saving.set(right, on)
    undoing = null
    unsure.delete(right)
    say('Saving…')
    render()
    chooser.show(right === earlierTv ? 'tv' : right)
    try {
      await api('/api/devices/right', { id: person.id, right, on })
      person = { ...person, rights: withRight(person.rights, right, on) }
      succeeded({ right, on, before })
    } catch (error) {
      if (error.message === 'already-owner') tell('Somebody just made this device an owner, so it can do everything.', true)
      else if (error.status === undefined || error.status >= 500) {
        unsure.set(right, { right, on, before })
        say((error.reason ?? 'Can’t reach Hafa TV.') + ' Checking whether that was saved…', true)
        if (stopped) {
          notify((error.reason ?? 'Can’t reach Hafa TV.') + ' “' + nameOf(right) +
            '” for ' + person.name + ' may not have been saved.')
        }
      } else tell(errorText(error), true)
    } finally {
      saving.delete(right)
      render()
      if (!saving.size) onSaved()
    }
  }

  render()
  return {
    id: person.id, element, heading, back,
    // What the server says now. It waits while a tap is on its way, so a switch never jumps back and forth.
    update(next, sole) {
      onlyOwner = sole && next.role === 'owner'
      if (saving.size) return
      const before = JSON.stringify([person.role, person.rights])
      person = next
      if (unsure.size) {
        const changes = [...unsure.values()]
        const missing = changes.filter(({ right, on }) => person.role !== 'member' || person.rights.includes(right) !== on)
        unsure.clear()
        if (missing.length) {
          say(list(missing.map(({ right }) => '“' + nameOf(right) + '”')) + (missing.length > 1 ? ' weren’t' : ' wasn’t') + ' saved. Try again.', true)
        } else for (const change of changes) succeeded(change)
      } else if (JSON.stringify([person.role, person.rights]) !== before) {
        undoing = null
        wasPartly = false
        say('')
      }
      render()
    },
    stop() {
      stopped = true
      clearTimeout(clearing)
    }
  }
}
