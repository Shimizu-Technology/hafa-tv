// The chosen game and the last options of every game: { chosen, options: { match: { pack, length, time }, … } }.
//
// Every game has option rows, { key, label, value, values: [{ value, label }] }, where the row's own
// `value` is the default. The room, the TV's signals and the control socket all work from those rows,
// so none of them knows a game's settings by name.

import { againOf, byPlace } from './shelf.mjs'

const PACK_LABEL_LETTERS = 24

// Kids' packs first, so the default needs no reading.
export function packRow(packs, label) {
  const values = [...packs.values()]
    .sort((a, b) => (b.kind === 'kids') - (a.kind === 'kids'))
    .map(pack => ({ value: pack.id, label: [...pack.title].slice(0, PACK_LABEL_LETTERS).join('') }))
  return { key: 'pack', label, value: values[0]?.value, values }
}

export const timeRow = Object.freeze({
  key: 'time',
  label: 'Time',
  value: 'normal',
  values: [{ value: 'normal', label: 'Normal' }, { value: 'relaxed', label: 'More time' }],
})

// Until somebody chooses, a house with a camera has the first game on the shelf chosen, so the TV's remote begins at the
// top. That one uses the camera, so a house without one has a game that needs none. Whoever has played already begins at
// the last game: on another evening that's OK, and OK again on Start.
export function defaultSettings(games, { hasCamera = false, played = null } = {}) {
  const last = againOf(played, games).find(id => hasCamera || !games.get(id).inFront)
  return {
    chosen: last ?? (hasCamera ? [...games.values()].sort(byPlace)[0].id : games.keys().next().value),
    options: Object.fromEntries([...games.values()].map(game =>
      [game.id, Object.fromEntries(game.options.map(row => [row.key, row.value]))])),
  }
}

// { game } chooses a game. { game, key, value } changes one of that game's options, chosen or not.
// Anything the game list doesn't know gives null.
export function changeSettings(games, settings, { game: id, key, value }) {
  const game = games.get(id)
  if (!game) return null
  if (key === undefined) return { ...settings, chosen: id }
  const row = game.options.find(other => other.key === key)
  if (!row?.values.some(item => item.value === value)) return null
  return { ...settings, options: { ...settings.options, [id]: { ...settings.options[id], [key]: value } } }
}

// The defaults with these changes, or an error naming what the game list doesn't know.
export function readSettings(games, { chosen, options = {} } = {}) {
  let settings = defaultSettings(games)
  const changes = [
    ...(chosen === undefined ? [] : [{ game: chosen }]),
    ...Object.entries(options).flatMap(([game, values]) =>
      Object.entries(values).map(([key, value]) => ({ game, key, value }))),
  ]
  for (const change of changes) {
    settings = changeSettings(games, settings, change)
    if (!settings) throw new Error(`Invalid settings: ${JSON.stringify(change)}`)
  }
  return settings
}

const levelIn = value => Number(/^level-(\d+)$/.exec(value)?.[1] ?? 0)

// A row can depend on another one of its game: `when: { play: 'solo' }`. Without that it's always there.
const isWanted = (row, chosen) => Object.entries(row.when ?? {}).every(([key, value]) => chosen[key] === value)

// The chosen game's rows as a page shows them. A row with only one choice isn't a choice, and one that does nothing
// with what's chosen in another row isn't there. Its value stays for when it's back. In a row with `reached` only the
// levels up to there are shown, and with `hidden` some values are for tests and demos alone.
export function shownOptions(games, settings, reached = 1) {
  const chosen = settings.options[settings.chosen]
  return games.get(settings.chosen).options
    .map(({ hidden = [], reached: hasLevels = false, ...row }) => ({ ...row, values: row.values.filter(({ value }) =>
      !hidden.includes(value) && !(hasLevels && (levelIn(value) > reached || reached === 1))) }))
    .filter(row => row.values.length > 1 && isWanted(row, chosen))
    .map(({ when, ...row }) => ({ ...row, value: chosen[row.key] }))
}

// A level that somebody chose is where this one game begins, and the next one goes on as ever. It also goes when nobody who's
// in is that far, `reached`: somebody else plays now, or at another pace.
export function afterStart(games, settings, id, reached = 0) {
  const rows = games.get(id).options.filter(row => row.reached && levelIn(settings.options[id][row.key]) > reached)
  return rows.length === 0 ? settings : { ...settings, options: { ...settings.options, [id]: { ...settings.options[id], ...Object.fromEntries(rows.map(row => [row.key, row.value])) } } }
}
