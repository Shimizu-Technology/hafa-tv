import { whatPlays } from './live.js'
import { icon, listCard, listRow, switchRow } from './parts.js'
import { can } from './rights.js'
import { screenSettings } from './screen-settings.js'
import { createButtonGuard } from './tap-guard.js'
import { STAY_IN_MENU, pauseSheet, pauseValue, tvForPicture, tvNow } from './tv-now.js'
import { setTextIfChanged } from './tv-shared.js'

const SETTINGS_LOOK_MS = 3_000

// Settings, behind the initial: how the photos look on the TV. For whoever can manage.
export function settingsScreen({
  main, path, viewer, node, box, button, api, awake, readDraft, saveDraft, enterScreen, openModal, closeModal,
  dialog, notify, toast, strip, untilBack, onAccessLost, news, tell
}) {
  const guard = createButtonGuard({ main, showWaits: true })
  const heading = node('h1', 'Settings')
  const back = node('a', '', 'people-back')
  back.href = '/'
  back.setAttribute('aria-label', 'Back to TV')
  back.append(icon('left'))
  const header = node('div', '', 'heading people-heading')
  header.append(back, heading)

  function settingRow(picture, title, key, open) {
    const row = listRow({ picture, title, value: '…', ...(typeof open === 'string' ? { href: open } : { onTap: () => open(row) }) })
    row.dataset.control = key
    row.classList.toggle('setting-row', true)
    const value = row.querySelector('.list-row-value')
    return { row, set: text => setTextIfChanged(value, text ?? '…') }
  }

  const tv = tvNow({
    path, node, box, api, guard, viewer, awake, openModal, closeModal, onAccessLost, onChange() {
      tell({ tv: tvForPicture(tv, viewer) })
      render()
    },
    pollMs: () => SETTINGS_LOOK_MS
  })
  const stay = pauseSheet({ node, box, guard, tv, closeModal, toast })
  const settings = screenSettings({
    viewer, node, box, button, api, guard, awake, readDraft, saveDraft, openModal, closeModal, dialog, notify, toast,
    untilBack, onAccessLost, onChange: () => render()
  })
  const plays = settingRow('album', 'What plays', 'open-plays', '/albums')
  const theme = settingRow('theme', 'Theme', 'open-theme', opener => settings.openTheme(opener))
  const speed = settingRow('clock', 'New photo every', 'open-speed', opener => settings.openSpeed(opener))
  const dates = switchRow({ picture: 'calendar', title: 'Photo dates', onSwitch: on => void (on === null ? settings.ask() : settings.setDates(on)) })
  dates.element.dataset.control = 'photo-dates'
  dates.element.dataset.singleTap = ''
  const menu = settingRow('tv', STAY_IN_MENU, 'open-pause', opener => stay.open(opener, openModal))
  const rows = listCard(plays.row, theme.row, speed.row, dates.element, menu.row)

  function render() {
    const { now } = news()
    const live = tv.live()
    plays.row.hidden = !can(viewer, 'photos')
    plays.set(now && whatPlays(now.plays))
    theme.row.hidden = !settings.has('theme')
    theme.set(settings.theme)
    speed.row.hidden = !settings.has('seconds')
    const seconds = settings.seconds ?? now?.seconds
    speed.set(seconds && seconds + ' seconds')
    dates.element.hidden = !settings.has('dates')
    dates.update(settings.dates ?? null, settings.dates === undefined ? !settings.failed : settings.datesBusy)
    menu.set(live ? pauseValue(live.pauseLeft) : tv.loaded ? '' : undefined)
    stay.render()
    strip(settings.troubleSince(now?.heard))
    guard.syncAll()
  }

  main.classList.add('settings-screen')
  main.replaceChildren(header, rows)
  enterScreen(heading)
  render()

  return {
    onNews: render,
    refresh() {
      tv.changed()
      void tv.refresh('background')
      void settings.refresh('background')
    },
    accessChanged() {
      settings.accessChanged()
      tv.changed()
    },
    onDialogChange() {
      settings.dialogChanged()
      guard.syncAll()
    },
    onShow: () => guard.ownScreen(),
    onHide: tv.onHide,
    fallbackFocus: () => heading,
    stop() {
      tv.stop()
      settings.stop()
      guard.stop()
    }
  }
}
