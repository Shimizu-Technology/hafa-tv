import { fullDateHere, timeHere } from './dates.js'
import { icon, initial, listCard, listRow, segments } from './parts.js'
import { can, earlierTv, familyRights, familyTv, tvParts, withRight } from './rights.js'

// The words for each switch, the same when inviting somebody and later, in the order they're shown.
const words = {
  [familyTv]: {
    label: 'Use the TV', picture: 'tv',
    details: 'Volume, apps, a message, back to the photos, one photo now, and TV off.',
    does: 'use the TV', short: 'uses the TV'
  },
  games: {
    label: 'Start games', picture: 'games',
    details: 'Start games on the TV, skip turns, take players out and end the game. Everybody can join one.',
    does: 'start games', short: 'starts games'
  },
  uploads: {
    label: 'Add photos without a check', picture: 'plus',
    details: 'When this is off, somebody checks their photos first.',
    does: 'add photos without a check'
  },
  photos: {
    label: 'Edit photos and albums', picture: 'photos',
    details: 'Hide, delete and approve photos, make albums and choose what plays. They see the hidden photos too.',
    does: 'edit photos and albums'
  },
  tv: {
    label: 'Change how the TV looks', picture: 'theme',
    details: 'Theme, speed, photo dates, and how long the TV may stay in its own menu.',
    does: 'change how the TV looks', short: 'changes how it looks'
  }
}
const shownRights = Object.keys(words)
const partOfTv = 'Partly on: they can open apps, go back to the photos and put up a message. Turn this on for the rest.'

const list = (items, last = ' and ') => items.length < 2 ? items.join('') : items.slice(0, -1).join(', ') + last + items.at(-1)
const sentence = text => text[0].toUpperCase() + text.slice(1)

export const switchLabel = right => words[right === earlierTv ? familyTv : right].label
export const roleName = role => role === 'owner' ? 'Can manage' : 'Family'
const isPartly = rights => rights.includes(earlierTv)
const hasRight = (rights, right) => right === familyTv ? rights.includes(familyTv) || rights.includes('tv') : rights.includes(right)
const missesUsual = ({ role, rights = [] }) => role === 'member' ? familyRights.filter(right => !hasRight(rights, right)) : []
export const isUsual = ({ rights = [] }) => !isPartly(rights) && shownRights.every(right => hasRight(rights, right) === familyRights.includes(right))

// What a switch asks the server for. How the TV looks is the whole of the TV's right, so without that the rest stays.
const askFor = (right, on) => right === 'tv' && !on ? { right: familyTv, on: true } : { right, on }

// One line about what somebody may do, for lists. Everybody may look and send photos.
export function accessSummary({ role, rights = [] }) {
  if (role === 'owner') return 'Does everything'
  const parts = [(rights.includes('uploads') ? 'adds' : 'sends') + (rights.includes('photos') ? ' and edits' : '') + ' photos',
    ...[familyTv, 'tv', 'games'].filter(right => hasRight(rights, right)).map(right => words[right].short)]
  if (isPartly(rights)) parts.push('opens apps on the TV')
  return sentence(list(parts))
}

// The same for the person themselves, line by line.
export function mayDo({ node }, person) {
  if (person.role === 'owner') return [node('p', 'Can manage · Does everything')]
  const line = (picture, title) => listRow({ picture, title })
  const rows = [line('photos', can(person, 'uploads') ? 'See the photos and add your own' : 'See the photos and send your own'),
    can(person, 'photos') && line('album', words.photos.label),
    can(person, familyTv) ? line('tv', words[familyTv].label) : can(person, earlierTv) && line('tv', 'Open apps on the TV, and put up a message'),
    can(person, 'tv') && line('theme', words.tv.label),
    can(person, 'games') && line('games', words.games.label)]
  return [node('p', 'Family · Here you can:'), listCard(...rows.filter(Boolean))]
}

// What the person themselves reads when somebody has just changed it.
export function accessChange(before, after) {
  if (after.role === 'owner') return 'You can manage now: everything here, with people, invites and settings behind your initial.'
  function between(from, to) {
    const found = ['photos', 'uploads', 'games', 'tv'].filter(right => can(to, right) && !can(from, right)).map(right => words[right].does)
    if (can(to, familyTv) && !can(from, familyTv)) found.push(...can(from, earlierTv) ? ['change the volume', 'turn the TV on and off'] : [words[familyTv].does])
    else if (can(to, earlierTv) && !can(from, earlierTv)) found.push('open apps on the TV', 'put up a message')
    return found
  }
  if (before.role === 'owner') {
    const kept = between({ role: 'member' }, after).filter(text => text !== words.uploads.does)
    return 'You’re Family now. You can ' +
      list(['see photos', can(after, 'uploads') ? 'add new ones' : 'send new ones to be checked', ...kept]) + '.'
  }
  const gained = between(before, after)
  const lost = between(after, before)
  return 'Somebody changed what you can do here.' +
    (gained.length ? ' You can now ' + list(gained) + '.' : '') +
    (lost.length ? ' You can’t ' + list(lost, ' or ') + ' any more.' : '')
}

export function lastSeenText(lastSeen, now = Date.now()) {
  const minutes = Math.floor((now - lastSeen) / 60_000)
  if (minutes < 2) return 'Last seen just now' // The server notes it once a minute.
  if (minutes < 60) return 'Last seen ' + minutes + ' minutes ago'
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours === 1 ? 'Last seen an hour ago' : 'Last seen ' + hours + ' hours ago'
  return 'Last seen ' + fullDateHere.format(lastSeen)
}

// When an invite ends, the way people say it.
export function endsText(time, now = Date.now()) {
  const day = moment => new Date(moment).toDateString()
  const at = ' at ' + timeHere.format(time)
  if (day(time) === day(now)) return 'today' + at
  if (day(time) === day(now + 24 * 60 * 60 * 1000)) return 'tomorrow' + at
  return fullDateHere.format(time) + at
}

const aboutManaging = 'They can do everything: settings, checking and deleting photos, and inviting and removing people.'
export const aboutFamily = 'They see the photos and send new ones, which somebody checks first. They use the TV, and start games.'

// What's different for one person, folded up. `name` keeps the ids apart when two are on one page.
// onRight(right, on) gets what to ask the server for.
function specialRights({ node }, name, onRight) {
  const opener = listRow({ title: 'Special rights', value: 'None', onTap: () => fold(rows.hidden) })
  opener.dataset.control = name + ':special'
  const value = opener.querySelector('.list-row-value')
  const rows = node('div', '', 'special-rights')
  function fold(open) {
    rows.hidden = !open
    opener.setAttribute('aria-expanded', String(open))
  }
  const rowViews = new Map()
  for (const right of shownRights) {
    const row = listRow({
      picture: words[right].picture, title: words[right].label, details: words[right].details, arrow: false,
      onTap() {
        const ask = askFor(right, row.getAttribute('aria-checked') !== 'true')
        onRight(ask.right, ask.on, right)
      }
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
  rows.append(listCard(...[...rowViews.values()].map(({ row }) => row)))
  const element = node('div', '', 'special')
  element.append(listCard(opener), rows)
  fold(false)
  return {
    element,
    // On a small screen the message can cover the switch it's about.
    show(right) { rowViews.get(right).row.scrollIntoView({ block: 'nearest' }) },
    update(rights = [], { saving = new Set() } = {}) {
      const text = isUsual({ rights }) ? 'None' : 'Changed'
      if (value.textContent !== text) value.textContent = text
      for (const [right, { row, details }] of rowViews) {
        const partly = right === familyTv && isPartly(rights)
        // "Partly on" takes more words. Without them the row stays as high, so what's below doesn't move after the tap.
        if (!partly && details.textContent === partOfTv && details.offsetHeight) details.style.minHeight = details.offsetHeight + 'px'
        row.setAttribute('role', partly ? 'checkbox' : 'switch') // Only a checkbox can say it's between on and off.
        row.setAttribute('aria-checked', partly ? 'mixed' : String(hasRight(rights, right)))
        row.setAttribute('aria-busy', String(saving.has(right)))
        details.textContent = partly ? partOfTv : words[right].details
      }
    }
  }
}

// For an invite: Family or Can manage, and what's different for this one.
export function accessChooser({ node }, name, { onRole, onRight }) {
  const element = node('div', '', 'stack')
  const roles = segments('Family or Can manage', [{ key: 'member', label: roleName('member') }, { key: 'owner', label: roleName('owner') }], { onPick: onRole })
  const about = node('p', '', 'details access-about')
  const special = specialRights({ node }, name, onRight)
  element.append(roles.element, about, special.element)
  return {
    element,
    update(access) {
      const manages = access.role === 'owner'
      roles.update({}, access.role)
      about.textContent = manages ? aboutManaging : isUsual(access) ? aboutFamily : accessSummary(access) + '.'
      special.element.classList.toggle('special-away', manages) // Its room stays, or the sheet would shrink under the finger.
      special.update(access.rights)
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

  const about = node('p')
  const rows = specialRights({ node }, 'person', (right, on, shown) => void save(right, on, shown))
  const giveUsual = button('Give the usual Family rights', () => void giveAll(), 'primary')
  giveUsual.dataset.control = 'person:usual'
  const usualLine = node('p')
  const usual = node('div', '', 'panel person-usual')
  usual.append(usualLine, giveUsual)
  const row = (key, title, details, onTap, danger) => {
    const element = listRow({ title, details, danger, onTap: () => onTap(element) })
    element.dataset.control = key
    return element
  }
  const makeOwner = row('person:role:owner', 'Let them manage', 'They can do everything, and invite and remove people.', opener => onRole(opener, person, 'owner'))
  const makeMember = row('person:role:member', 'Make Family', 'They use the TV, send photos and play.', opener => onRole(opener, person, 'member'))
  const rename = row('rename:' + person.id, 'Rename', '', opener => onRename(opener, person))
  const remove = row('remove:' + person.id, 'Remove', '', opener => onRemove(opener, person), true)

  let undoing = null
  const saving = new Map() // What was tapped and hasn't been answered yet.
  let giving = false
  let earlier = null // The TV's right as it was, until it's back or somebody else changes it.
  const unsure = new Map() // Got no answer, so they may or may not have been saved.
  let onlyOwner = false
  let stopped = false

  const element = node('div', '', 'person')
  element.append(back, title, box(about, usual), listCard(rename, makeOwner, makeMember, remove), rows.element)

  // The last thing said about a switch. Nothing on the page moves for it, and it's in view wherever that's scrolled to.
  let message = null
  function say(text, { tone = 'good', stays = false } = {}) {
    message?.close()
    const undo = undoing && !stopped ? { label: undoing.label, onClick: () => { if (undoing) void save(undoing.right, undoing.on, undoing.shown, true) } } : undefined
    message = text ? toast({ text, tone, stays: stays || Boolean(undo), action: undo }) : null
  }

  const saved = (shown, on, isUndo) => isUndo ? 'Saved. This is how it was before.'
    : 'Saved. ' + person.name + (on ? ' can now ' : ' can’t ') + words[shown].does + (on ? '.' : ' any more.')

  function render() {
    const owner = person.role === 'owner'
    if (heading.textContent !== person.name) {
      heading.textContent = person.name
      picture.replaceChildren(initial(person.name))
    }
    seen.textContent = roleName(person.role) + (isViewer(person) ? ' · You' : '') + ' · ' + lastSeenText(person.lastSeen)
    about.textContent = onlyOwner ? 'Nobody else can manage. Let somebody else manage before changing or removing this one.'
      : owner ? aboutManaging : isUsual(person) ? aboutFamily : accessSummary(person) + '.'
    const misses = missesUsual(person)
    usual.hidden = !misses.length
    usualLine.textContent = 'They can’t ' + list(misses.flatMap(right => right === familyTv && isPartly(person.rights) ? ['change the volume', 'turn the TV off'] : [words[right].does]), ' or ') + ' yet.'
    giveUsual.disabled = giving
    rows.element.hidden = owner
    makeOwner.hidden = owner
    makeMember.hidden = !owner || onlyOwner
    remove.hidden = onlyOwner
    let rights = person.rights ?? []
    for (const [right, { on }] of saving) rights = withRight(rights, right, on)
    rows.update(rights, { saving: new Set([...saving.values()].map(({ shown }) => shown)) })
  }

  const tvPart = rights => rights.find(right => tvParts.includes(right)) ?? null
  function succeeded({ right, on, shown, before, isUndo }) {
    // On and off can't bring back every state of the TV's right, so this can, however often it's switched.
    if (isUndo) earlier = null
    else if (tvParts.includes(right)) {
      const had = tvPart(before)
      if (had && had !== familyTv && !(had === 'tv' && right === familyTv && on)) earlier ??= had
      if (earlier && tvPart(person.rights) !== earlier) undoing = { right: earlier, on: true, shown: familyTv, label: earlier === tvPart(before) ? 'Undo' : 'As it was before' }
    }
    say(saved(shown, shown === 'tv' ? right === 'tv' : on, isUndo)) // Somebody may have left this page before the answer came. They hear it all the same.
  }

  async function giveAll() {
    giving = true
    render()
    try {
      for (const right of missesUsual(person)) {
        await api('/api/devices/right', { id: person.id, right, on: true })
        person = { ...person, rights: withRight(person.rights, right, true) }
      }
      undoing = null
      say('Saved. ' + person.name + ' has the usual Family rights now.')
    } catch (error) {
      say(error.status === undefined ? (error.reason ?? 'Can’t reach Hafa TV.') + ' Look here again before you try once more.' : errorText(error), { tone: 'bad' })
    } finally {
      giving = false
      if (!stopped && document.activeElement === document.body) heading.focus({ preventScroll: true })
      render()
      onSaved()
    }
  }

  async function save(right, on, shown, isUndo = false) {
    if (saving.has(right) || (tvParts.includes(right) && [...saving.keys()].some(other => tvParts.includes(other)))) return
    const before = person.rights ?? []
    saving.set(right, { on, shown })
    undoing = null
    unsure.delete(right)
    say('')
    render()
    rows.show(shown)
    try {
      await api('/api/devices/right', { id: person.id, right, on })
      person = { ...person, rights: withRight(person.rights, right, on) }
      succeeded({ right, on, shown, before, isUndo })
    } catch (error) {
      const reason = error.reason ?? 'Can’t reach Hafa TV.'
      if (error.message === 'already-owner') say('They can manage now, so they can do everything.', { tone: 'bad' })
      else if (error.status !== undefined && error.status < 500) say(errorText(error), { tone: 'bad' })
      else if (stopped) say(reason + ' “' + switchLabel(shown) + '” for ' + person.name + ' may not have been saved.', { tone: 'bad' })
      else {
        unsure.set(right, { right, on, shown, before, isUndo })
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
      if (saving.size || giving) return
      const before = JSON.stringify([person.role, person.rights])
      person = next
      if (unsure.size) {
        const changes = [...unsure.values()]
        const missing = changes.filter(({ right, on }) => person.role !== 'member' || person.rights.includes(right) !== on)
        unsure.clear()
        if (missing.length) {
          say(list(missing.map(({ shown }) => '“' + switchLabel(shown) + '”')) + (missing.length > 1 ? ' weren’t' : ' wasn’t') + ' saved. Try again.', { tone: 'bad' })
        } else for (const change of changes) succeeded(change)
      } else if (JSON.stringify([person.role, person.rights]) !== before) {
        undoing = null
        earlier = null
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
