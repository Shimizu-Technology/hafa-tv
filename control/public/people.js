import { icon, initial, listCard, listRow, segments } from './parts.js'
import { can, earlierTv, switches, withRight } from './rights.js'

// The words for each switch, the same when inviting somebody and later.
const words = {
  photos: {
    label: 'Edit photos and albums', picture: 'photos',
    details: 'Hide, delete and approve photos, make albums and choose what plays. They see the hidden photos too.',
    does: 'edit photos and albums'
  },
  uploads: {
    label: 'Add photos without a check', picture: 'plus',
    details: 'When this is off, somebody checks their photos first.',
    does: 'add photos without a check'
  },
  tv: {
    label: 'Control the TV', picture: 'remote',
    details: 'Open apps, go back to Hafa TV, pause, change the speed and put up a message.',
    does: 'control the TV', short: 'controls the TV'
  },
  games: {
    label: 'Start games', picture: 'games',
    details: 'Start games on the TV, skip turns, take players out and end the game.',
    does: 'start games', short: 'starts games'
  }
}
const partOfTv = 'Partly on: they can open apps, go back to Hafa TV and put up a message. Turn this on to add pause and speed.'

const list = (items, last = ' and ') => items.length < 2 ? items.join('') : items.slice(0, -1).join(', ') + last + items.at(-1)
const sentence = text => text[0].toUpperCase() + text.slice(1)

export const switchLabel = right => words[right].label
const nameOf = right => switchLabel(right === earlierTv ? 'tv' : right)
export const roleName = role => role === 'owner' ? 'Owner' : 'Member'

// One line about what somebody may do, for lists. Everybody may look and send photos.
export function accessSummary({ role, rights = [] }) {
  if (role === 'owner') return 'Does everything'
  const parts = [(rights.includes('uploads') ? 'adds' : 'sends') + (rights.includes('photos') ? ' and edits' : '') + ' photos',
    ...['tv', 'games'].filter(right => rights.includes(right)).map(right => words[right].short)]
  if (rights.includes(earlierTv)) parts.push('opens apps on the TV')
  return sentence(parts.join(', '))
}

// The same for the person themselves, line by line.
export function mayDo({ node }, person) {
  if (person.role === 'owner') return [node('p', 'Owner · Does everything')]
  const line = (picture, title) => listRow({ picture, title })
  const rows = [line('photos', can(person, 'uploads') ? 'See the photos and add your own' : 'See the photos and send your own'),
    can(person, 'photos') && line('album', words.photos.label),
    can(person, 'tv') ? line('remote', words.tv.label) : can(person, earlierTv) && line('remote', 'Open apps on the TV, and put up a message'),
    can(person, 'games') && line('games', words.games.label)]
  return [node('p', 'Member · Here you can:'), listCard(...rows.filter(Boolean))]
}

// What the person themselves reads when an owner has just changed it.
export function accessChange(before, after) {
  if (after.role === 'owner') return 'You’re an owner now. You can do everything, and invite and change people under People.'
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

// When an invite ends, the way people say it.
export function endsText(time, now = Date.now()) {
  const day = moment => new Date(moment).toDateString()
  const at = ' at ' + new Date(time).toLocaleTimeString([], { timeStyle: 'short' })
  if (day(time) === day(now)) return 'today' + at
  if (day(time) === day(now + 24 * 60 * 60 * 1000)) return 'tomorrow' + at
  return new Date(time).toLocaleDateString([], { dateStyle: 'medium' }) + at
}

const aboutOwners = 'Owners can do everything, and they invite, change and remove people.'

// A member's switches. `name` keeps the ids apart when two are on one page.
function accessSwitches({ node }, name, onRight) {
  const rowViews = new Map()
  for (const right of switches) {
    const row = listRow({
      picture: words[right].picture, title: words[right].label, details: words[right].details, arrow: false,
      onTap: () => { if (row.getAttribute('aria-disabled') !== 'true') onRight(right, row.getAttribute('aria-checked') !== 'true') }
    })
    row.append(node('span', '', 'switch'))
    row.dataset.control = name + ':right:' + right
    const [label, details] = row.querySelector('strong').parentElement.children
    label.id = name + '-' + right + '-label'
    details.id = name + '-' + right + '-details'
    row.setAttribute('aria-labelledby', label.id)
    row.setAttribute('aria-describedby', details.id)
    rowViews.set(right, { row, details })
  }
  return {
    element: listCard(...[...rowViews.values()].map(({ row }) => row)),
    // On a small screen the message can cover the switch it's about.
    show(right) { rowViews.get(right).row.scrollIntoView({ block: 'nearest' }) },
    // `all`: an owner's, all on and not to be changed.
    update(rights = [], { saving = new Set(), all = false } = {}) {
      for (const [right, { row, details }] of rowViews) {
        const partly = right === 'tv' && rights.includes(earlierTv)
        // "Partly on" takes more words. Without them the row stays as high, so what's below doesn't move after the tap.
        if (!partly && details.textContent === partOfTv && details.offsetHeight) details.style.minHeight = details.offsetHeight + 'px'
        row.setAttribute('role', partly ? 'checkbox' : 'switch') // Only a checkbox can say it's between on and off.
        row.setAttribute('aria-checked', partly ? 'mixed' : String(all || rights.includes(right)))
        row.setAttribute('aria-disabled', String(all))
        row.setAttribute('aria-busy', String(saving.has(right)))
        details.textContent = partly ? partOfTv : words[right].details
      }
    }
  }
}

// For an invite: owner or member, and a member's switches.
export function accessChooser({ node }, name, { onRole, onRight }) {
  const element = node('div', '', 'stack')
  const roles = segments('Member or owner', [{ key: 'member', label: 'Member' }, { key: 'owner', label: 'Owner' }], { onPick: onRole })
  const about = node('p', '', 'details access-about')
  const rows = accessSwitches({ node }, name, onRight)
  element.append(roles.element, about, rows.element)
  return {
    element,
    update({ role, rights }) {
      roles.update({}, role)
      about.textContent = role === 'owner' ? aboutOwners : 'They can always see the photos and send new ones. What else?'
      rows.update(rights, { all: role === 'owner' }) // They stay where they are, or the sheet would shrink under the finger.
    }
  }
}

// One person's own page under People. Each switch saves by itself as soon as it's tapped.
export function personScreen({ node, box, button, api, toast, isViewer, onBack, onRename, onRole, onRemove, onSaved, errorText }, person) {
  const back = button('', onBack, 'person-back')
  back.append(icon('left'), node('span', 'People'))
  back.setAttribute('aria-label', 'Back to People')
  back.dataset.control = 'person-back'
  const picture = node('span', '', 'person-picture')
  const heading = node('h1')
  const seen = node('p')
  const named = node('div', '', 'person-words')
  named.append(heading, seen)
  const title = node('div', '', 'person-heading')
  title.append(picture, named)

  const may = node('h2')
  const about = node('p')
  const rows = accessSwitches({ node }, 'person', (right, on) => void save(right, on))
  const row = (key, title, details, onTap, danger) => {
    const element = listRow({ title, details, danger, onTap: () => onTap(element) })
    element.dataset.control = key
    return element
  }
  const makeOwner = row('person:role:owner', 'Make owner', 'They can do everything, and invite and remove people.', opener => onRole(opener, person, 'owner'))
  const makeMember = row('person:role:member', 'Make member', 'You choose what they can do.', opener => onRole(opener, person, 'member'))
  const rename = row('rename:' + person.id, 'Rename', '', opener => onRename(opener, person))
  const remove = row('remove:' + person.id, 'Remove', '', opener => onRemove(opener, person), true)

  let undoing = null
  const saving = new Map() // What was tapped and hasn't been answered yet.
  let wasPartly = false // Until it's back the way it was, or somebody else changes it.
  const unsure = new Map() // Got no answer, so they may or may not have been saved.
  let onlyOwner = false
  let stopped = false

  const element = node('div', '', 'person')
  element.append(back, title, box(may, about, rows.element), listCard(rename, makeOwner, makeMember, remove))

  // The last thing said about a switch. Nothing on the page moves for it, and it's in view wherever that's scrolled to.
  let message = null
  function say(text, { tone = 'good', stays = false } = {}) {
    message?.close()
    const undo = undoing && !stopped ? { label: undoing.label, onClick: () => { if (undoing) void save(undoing.right, undoing.on) } } : undefined
    message = text ? toast({ text, tone, stays: stays || Boolean(undo), action: undo }) : null
  }

  const saved = (right, on) => right === earlierTv ? 'Saved. This is how it was before.'
    : 'Saved. ' + person.name + (on ? ' can now ' : ' can’t ') + words[right].does + (on ? '.' : ' any more.')

  function render() {
    const owner = person.role === 'owner'
    if (heading.textContent !== person.name) {
      heading.textContent = person.name
      picture.replaceChildren(initial(person.name))
    }
    seen.textContent = (owner ? 'Owner' : 'Member') + (isViewer(person) ? ' · You' : '') + ' · ' + lastSeenText(person.lastSeen)
    may.textContent = owner ? 'What owners can do' : 'What they can do'
    about.textContent = onlyOwner ? 'This is the only owner. Make somebody else an owner before changing or removing this one.'
      : owner ? aboutOwners : 'Members can always see the photos and send new ones.'
    rows.element.hidden = owner
    makeOwner.hidden = owner
    makeMember.hidden = !owner || onlyOwner
    remove.hidden = onlyOwner
    let rights = person.rights ?? []
    for (const [right, on] of saving) rights = withRight(rights, right, on)
    rows.update(rights, { saving: new Set([...saving.keys()].map(right => right === earlierTv ? 'tv' : right)) })
  }

  function succeeded({ right, on, before }) {
    // On and off can't bring back the state in between, so this can, however often it's switched.
    const undoes = before.includes(earlierTv)
    if (right === earlierTv) wasPartly = false
    else if (right === 'tv' && (undoes || wasPartly)) {
      wasPartly = true
      undoing = { right: earlierTv, on: true, label: undoes ? 'Undo' : 'Back to “Partly”' }
    }
    say(saved(right, on)) // Somebody may have left this page before the answer came. They hear it all the same.
  }

  async function save(right, on) {
    if (saving.has(right) || (right === 'tv' && saving.has(earlierTv)) || (right === earlierTv && saving.has('tv'))) return
    const before = person.rights ?? []
    saving.set(right, on)
    undoing = null
    unsure.delete(right)
    say('')
    render()
    rows.show(right === earlierTv ? 'tv' : right)
    try {
      await api('/api/devices/right', { id: person.id, right, on })
      person = { ...person, rights: withRight(person.rights, right, on) }
      succeeded({ right, on, before })
    } catch (error) {
      const reason = error.reason ?? 'Can’t reach Hafa TV.'
      if (error.message === 'already-owner') say('Somebody just made them an owner, so they can do everything.', { tone: 'bad' })
      else if (error.status !== undefined && error.status < 500) say(errorText(error), { tone: 'bad' })
      else if (stopped) say(reason + ' “' + nameOf(right) + '” for ' + person.name + ' may not have been saved.', { tone: 'bad' })
      else {
        unsure.set(right, { right, on, before })
        say(reason + ' Checking whether that was saved…', { tone: 'bad', stays: true })
      }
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
          say(list(missing.map(({ right }) => '“' + nameOf(right) + '”')) + (missing.length > 1 ? ' weren’t' : ' wasn’t') + ' saved. Try again.', { tone: 'bad' })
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
      if (undoing || unsure.size) say('') // Both are only about this page.
      undoing = null
    }
  }
}
