import { timeHere, timeThere } from './dates.js'
import { box, button, listRow, node, switchRow } from './parts.js'
import { qrSvg } from './qr.js'
import { can } from './rights.js'
import { createButtonGuard } from './tap-guard.js'

// An evening with family off island: what's known about it, for the line on TV, the row and the number on Play, and the
// sheet where somebody who can manage opens it, shares the link and lets people in. The frame has one.
//
// The server says who may know what. Whoever can't manage hears only { phase, msLeft }. In a house that isn't set up for
// it the phase is 'off', and then nothing of this shows anywhere.
//
// A guest's name and place are a stranger's words. They go on the page as text and never as anything else.

const FAR_NEAR_MS = 1_000 // While it's on and somebody looks at Play, TV or the sheet.
const FAR_ELSEWHERE_MS = 2_000
const FAR_FAMILY_MS = 5_000
const FAR_CLOSED_NEAR_MS = 5_000 // Somebody else may open it.
const FAR_CLOSED_MS = 30_000
const FAR_OFF_MS = 5 * 60_000
const FAR_OLD_MS = 6_000 // After so long without an answer nobody can say what's true.
const FAR_NO_LINK_MS = 10_000 // Longer than it takes to get one, so the line is gone.
const FAR_SAME_END_MS = 10_000 // An answer takes a moment, and that must not make the closing time jump.
const FAR_LINK_AGAIN_MS = 3_000
const FAR_LOOK_AGAIN_MS = 1_000 // Several things say at once that somebody is back.
const FAR_TITLE = 'Play with someone off island'

// A name inside a longer line. Its direction stays its own.
export const farName = ({ name }) => '\u2068' + (name || 'Somebody') + '\u2069'
const farNames = list => {
  const names = list.map(farName)
  return names.length < 3 ? names.join(' and ') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1)
}
const saysWhere = ({ place }) => place ? 'Says they’re in \u2068' + place + '\u2069.' : ''

// Who's at the door, for the line on TV and the row on Play. Nothing when nobody is.
export function farKnock(far) {
  const knocks = far?.knocks ?? []
  if (!knocks.length) return null
  if (knocks.length > 1) return { title: knocks.length + ' people want to play', details: 'From off island. Tap to answer.' }
  return { title: farName(knocks[0]) + ' wants to play', details: 'From off island. Tap to answer.' }
}

const farUntil = far => 'open until ' + timeHere.format(far.endsAt)

// The row on Play: { title, details, picture, opens }, or nothing. `opens`: a tap opens the sheet.
export function farRow(far, viewer) {
  if (!far || far.phase === 'off') return null
  if (!can(viewer, 'owner')) return far.phase === 'open' ? { title: 'Off island: ' + farUntil(far) } : null
  const knock = farKnock(far)
  if (knock) return { ...knock, opens: true, calls: true }
  if (far.phase === 'closed') return { title: FAR_TITLE, details: farEndedText(far) || 'Family far away plays along with a link.', opens: true }
  if (far.lost && far.phase !== 'closed') return { title: 'Off island', details: farLostText(far).replace(' It keeps trying.', ''), opens: true } // One line, so the games stay where they are.
  if (far.phase === 'opening') return { title: 'Off island: opening…', details: 'This can take half a minute.', opens: true }
  if (far.phase === 'waiting') return { title: 'Off island: not open yet', details: 'It opens when the game with family photos is over.', opens: true }
  const inside = far.guests.length ? farNames(far.guests) + (far.guests.length === 1 ? ' is in.' : ' are in.') : 'Nobody is in yet.'
  return { title: 'Off island: ' + farUntil(far), details: far.link === 'lost' ? 'Can’t reach your guests just now.' : inside, opens: true }
}

const farLostText = ({ lost }) => lost === 'checking' ? 'Checking if it’s still open…' : 'Hafa TV isn’t answering right now. It keeps trying.'

// Why the last one is over. `wasOpen`: this page saw it open, or saw that it never was. Otherwise it can't tell which.
function farEndedText({ ended, wasOpen }) {
  if (ended === 'time') return 'Closed after 3 hours. Open it again if you like.'
  if (ended === 'problem') return 'Something went wrong, so it closed. Games at home go on.'
  if (ended !== 'no-line') return ''
  return wasOpen === false ? 'It couldn’t open. Try again in a minute.'
    : wasOpen ? 'It closed by itself. Open it again if you like.' : 'It isn’t open any more. Open it again if you like.'
}

// tell(far)     something changed. `null` while nothing is known
// isNear()      somebody looks at a screen that shows it
// askOnce()     one try, for the link. Nobody has to hear that it didn't work, because the next look asks again
export function farEvening({ api, askOnce, viewer, isUp, isNear, tell, openSheet, closeSheet, setSheetBusy, dialog, notify, onAccessLost }) {
  let far = null
  let heardAt = 0 // By the clock on the wall, because the other one stands still while a phone sleeps.
  let timer = null
  let turn = 0 // An answer from before a later one, or from before a change, says nothing any more.
  let looking = false
  let lookedAt = 0
  let running = false
  let link = null // { no, url }: only here, and only while it's good.
  let linkAsked = null // { no, at, out }: the last time it was asked for. `out`: there's no answer yet.
  let wrongLink = null // Number of one that doesn't lead to the family's own messenger. The server keeps it.
  let sheet = null

  const mayManage = () => can(viewer(), 'owner')
  const mayLook = () => running && isUp() && Boolean(viewer()?.games) && can(viewer(), 'games')
  const isOpen = () => sheet !== null && dialog.open && dialog.firstChild === sheet.content

  // --- What's known ---

  function keep(next) {
    if (JSON.stringify(next) === JSON.stringify(far)) return
    far = next
    if (far?.phase !== 'open' || !far.link || link?.no !== far.linkNo) link = null
    tell(far)
    sheet?.draw()
  }

  function hear(answer) {
    heardAt = Date.now()
    const { phase, msLeft } = answer
    let endsAt = msLeft === null || msLeft === undefined ? null : Date.now() + msLeft
    if (endsAt !== null && Math.abs(endsAt - far?.endsAt) < FAR_SAME_END_MS) ({ endsAt } = far)
    // An answer with nothing but these two is one for somebody who can't manage.
    if (!answer.knocks || !mayManage()) return keep({ phase, endsAt })
    const { names, hasLink, linkNo, noLinkMs, doorIsFull, knocks, guests, ended } = answer
    const wasOpen = phase === 'open' ? true : phase !== 'closed' ? false : far?.wasOpen
    keep({
      phase, endsAt, names, linkNo, doorIsFull, knocks, guests, ended, wasOpen, lost: false,
      link: phase !== 'open' ? null : hasLink ? 'ready' : noLinkMs >= FAR_NO_LINK_MS ? 'lost' : 'coming'
    })
    void getLink()
  }

  async function look(now = false) {
    if (!mayLook() || (looking && !now)) return
    clearTimeout(timer)
    const mine = ++turn
    looking = true
    lookedAt = Date.now()
    try {
      const answer = await api('/api/games/far')
      if (mine === turn && running) hear(answer)
    } catch (error) {
      if (mine !== turn || !running) return
      if (error.message === 'access-denied') return void await onAccessLost()
      if (!far) tell(null)
      else if (isOld()) lose('silent')
    } finally {
      if (mine === turn) {
        looking = false
        plan()
      }
    }
  }

  // Whether what's known may have changed long ago.
  function isOld() {
    const gap = Date.now() - heardAt
    return navigator.onLine === false || gap < 0 || gap >= FAR_OLD_MS || (far.endsAt !== null && Date.now() >= far.endsAt)
  }

  // Nobody can say what's true now. The evening may be over and whoever knocked gone, so until there's an answer there's
  // no link, no names, no time, and nothing to press. `how`: 'checking' or 'silent'.
  function lose(how) {
    if (!far || far.phase === 'off') return
    linkAsked = null
    keep(mayManage() ? { ...far, lost: how, doorIsFull: false, knocks: [], guests: [], link: null } : null)
  }

  function pause() {
    if (!far) return FAR_CLOSED_NEAR_MS
    if (far.phase === 'off') return FAR_OFF_MS
    const near = isNear() || isOpen()
    if (far.phase === 'closed') return near ? FAR_CLOSED_NEAR_MS : FAR_CLOSED_MS
    if (!mayManage()) return FAR_FAMILY_MS
    return near && viewer().place !== 'away' ? FAR_NEAR_MS : FAR_ELSEWHERE_MS
  }

  // While nobody can see the page there's no next look. comeBack() starts them again.
  function plan() {
    clearTimeout(timer)
    if (mayLook()) timer = setTimeout(() => void look(), pause())
  }

  // --- The link ---

  // Asked for on its own, only by somebody who has the sheet open.
  async function getLink() {
    if (!isOpen() || far?.link !== 'ready' || link) return
    const no = far.linkNo
    if (linkAsked?.no === no && (linkAsked.out || performance.now() - linkAsked.at < FAR_LINK_AGAIN_MS)) return
    const mine = linkAsked = { no, at: performance.now(), out: true }
    try {
      const { link: url } = await askOnce('/api/games/far/link', {})
      if (!running || !mayManage() || far?.link !== 'ready' || far.linkNo !== no) return
      link = { no, url }
      wrongLink = null
      sheet?.draw()
    } catch (error) {
      if (!running) return
      if (error.message === 'access-denied') return void await onAccessLost()
      if (error.message === 'wrong-messenger') {
        wrongLink = no
        sheet?.draw()
      } else if (linkAsked === mine) linkAsked = null // The next look asks again.
    } finally {
      mine.out = false
    }
  }

  // --- What somebody does ---

  const sending = new Set() // Keys of buttons. What's on its way can't be tapped again.

  function whyNot(error) {
    if (error.status === undefined) return (error.reason ?? 'Can’t reach Hafa TV.') + ' This may not have gone through.'
    switch (error.message) {
      case 'full': return 'There’s no room for more guests. Take somebody out first, or wait until somebody leaves.'
      case 'no-line': return 'It couldn’t open. Try again in a minute.'
      case 'not-set-up': return 'Playing off island isn’t set up on this Hafa TV.'
      case 'not-now': return 'It isn’t open any more.'
      case 'slow-down': return 'Wait a minute and try again.'
      default: return 'The games service isn’t answering. Try again in a moment.'
    }
  }

  // Answers with whether it's done. Somebody else who was quicker is no reason for an alarm: what there is now shows.
  async function send(command, data, key) {
    if (sending.has(key)) return false
    sending.add(key)
    turn += 1
    looking = false
    sheet?.say('')
    sheet?.draw()
    let done = false
    try {
      const answer = await api('/api/games/far/' + command, data)
      done = true
      if (running && sending.size === 1) {
        turn += 1
        hear(answer)
      }
    } catch (error) {
      if (!running) return false
      if (error.message === 'access-denied') {
        await onAccessLost()
        return false
      }
      if (['unknown', 'already'].includes(error.message)) done = true
      else if (command === 'open' && error.message === 'no-line' && far?.phase === 'closed') keep({ ...far, ended: 'no-line', wasOpen: false })
      else if (isOpen()) sheet.say(whyNot(error))
      else notify(whyNot(error))
    } finally {
      sending.delete(key)
      if (running) {
        sheet?.draw()
        void look(true)
      }
    }
    return done
  }

  // --- The sheet ---

  function makeSheet() {
    const title = node('h2', FAR_TITLE)
    title.id = 'dialog-title'
    title.tabIndex = -1
    const content = box(title)
    content.classList.add('far-sheet')
    const guard = createButtonGuard({ main: content })

    // A tap counts once the button has stood still under this meaning, because knocks come and go by themselves.
    function control(text, key, onActivate, className, getMeaning = () => key) {
      const element = node('button', text, className)
      element.type = 'button'
      element.dataset.control = key
      guard.register(element, { key, getMeaning, onActivate })
      return element
    }
    const setOff = (element, off) => element.setAttribute('aria-disabled', String(off))
    const setText = (element, text) => {
      if (element.textContent !== text) element.textContent = text
    }

    const problem = node('p', '', 'inline-error')
    problem.role = 'status'
    problem.hidden = true
    // Read out when somebody knocks. The buttons themselves would be too much.
    const news = node('p', '', 'sr-only')
    news.role = 'status'

    const line = node('p', '', 'far-line')
    const full = node('p', 'The door is full. Nobody else can knock until you answer, or make a new link.', 'far-full')
    const door = node('div', '', 'far-door')
    const more = node('p', '', 'details')

    const namesSwitch = switchRow({ title: 'Show our names', details: 'Off: guests see only animals.', onSwitch() {} })
    namesSwitch.element.dataset.control = 'far-names'
    guard.register(namesSwitch.element, { key: 'far-names', onActivate() {
      if (far?.phase === 'open') void send('names', { show: !far.names }, 'far-names')
      else {
        namesChosen = !namesChosen
        guard.own(draw)
      }
    } })
    let namesChosen = false
    const namesBox = node('div', '', 'list-card')
    namesBox.append(namesSwitch.element)
    const goesOut = node('p', 'What you write and draw goes to your guests. Family photos never do.', 'details')
    const openButton = control('Open for 3 hours', 'far-open', () => {
      if (far?.phase !== 'closed') return
      void send('open', { names: namesChosen }, 'far-open')
    }, 'primary')
    const cancelButton = control('Cancel', 'far-cancel', () => void send('close', {}, 'far-cancel'))

    const shareButton = control('Share the link', 'far-share', () => void share())
    const copyButton = control('Copy the link', 'far-copy', () => void copy())
    const ways = node('div', '', 'far-ways')
    ways.append(shareButton, copyButton)
    const code = node('div', '', 'far-code')
    const codeHint = node('p', 'Or they point a camera at this.', 'details')
    const linkLabel = node('label', 'The link')
    const linkField = node('input')
    linkField.readOnly = true
    linkLabel.append(linkField)
    linkLabel.hidden = true // Only for when copying doesn't work.
    const linkBox = node('div', '', 'far-link')
    linkBox.append(ways, linkLabel, code, codeHint)
    let shownLink = ''

    const inHeading = node('h3', 'Off island and in')
    const inside = node('ul', '', 'rows far-guests')
    const insideBox = node('div', '', 'far-inside')
    insideBox.append(inHeading, inside)

    const newLinkButton = control('New link', 'far-new-link', () => ask({
      title: 'Make a new link?', label: 'New link', key: 'far-new-link', command: 'new-link', data: {},
      text: 'The old link stops working, and whoever is at the door needs the new one. Whoever is in stays in.'
    }))
    const closeButton = control('Close now', 'far-close', () => ask({
      title: 'Close it now?', label: 'Close now', key: 'far-close', command: 'close', data: {},
      text: 'Everybody off island is out at once. Games at home go on.'
    }), 'danger')
    const ending = node('div', '', 'actions far-ending')
    ending.append(newLinkButton, closeButton)

    const main = box(line, full, door, more, insideBox, linkBox, namesBox, goesOut, openButton, cancelButton, ending)

    // A question takes the place of the rest, in the same sheet.
    let asking = null
    const askText = node('p')
    const askCancel = control('Back', 'far-ask-back', () => endAsking(), '', () => 'back:' + asking?.key)
    const askConfirm = control('', 'far-ask-yes', () => void confirm(), 'danger', () => 'yes:' + asking?.key)
    const askActions = node('div', '', 'actions far-asking')
    askActions.append(askCancel, askConfirm)
    const question = box(askText, askActions)
    question.hidden = true
    content.append(problem, news, main, question)

    function ask(next) {
      if (sending.size) return
      asking = next
      say('')
      draw()
      askCancel.focus({ preventScroll: true })
      guard.resetAll()
    }

    function endAsking() {
      if (!asking || asking.sent) return
      const { key } = asking
      asking = null
      draw()
      const back = [...content.querySelectorAll('[data-control]')].find(element => element.dataset.control === key)
      ;(back && !main.hidden ? back : title).focus({ preventScroll: true })
      guard.resetAll()
    }

    async function confirm() {
      const mine = asking
      if (!mine || mine.sent) return
      mine.sent = true
      setSheetBusy(true, content)
      draw()
      await send(mine.command, mine.data, mine.key)
      setSheetBusy(false, content)
      mine.sent = false
      if (asking === mine) endAsking()
    }

    function say(text) {
      problem.textContent = text
      problem.hidden = !text
    }

    async function copy() {
      if (!link) return
      try {
        await navigator.clipboard.writeText(link.url)
        notify('Link copied.')
      } catch {
        linkLabel.hidden = false
        linkField.focus()
        linkField.select()
        notify('Select and copy the link.')
      }
    }

    async function share() {
      if (!link) return
      try {
        await navigator.share({ title: 'Come play with us', url: link.url })
      } catch (error) {
        if (error.name !== 'AbortError') notify('Sharing isn’t working here. Copy the link instead.')
      }
    }

    const people = new Map() // 'knock:g1' or 'guest:g1' -> its card or row
    function keepList(kind, list, parent, make) {
      for (const [key, item] of people) {
        if (!key.startsWith(kind) || list.some(({ id }) => kind + id === key)) continue
        for (const element of item.controls) guard.unregister(element)
        item.element.remove()
        people.delete(key)
      }
      list.forEach((somebody, index) => {
        const key = kind + somebody.id
        if (!people.has(key)) people.set(key, make(somebody))
        const { element, update } = people.get(key)
        if (parent.children[index] !== element) parent.insertBefore(element, parent.children[index] ?? null)
        update(somebody, index)
      })
    }

    const clockOf = ({ zone }) => {
      const time = zone ? timeThere(zone, Date.now()) : ''
      return time ? 'It’s ' + time + ' there.' : ''
    }

    function makeKnock({ id }) {
      const name = node('strong')
      const where = node('p', '', 'details')
      const words = node('div', '', 'far-words')
      words.append(name, where)
      const no = control('Not now', 'far-no:' + id, () => void send('remove', { id }, 'far-answer:' + id))
      const yes = control('Let in', 'far-yes:' + id, () => void send('let-in', { id }, 'far-answer:' + id))
      const buttons = node('div', '', 'far-answers')
      buttons.append(no, yes)
      const element = node('div', '', 'far-knock')
      element.append(words, buttons)
      return { element, controls: [no, yes], update(somebody, index) {
        setText(name, farName(somebody) + ' wants to play')
        setText(where, [saysWhere(somebody), clockOf(somebody)].filter(Boolean).join(' ') || 'They didn’t say where they are.')
        no.setAttribute('aria-label', 'Not now: ' + farName(somebody))
        yes.setAttribute('aria-label', 'Let in ' + farName(somebody))
        yes.classList.toggle('primary', index === 0) // One filled button, for whoever came first.
        for (const element of [no, yes]) setOff(element, sending.has('far-answer:' + id))
      } }
    }

    function makeGuest({ id }) {
      const name = node('bdi')
      const strong = node('strong')
      strong.append(name)
      const where = node('p', '', 'details')
      const words = node('div', '', 'far-words')
      words.append(strong, where)
      const out = control('Take out', 'far-out:' + id, () => {
        const somebody = far?.guests?.find(guest => guest.id === id)
        if (somebody) ask({
          id, title: 'Take out ' + farName(somebody) + '?', label: 'Take out', key: 'far-out:' + id, command: 'remove', data: { id },
          text: 'They’re out for this whole evening. The link you shared stops working, so whoever is at the door needs the new one. Everybody else who is in stays in.'
        })
      })
      const element = node('li', '', 'far-guest')
      element.append(words, out)
      return { element, controls: [out], update(somebody) {
        setText(name, somebody.name || 'Somebody')
        setText(where, !somebody.line ? 'Lost the connection. Their seat is kept for 5 minutes.'
          : somebody.playerId === null ? 'In, and waits for the next game.'
            : [somebody.place && '\u2068' + somebody.place + '\u2069', clockOf(somebody)].filter(Boolean).join(' · ') || 'Playing along.')
        out.setAttribute('aria-label', 'Take out ' + farName(somebody))
        setOff(out, sending.has('far-out:' + id))
      } }
    }

    let atTheDoor = new Set()
    function draw() {
      if (!far || far.phase === 'off' || !mayManage()) return
      const { phase, knocks, guests, lost } = far
      const isOn = phase === 'open'
      if (phase !== 'closed') namesChosen = false // The next evening starts with animals again.
      // What was asked about is gone, or nobody knows.
      if (asking && !asking.sent && (!isOn || lost || (asking.id && !guests.some(({ id }) => id === asking.id)))) {
        asking = null
        title.focus({ preventScroll: true })
      }
      const focused = content.contains(document.activeElement) ? document.activeElement : null

      main.hidden = Boolean(asking)
      question.hidden = !asking
      setText(title, asking?.title ?? FAR_TITLE)
      if (asking) {
        setText(askText, asking.text)
        setText(askConfirm, asking.sent ? 'One moment…' : asking.label)
        for (const element of [askCancel, askConfirm]) setOff(element, Boolean(asking.sent))
      }

      setText(line, lost ? farLostText(far)
        : phase === 'closed' ? farEndedText(far) || 'Family far away opens a link and plays along. You let each one in.'
          : phase === 'opening' ? 'This can take half a minute.'
            : phase === 'waiting' ? 'Opens when the game with family photos is over.'
              : 'Open until ' + timeHere.format(far.endsAt) + '.')
      line.classList.toggle('far-calm', lost !== 'silent')
      full.hidden = lost || !isOn || !far.doorIsFull
      keepList('knock:', isOn ? knocks : [], door, makeKnock)
      door.hidden = !isOn || !knocks.length
      const word = far.link === 'ready' && wrongLink === far.linkNo ? 'The link doesn’t lead to your own messenger, so it isn’t shown. The settings on the Hafa TV computer need a look.'
        : far.link === 'coming' || (far.link === 'ready' && !link) ? 'Getting the link…'
        : far.link === 'lost' ? 'Can’t reach your guests just now. It keeps trying.' : ''
      setText(more, word)
      more.hidden = !isOn || !word
      keepList('guest:', isOn ? guests : [], inside, makeGuest)
      insideBox.hidden = !isOn || !guests.length

      const url = isOn && far.link === 'ready' && link ? link.url : ''
      linkBox.hidden = !url
      if (url !== shownLink) {
        shownLink = linkField.value = url
        linkLabel.hidden = true
        code.replaceChildren()
        try { if (url) code.append(qrSvg(url, { label: 'QR code for the link' })) } catch { /* The link can still be sent. */ }
        code.hidden = codeHint.hidden = !code.childElementCount
      }
      const canShare = Boolean(navigator.share)
      shareButton.hidden = !canShare
      shareButton.classList.toggle('primary', canShare && !knocks.length)
      copyButton.classList.toggle('primary', !canShare && !knocks.length)

      const names = isOn ? far.names : namesChosen
      namesBox.hidden = goesOut.hidden = !isOn && phase !== 'closed'
      namesSwitch.update(names, sending.has('far-names'))
      setOff(namesSwitch.element, Boolean(lost))
      setText(namesSwitch.element.querySelector('.details'), names ? 'Guests see the names on your phones.' : 'Off: guests see only animals.')
      openButton.hidden = !['closed', 'opening'].includes(phase)
      const isOpening = phase === 'opening' || sending.has('far-open')
      setText(openButton, isOpening ? 'Opening…' : 'Open for 3 hours')
      setOff(openButton, isOpening || Boolean(lost))
      cancelButton.hidden = phase !== 'waiting'
      setOff(cancelButton, sending.has('far-cancel') || Boolean(lost))
      ending.hidden = !isOn
      for (const element of [newLinkButton, closeButton]) setOff(element, sending.has(element.dataset.control) || Boolean(lost))

      const newOnes = knocks.filter(({ id }) => !atTheDoor.has(id))
      atTheDoor = new Set(knocks.map(({ id }) => id))
      if (newOnes.length) setText(news, farNames(newOnes) + (newOnes.length === 1 ? ' wants to play.' : ' want to play.'))
      else if (!knocks.length) setText(news, '')

      // The button somebody was on is gone.
      if (focused && (!focused.isConnected || !isShownIn(focused))) title.focus({ preventScroll: true })
      guard.syncAll()
    }

    function isShownIn(element) {
      for (let at = element; at && at !== content; at = at.parentElement) if (at.hidden) return false
      return true
    }

    return {
      content, guard, draw, say, title,
      reset() {
        asking = null
        atTheDoor = new Set()
        namesChosen = false
        say('')
      }
    }
  }

  // From the row on Play and the line on TV.
  function open(opener) {
    if (!mayManage() || !far || far.phase === 'off') return
    sheet ??= makeSheet()
    sheet.reset()
    sheet.draw()
    openSheet(opener, sheet.content, { needs: 'owner', focus: () => sheet.title.focus({ preventScroll: true }) })
    sheet.guard.resetAll() // Nothing in it counts for a second tap on what opened it.
    void look(true)
    void getLink()
  }

  function forget() {
    turn += 1
    looking = false
    far = link = linkAsked = null
    heardAt = 0
  }

  // Nothing of it stays in the page, also not in a sheet that's shut.
  function dropSheet() {
    if (!sheet) return
    const { content, guard } = sheet
    if (isOpen()) closeSheet(content)
    guard.stop()
    content.replaceChildren()
    content.remove()
    sheet = null
  }

  return {
    open,
    start() {
      running = true
      void look(true)
    },
    // Somebody came back to the page, or to another screen.
    comeBack() {
      if (!running) return
      if (far?.phase === 'off' && Math.abs(Date.now() - heardAt) < FAR_CLOSED_MS) return plan()
      if (far && far.phase !== 'closed' && !far.lost && isOld()) lose('checking')
      // One from before a phone slept may never be answered.
      if (!looking || Math.abs(Date.now() - lookedAt) >= FAR_LOOK_AGAIN_MS) void look(true)
    },
    offline() {
      if (running) lose('silent')
    },
    // Somebody may do more or less here now. What they may not know any more goes at once.
    followAccess() {
      if (!running) return
      forget()
      if (!mayManage()) dropSheet()
      tell(null)
      void look(true)
    },
    stop() {
      running = false
      clearTimeout(timer)
      dropSheet()
      forget()
    }
  }
}
