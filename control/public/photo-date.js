import { guamDate, monthNames, takenText, takenWords } from './dates.js'
import { segments } from './parts.js'

const FIRST_YEAR = 1900
const TAKEN_FROM = {
  camera: 'From the camera.',
  saved: 'That’s when it was saved to a phone, so it’s only about right.',
  person: 'Somebody here set it.'
}
const KINDS = [{ key: 'day', label: 'Day' }, { key: 'month', label: 'Month' }, { key: 'year', label: 'Year' }, { key: 'none', label: 'No date' }]
const isDay = text => text?.length === 10 && takenWords(text) !== ''
const readable = photo => ({ ...photo, ...(!takenText(photo) && { taken: undefined, takenHow: undefined }) }) // An odd date is no date.

// The sheet that says when a photo is from, as exactly as somebody knows: a day, a month, a year, or no date. What's
// typed stays until it's saved, also when the sheet closes or the page loads again (`readDraft`, `saveDraft`).
//   open(photo, opener, { picture, save })  `save(taken, seen, close)` sends it. `seen` is the photo as the sheet shows
//                                           it. It gives back the photo as it is now when somebody else changed it.
export function photoDateSheet({ node, button, status, box, openModal, closeModal, runFrom, say, readDraft, saveDraft, draftKey }) {
  function field(label, input) {
    const element = node('label', label)
    element.append(input)
    return element
  }

  return function open(photo, opener, { picture, save }) {
    const key = draftKey + photo.id
    let seen = readable(photo) // A copy: the page's own one changes with every answer.
    const today = guamDate.format(Date.now())

    const heading = node('h2', 'When is this photo from?')
    heading.id = 'dialog-title'
    heading.tabIndex = -1
    const known = node('strong')
    const from = node('p', '', 'details')
    const words = node('div', '', 'photo-menu-info')
    words.append(known, from)
    const top = node('div', '', 'photo-menu-top')
    top.append(...(picture ? [picture] : []), words)

    const day = node('input')
    day.type = 'date'
    day.min = FIRST_YEAR + '-01-01'
    day.max = today
    const month = node('select')
    month.append(...['', ...monthNames].map((name, index) => {
      const option = node('option', name || 'Month')
      option.value = index ? String(index).padStart(2, '0') : ''
      return option
    }))
    const year = node('input')
    year.type = 'text'
    year.inputMode = 'numeric'
    year.maxLength = 4
    year.autocomplete = 'off'
    const [dayField, monthField, yearField] = [field('Day', day), field('Month', month), field('Year', year)]
    const none = node('p', 'The TV and this page won’t say when it’s from.', 'photo-date-none')
    const fields = node('div', '', 'photo-date-fields')
    fields.append(dayField, monthField, yearField, none)
    const kinds = segments('How exactly you know it', KINDS, { onPick: pick })
    const preview = node('p', '', 'details photo-date-preview')
    const error = status()

    const start = seen.taken ?? ''
    const first = {
      kind: start.length === 7 ? 'month' : start.length === 4 ? 'year' : 'day', day: start.length >= 10 ? start.slice(0, 10) : '',
      month: start.slice(5, 7), year: start.slice(0, 4)
    }
    let kind = first.kind
    // Only what the fields can hold, so a draft that isn't right doesn't stay in the way.
    function fill(values) {
      kind = KINDS.some(({ key }) => key === values.kind) ? values.kind : first.kind
      day.value = isDay(values.day) ? values.day : ''
      month.value = /^(0[1-9]|1[0-2])$/.test(values.month) ? values.month : ''
      year.value = /^\d{0,4}$/.test(values.year) ? values.year : ''
    }
    fill(first)
    try {
      const kept = JSON.parse(readDraft(key))
      if (kept) fill({ ...first, ...kept })
    } catch { /* Then it starts with what's known. */ }

    // What was given for one of them counts for the others too.
    function pick(next) {
      if (next === 'day' && (day.value.slice(0, 4) !== year.value || day.value.slice(5, 7) !== month.value)) {
        const moved = [year.value, month.value, day.value.slice(8)].join('-')
        day.value = isDay(moved) ? moved : ''
      }
      kind = next
      changed()
    }

    // { taken } when it can be saved, or { wrong, input }.
    function wanted() {
      if (kind === 'none') return { taken: null }
      if (kind === 'day' && !day.value) return { wrong: 'Choose the day.', input: day }
      if (kind === 'month' && !month.value) return { wrong: 'Choose the month.', input: month }
      const typed = year.value.trim()
      const taken = kind === 'day' ? day.value : kind === 'month' ? typed + '-' + month.value : typed
      const input = kind === 'day' ? day : year
      // A browser's own field for a day takes six digits.
      if (kind === 'day' ? !isDay(taken) : !/^\d{4}$/.test(typed)) return { wrong: 'Type the year with four digits, such as 1994.', input }
      if (Number(taken.slice(0, 4)) < FIRST_YEAR) return { wrong: 'Choose ' + FIRST_YEAR + ' or later.', input }
      if (taken > today.slice(0, taken.length)) return { wrong: 'That’s still to come. Choose an earlier date.', input }
      return { taken }
    }

    // Saving the camera's own day again would only lose its time of day. A date that's only about right becomes sure.
    const same = taken => taken === (seen.taken?.slice(0, 10) ?? null) && seen.takenHow !== 'saved'

    function render() {
      known.textContent = takenText(seen) || 'No date yet'
      from.textContent = seen.taken ? TAKEN_FROM[seen.takenHow] : ''
      kinds.update({ none: seen.taken || kind === 'none' ? 0 : null }, kind)
      dayField.hidden = kind !== 'day'
      monthField.hidden = kind !== 'month'
      yearField.hidden = !['month', 'year'].includes(kind)
      none.hidden = kind !== 'none'
      const { taken } = wanted()
      preview.hidden = false
      preview.textContent = taken && !same(taken) ? 'It will say “' + takenWords(taken) + '”.' : ''
    }
    function changed() {
      error.hidden = true
      saveDraft(key, JSON.stringify({ kind, day: day.value, month: month.value, year: year.value }))
      render()
    }
    day.addEventListener('input', () => {
      if (isDay(day.value)) [year.value, month.value] = day.value.split('-')
      changed()
    })
    for (const input of [month, year]) input.addEventListener('input', changed)

    const cancel = button('Cancel', () => {
      if (!confirm.disabled) saveDraft(key, null) // While it's being saved this only closes the sheet.
      closeModal(content)
    })
    const confirm = node('button', 'Save', 'primary')
    confirm.type = 'submit'
    confirm.dataset.singleTap = ''
    const actions = node('div', '', 'actions')
    actions.append(cancel, confirm)
    const form = node('form')
    form.noValidate = true // The browser's own words for a wrong date would be in another place and look.
    form.append(kinds.element, fields, preview, error, actions)
    function tell(text) {
      error.textContent = text
      error.hidden = false
      preview.hidden = !preview.textContent // It leaves its line to this one.
    }
    form.addEventListener('submit', event => {
      event.preventDefault()
      if (confirm.disabled) return
      const { taken, wrong, input } = wanted()
      if (wrong) {
        tell(wrong)
        return input.focus()
      }
      const done = () => {
        saveDraft(key, null)
        closeModal(content)
      }
      if (same(taken)) return done()
      const others = [day, month, year, ...kinds.element.children]
      runFrom(content, { control: confirm, busyLabel: 'Saving…', cancel, others, error }, async () => {
        const other = await save(taken, seen, done)
        if (!other) return
        seen = readable(other)
        render()
        const says = takenText(seen) ? 'It says ' + takenText(seen) + '.' : 'It has no date.'
        if (content.closest('dialog')?.open) tell('Someone else changed this photo just now. ' + says + ' Tap Save again to use yours.')
        else say('Someone else changed this photo just now, so your date wasn’t saved. ' + says) // The draft stays.
      })
    })
    const content = box(heading, top, form)
    render()
    openModal(opener, content, { needs: 'photos', focus: () => heading.focus({ preventScroll: true }) })
  }
}
