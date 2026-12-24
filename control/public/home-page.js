import { liveCard, whatPlays } from './live.js'
import { initial, listCard, listRow, roundButton } from './parts.js'
import { accessSummary, roleName } from './people.js'
import { can } from './rights.js'

// Home: what's on the TV, the things people come for, and what waits for somebody.
export function homeScreen({ main, viewer, node, box, button, enterScreen, openModal, dismissDialog, addPhotos, away, news, visit }) {
  const heading = node('h1', 'Home')
  const waitingCount = node('span', '', 'count')
  const me = button('', event => openThisPhone(event.currentTarget), 'home-me')
  me.dataset.control = 'this-phone'
  me.append(initial(viewer.name ?? 'Me'), waitingCount)
  const header = node('div', '', 'heading')
  header.append(heading, me)

  const live = liveCard({ node, thumb: () => viewer.place === 'away' })
  const round = node('div', '', 'home-round')
  const needs = section('Needs a look')
  const screen = section('On the screen')
  let drawnNeeds = ''
  let drawnRights = ''

  function section(title) {
    const element = node('section', '', 'home-section')
    const rows = node('div', '', 'list-card')
    element.append(node('h2', title), rows)
    element.hidden = true
    return { element, rows }
  }

  function render() {
    const { list, review = 0, joining = 0 } = news()
    live.update(news())
    const toCheck = can(viewer, 'photos') ? (list?.waiting?.length ?? 0) + review : 0
    const waiting = viewer.role === 'owner' ? joining : 0

    waitingCount.hidden = !waiting
    waitingCount.textContent = waiting ? String(waiting) : ''
    me.setAttribute('aria-label', 'This phone' + (waiting ? ', ' + waiting + ' waiting to join' : ''))

    if (drawnNeeds !== toCheck + '/' + waiting) {
      drawnNeeds = toCheck + '/' + waiting
      needs.element.hidden = !toCheck && !waiting
      needs.rows.replaceChildren(...[
        toCheck && listRow({ picture: 'photos', title: toCheck === 1 ? '1 photo to check' : toCheck + ' photos to check', href: '/check' }),
        waiting && listRow({ picture: 'people', title: waiting === 1 ? 'Somebody is waiting to join' : waiting + ' people are waiting to join', href: '/devices' })
      ].filter(Boolean))
    }

    const rights = [can(viewer, 'tv-apps'), can(viewer, 'tv'), can(viewer, 'photos'), list && whatPlays(list)].join('/')
    if (drawnRights === rights) return
    drawnRights = rights
    const remote = can(viewer, 'tv-apps')
    round.replaceChildren(...[
      roundButton('plus', { text: 'Add photos', onTap: addPhotos, main: true }),
      remote && roundButton('apps', { text: 'Apps', href: '/tv' }),
      remote && roundButton('message', { text: 'Message', href: '/tv' })
    ].filter(Boolean))
    screen.rows.replaceChildren(...[
      can(viewer, 'photos') && listRow({ picture: 'album', title: 'What plays', details: list ? whatPlays(list) : '', href: '/albums' }),
      remote && listRow({ picture: 'theme', title: 'Theme and message', href: '/tv' }),
      can(viewer, 'tv') && listRow({ picture: 'clock', title: 'How long each photo stays', href: '/tv' })
    ].filter(Boolean))
    screen.element.hidden = !screen.rows.childElementCount
  }

  // Who this browser is for Hafa TV, what they may do, and the way to its other address.
  function openThisPhone(opener) {
    const title = node('h2', viewer.name ?? 'This phone')
    title.id = 'dialog-title'
    const { joining = 0 } = news()
    const people = viewer.role === 'owner' && listRow({
      picture: 'people', title: 'People and invites', value: joining ? joining + ' waiting' : '',
      onTap() {
        dismissDialog()
        visit('/devices')
      }
    })
    const cross = away.button()
    const content = box(title, node('p', roleName(viewer.role) + ' · ' + accessSummary(viewer)),
      ...[people && listCard(people), cross].filter(Boolean))
    if (viewer.role !== 'owner') content.append(node('p', 'An owner can change this under People.', 'details'))
    openModal(opener, content, { focus: () => title.focus({ preventScroll: true }) })
    title.tabIndex = -1
  }

  main.classList.add('home')
  main.replaceChildren(header, ...away.cards(), live.element, round, needs.element, screen.element)
  enterScreen(heading)
  render()

  return {
    onNews: render,
    accessChanged: render,
    returnFocus: () => me.focus({ preventScroll: true }),
    stop() {}
  }
}
