import { icon } from './parts.js'
import { photoIcon } from './photo-icons.js'

// The bar while photos are being chosen in a photoGrid. On a phone it takes the place of the tabs. It keeps the count and
// the actions in reach.
//   chosen()   the photos that are chosen
//   actions(photos)  [{ key, icon, label, disabled, danger }]
//   start(key, photos, control)
export function photoSelectBar({ node, button, grid, chosen, actions, start }) {
  let working = null
  let drawn = ''
  const cancel = button('', () => grid.stop(), 'photo-select-cancel')
  cancel.dataset.control = 'select-cancel'
  cancel.setAttribute('aria-label', 'Stop selecting')
  cancel.append(icon('close'))
  const count = node('p', '', 'photo-select-count')
  count.role = 'status'
  const all = button('Select all', () => {
    const ids = grid.pickable()
    grid.choose(ids, grid.chosen().length < ids.length)
  }, 'photo-select-all')
  all.dataset.control = 'select-all'
  const top = node('div', '', 'photo-select-top')
  top.append(cancel, count, all)
  const row = node('div', '', 'photo-select-actions')
  const bar = node('section', '', 'photo-select-bar')
  bar.setAttribute('aria-label', 'Selected photos')
  bar.append(top, row)
  bar.hidden = true

  function render() {
    bar.hidden = !grid.isChoosing()
    if (bar.hidden) return
    const photos = chosen()
    const text = working || (photos.length ? photos.length.toLocaleString('en') + ' selected' : 'Tap photos to select them')
    if (count.textContent !== text) count.textContent = text
    const listed = grid.pickable().length
    all.textContent = listed > 0 && photos.length === listed ? 'Select none' : 'Select all'
    all.disabled = working !== null || !listed
    cancel.disabled = working !== null

    const wanted = actions(photos)
    const key = JSON.stringify(wanted.map(({ key, label }) => [key, label]))
    if (drawn !== key) {
      drawn = key
      row.replaceChildren(...wanted.map(({ key, icon: name, label, danger }) => {
        const control = button('', () => {
          const now = chosen()
          if (now.length && working === null) start(key, now, control)
        }, danger ? 'danger' : '')
        control.dataset.control = 'selected:' + key
        control.append(photoIcon(name), node('span', label))
        return control
      }))
    }
    wanted.forEach(({ disabled }, index) => {
      row.children[index].disabled = working !== null || !photos.length || Boolean(disabled)
    })
  }

  return {
    bar, render, cancel,
    // While a change is on its way the bar says so, and nothing else can be tapped.
    setWorking(text) {
      working = text
      grid.hold(text !== null)
      render()
    }
  }
}
