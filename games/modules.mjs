// Loads the games in games/modules/, each one a folder that must hold exactly what its game.json lists.
//
// - loadModules(folders?) -> { modules, rejected }
//     modules:  [{ manifest, rules, data, files: { phone, tv, stage } }]   files: Map of web path -> { type, bytes }
//                                                     `stage` is only there for a game with a painter: show.mjs
//     rejected: [{ id, code, reason }]   a bad game is left out and the others start
// - loadModule(dir, id) -> one module, or throws with the reason
// - onShelf(modules) -> only those somebody may see and choose: without the ones that say `"shelf": false`
//
// A game with "body" in its game.json is played in front of a camera and gets the shared parts of games/body/ too, and one
// with "look": "storybook" gets those of games/storybook/ on the TV.
//
// The folder belongs to root once installed and the games in it are reviewed. These checks are there to
// keep a game simple and to catch a broken one before anybody plays it, not to cage it.

import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Script } from 'node:vm'
import { PEOPLE_ROW } from './body/body.mjs'
import { DEFAULT_ART_DIR, validateSvg } from './content.mjs'
import { LIVE_FUNCTIONS, PHOTO_FUNCTIONS, RULE_FUNCTIONS, validateActions } from './module-game.mjs'
import { GROUPS, HOW_TO_MOVES, WAYS_TO_PLAY } from './shelf.mjs'

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
export const MODULES_DIR = join(MODULE_DIR, 'modules')
// Samples are for tests and for reading. The real server never looks there.
export const SAMPLES_DIR = fileURLToPath(new URL('./samples', import.meta.url))
export const RESERVED_IDS = Object.freeze(['match', 'draw', 'lobby', 'results'])
export const NEEDS = Object.freeze(['photos', 'words'])
export const MAX_HOW_TO_PICTURES = 8
export const MAX_GOAL_LETTERS = 40
export const MAX_DOING_LETTERS = 60
export const MAX_FILE_BYTES = 128 * 1024
export const MAX_MODULE_BYTES = 512 * 1024
export const MAX_SOUND_BYTES = 3 * 1024 * 1024 // Music and sounds of one game, on top of that.
export const MAX_STILL_BYTES = 150 * 1024 // A painter's picture of the title, which the TV has until the video is there.
export const MAX_PAINTER_BYTES = 2 * 1024 * 1024 // What a game's painter and everything it imports weigh. No TV loads it.

const ID_RE = /^[a-z][a-z0-9-]{1,19}$/
const KEY_RE = /^[a-z][a-z0-9-]{0,15}$/
const FILE_RE = /^(?:[a-z0-9-]+\/)?[a-z0-9-]+\.[a-z][a-z0-9]*$/
const STILL_RE = /^look\/[a-z0-9-]+\.jpg$/
const PAINTER_RE = /^look\/[a-z0-9-]+\.js$/
const SHARED_RE = /^painting\/[a-z0-9-]+\.js$/
const TEXT_RE = /^[^\p{C}<>&]+$/u
const SHARED_ART_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MANIFEST_KEYS = ['id', 'title', 'goal', 'group', 'order', 'players', 'icon', 'options', 'needs', 'kind', 'phone', 'tv', 'server']
const THUMBS = ['steer', 'slide', 'none'] // What the pad of a live game is for.
// What a game with "body" gets beside its own files: games/body/. The TV's part goes in front of the game's own, in the
// same file, so the page loads one thing as ever. In the styles `.game-body` becomes the game's own class.
const BODY_FILES = Object.freeze({
  art: readFileSync(join(MODULE_DIR, 'body', 'art.js')),
  screen: readFileSync(join(MODULE_DIR, 'body', 'screen.js')),
  phone: readFileSync(join(MODULE_DIR, 'body', 'phone.js')),
  screenStyle: readFileSync(join(MODULE_DIR, 'body', 'screen.css'), 'utf8'),
  phoneStyle: readFileSync(join(MODULE_DIR, 'body', 'phone.css'), 'utf8'),
})
const BODY_NAMES = ['body.js', 'body-art.js'] // On the phone. A game can't have files of these names.
// What a game with a "look" gets on the TV, after the body's part and in front of its own. The fonts are in http.mjs.
const LOOKS = Object.freeze({
  storybook: Object.freeze({
    scripts: [
      readFileSync(join(MODULE_DIR, 'storybook', 'paint.js')),
      readFileSync(join(MODULE_DIR, 'storybook', 'figure.js')),
      readFileSync(join(MODULE_DIR, 'storybook', 'stage.js')),
    ],
    style: readFileSync(join(MODULE_DIR, 'storybook', 'page.css')),
  }),
})
const TYPES = {
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml; charset=utf-8',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  jpg: 'image/jpeg',
}

class Refusal extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}
function must(ok, code, message) {
  if (!ok) throw new Refusal(code, message)
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = (value, letters) => typeof value === 'string' && value.trim() === value && [...value].length <= letters && TEXT_RE.test(value)
const hasKeys = (value, keys) => isObject(value) && Object.keys(value).sort().join() === [...keys].sort().join()
const ending = file => file.slice(file.lastIndexOf('.') + 1)
const isSound = file => ['mp3', 'm4a'].includes(ending(file))

// A game that isn't ready for the family yet. A server gives these to its rooms, pages and lists, and the rest to nobody.
export const onShelf = modules => modules.filter(({ manifest }) => manifest.shelf !== false)

export function validateManifest(manifest, folder) {
  const check = (ok, message) => must(ok, 'bad-manifest', message)
  const { points = true, howTo, thumb, doing, body, camera, plays, alone = false, look, stage, shelf = true, ...rest } = isObject(manifest) ? manifest : {}
  check(hasKeys(rest, MANIFEST_KEYS), `game.json must have exactly: ${MANIFEST_KEYS.join(', ')}. It may have howTo, doing, points if it has none, thumb, body, camera, plays, alone, look, stage and shelf`)
  check(typeof points === 'boolean', 'points must be true or false')
  check(typeof shelf === 'boolean', 'shelf must be true or false')
  const { id, title, goal, group, order, players, icon, options, needs, kind } = manifest
  must(!RESERVED_IDS.includes(id), 'reserved-id', `"${id}" is taken`)
  check(typeof id === 'string' && ID_RE.test(id) && id === folder, 'id must be the folder name, in small letters')
  check(isText(title, 24), 'title must be 1 to 24 letters')
  check(isText(goal, MAX_GOAL_LETTERS), `goal must be 1 to ${MAX_GOAL_LETTERS} letters`)
  check(Number.isInteger(order) && order >= 1 && order <= 999, 'order must be a whole number, 1 to 999')
  check(GROUPS.includes(group), `group must be one of ${GROUPS.join(', ')}`)
  check(hasKeys(players, ['min', 'max']) && Number.isInteger(players.min) && players.min >= 1 && players.min <= 8 && players.max === 8,
    'players must be { min: 1 to 8, max: 8 }, because every seat plays')
  check(Array.isArray(needs) && needs.every(need => NEEDS.includes(need)), `needs may only name ${NEEDS.join(', ')}`)
  check(kind === 'turns' || kind === 'live', 'kind must be turns or live')
  check(thumb === undefined || (kind === 'live' && THUMBS.includes(thumb)), `thumb is for a live game, and one of ${THUMBS.join(', ')}`)
  check(body === undefined || (kind === 'live' && typeof body?.sit === 'boolean' &&
    (hasKeys(body, ['sit']) || (hasKeys(body, ['sit', 'mirror']) && (body.mirror === 'large' || (body.mirror === 'live' && stage))))),
    'body needs a live game, a boolean sit, and may ask for a large camera picture, or for a live one if it has a stage')
  check(look === undefined || (typeof look === 'string' && Object.hasOwn(LOOKS, look) && body), `look is for a body game, and one of ${Object.keys(LOOKS).join(', ')}`)
  const { still = [], ...drawn } = isObject(stage) ? stage : {}
  check(stage === undefined || (body && hasKeys(drawn, ['painter', 'scripts']) && PAINTER_RE.test(stage.painter) && Array.isArray(stage.scripts) &&
    stage.scripts.every(file => ending(String(file)) === 'js' && file !== 'screen.js' && manifest.tv?.includes?.(file))),
  'stage is for a body game: { painter: "look/<name>.js", scripts: [ ] }, and its scripts are some of those in tv')
  check(Array.isArray(still) && still.length <= 2 && still.every(file => STILL_RE.test(file)), 'still in stage is a list of one or two "look/<name>.jpg"')
  check(Array.isArray(options) && options.length <= 3 && new Set(options.map(row => row?.key)).size === options.length,
    'options must be at most 3 different rows')
  for (const [i, all] of options.entries()) {
    const { when, reached, hidden = [], ...row } = isObject(all) ? all : {}
    const most = reached === true ? 16 : hidden.length + 4
    if (when !== undefined) {
      const [[key, value] = []] = isObject(when) && Object.keys(when).length === 1 ? Object.entries(when) : []
      check(options.slice(0, i).some(other => other.key === key && other.values.some(item => item.value === value)),
        'when must name one row above it and one of its values, such as { "play": "solo" }')
    }
    check(hasKeys(row, ['key', 'label', 'value', 'values']) && KEY_RE.test(row.key) && isText(row.label, 20) &&
      Array.isArray(row.values) && row.values.length >= 2 && row.values.length <= most &&
      row.values.every(item => hasKeys(item, ['value', 'label']) && KEY_RE.test(item.value) && isText(item.label, 20)) &&
      new Set(row.values.map(item => item.value)).size === row.values.length &&
      row.values.some(item => item.value === row.value),
    'an option needs key, label, value and 2 to 4 different values, one of them the default')
    check([undefined, true].includes(reached) && Array.isArray(hidden) && hidden.every(one => row.values.some(({ value }) => value === one) && one !== row.value),
      'reached is true for a row of levels, and hidden lists some of its values, but never the default')
  }
  // One or two people means the same in every body game, so it says so in the same words.
  const people = options.find(row => row.key === PEOPLE_ROW.key)
  check(!body || !people || JSON.stringify(people) === JSON.stringify(PEOPLE_ROW), 'the people row must be the PEOPLE_ROW of games/body/body.mjs')
  const lists = { phone: ['js', 'css', 'svg'], tv: ['js', 'css', 'svg', ...(look ? ['mp3'] : []), ...(body ? ['m4a'] : [])], server: ['json', 'mjs'] }
  for (const [name, endings] of Object.entries(lists)) {
    const files = manifest[name]
    check(Array.isArray(files) && new Set(files).size === files.length &&
      files.every(file => typeof file === 'string' && FILE_RE.test(file) && endings.includes(ending(file)) && !file.endsWith('.test.mjs')),
    `${name} may only list ${endings.join(', ')} files`)
  }
  check(typeof icon === 'string' && FILE_RE.test(icon) && ending(icon) === 'svg', 'icon must be an svg file')
  check(!body || !manifest.phone.some(file => BODY_NAMES.includes(file)), `a body game can't have a file named ${BODY_NAMES.join(' or ')}`)
  check(manifest.phone.includes('phone.js') && manifest.phone.includes('phone.css'), 'phone must list phone.js and phone.css')
  check(manifest.tv.includes('screen.js') && manifest.tv.includes('screen.css'), 'tv must list screen.js and screen.css')
  check(!manifest.server.includes('rules.mjs') && !manifest.server.includes('game.json'), 'game.json and rules.mjs are never listed')
  checkWhoPlays({ body, camera, plays, alone }, { kind, players, people }, check)
  check(doing === undefined || (isObject(doing) && Object.entries(doing).every(([step, line]) => /^[a-z][a-z-]*$/.test(step) && isText(line, MAX_DOING_LETTERS))),
    `doing must be a line of 1 to ${MAX_DOING_LETTERS} letters for each step it names`)
  if (howTo !== undefined) checkHowTo(howTo, manifest, check)
}

// What the shelf says about it: with the camera or not, how many really play, and whether it's any fun alone.
function checkWhoPlays({ body, camera, plays, alone }, { kind, players, people }, check) {
  check(camera === undefined || (camera === true && !body && kind === 'live'), 'camera is true for a live game that uses the camera without "body", which says so already')
  check(typeof alone === 'boolean' && (!alone || players.min === 1), 'alone must be true or false, and a game that needs more players is never for one')
  if (!body && !camera) return check(plays === undefined, 'plays is for a game with the camera. In any other one everybody plays')
  check(hasKeys(plays, ['most', 'how']) && WAYS_TO_PLAY.includes(plays.how) && Number.isInteger(plays.most) && plays.most >= 1 && plays.most <= players.max &&
    plays.most >= (plays.how === 'turns' ? 2 : 1), `a game with the camera needs plays: { most, how }, and how is one of ${WAYS_TO_PLAY.join(', ')}`)
  check(!people || (plays.most === 2 && plays.how === 'at-a-time'), 'a game with the people row is for 2 at a time')
}

function checkHowTo(howTo, { icon, phone, tv }, check) {
  const isShare = (value, least) => Number.isInteger(value) && value >= least && value <= 100
  check(Array.isArray(howTo) && howTo.length >= 1 && howTo.length <= MAX_HOW_TO_PICTURES,
    `howTo must be 1 to ${MAX_HOW_TO_PICTURES} pictures`)
  for (const item of howTo) {
    const { later = false, ...rest } = isObject(item) ? item : {}
    check(hasKeys(rest, ['picture', 'size', 'x', 'y', 'move']) && typeof later === 'boolean',
      'a howTo picture must have exactly: picture, size, x, y and move, and later if it starts later')
    const { picture, size, x, y, move } = item
    check(isShare(size, 5) && isShare(x, 0) && isShare(y, 0), 'size, x and y of a howTo picture are whole percents')
    check(HOW_TO_MOVES.includes(move), `move must be one of ${HOW_TO_MOVES.join(', ')}`)
    const own = picture === icon || (phone.includes(picture) && tv.includes(picture) && ending(picture) === 'svg')
    const shared = typeof picture === 'string' && SHARED_ART_RE.test(picture) && existsSync(join(DEFAULT_ART_DIR, `${picture}.svg`))
    check(own || shared, `howTo picture "${picture}" must be the icon, an svg listed in phone and tv, or a name from games/art`)
  }
}

// Every file in the folder, at most one folder deep. Never through a link.
function listFiles(dir, prefix = '') {
  return readdirSync(join(dir, prefix)).sort().flatMap(name => {
    const file = `${prefix}${name}`
    const stat = lstatSync(join(dir, file))
    must(!stat.isSymbolicLink(), 'link', `${file} is a link`)
    if (prefix === '' && name === 'look' && stat.isDirectory()) return [] // The stage's painter: too big for a TV page, and never sent to one. painterFiles() has it.
    if (stat.isDirectory()) {
      must(prefix === '', 'unlisted-file', `${file} is a folder too deep`)
      return listFiles(dir, `${file}/`)
    }
    must(stat.isFile(), 'unlisted-file', `${file} isn't a plain file`)
    if (file.endsWith('.test.mjs')) return []
    if (prefix === 'sound/' && !isSound(file)) return [] // What the sounds are made with. Nobody is sent it.
    const most = isSound(file) ? MAX_SOUND_BYTES : MAX_FILE_BYTES
    must(stat.size <= most, 'too-big', `${file} is over ${most} bytes`)
    return [{ file, size: stat.size }]
  })
}

// The painter and all it imports: what lies beside it, by its place in the game's folder, and as painting/<name>.js what all painters share.
// Its studio and tools, beside it, aren't.
function painterFiles(dir, { painter }) {
  const files = new Map()
  let size = 0
  for (const waiting = [painter]; waiting.length > 0;) {
    const file = waiting.pop()
    if (files.has(file)) continue
    const isShared = file.startsWith('painting/'), path = join(isShared ? MODULE_DIR : dir, file)
    must(existsSync(path) && lstatSync(path).isFile(), 'missing-file', `${file} is part of the painter but isn't there`)
    const bytes = readFileSync(path)
    size += bytes.length
    must(size <= MAX_PAINTER_BYTES, 'too-big', `the painter is over ${MAX_PAINTER_BYTES} bytes`)
    files.set(file, { type: TYPES.js, bytes })
    for (const [, , next] of String(bytes).matchAll(/\b(?:from|import)\s*(['"])(.+?)\1/g)) {
      const wanted = isShared ? next.replace('./', 'painting/') : next.replace('../../../painting/', 'painting/').replace('./', 'look/')
      must(SHARED_RE.test(wanted) || (!isShared && PAINTER_RE.test(wanted)), 'bad-painter', `${file} imports ${next}, and a painter only has what lies beside it and ../../../painting/`)
      waiting.push(wanted)
    }
  }
  return files
}

// The stills of its title, for the TV.
function addStills(dir, { id, stage }, tv) {
  for (const file of stage.still ?? []) {
    const path = join(dir, file)
    must(existsSync(path) && lstatSync(path).isFile(), 'missing-file', `${file} is listed but isn't there`)
    must(lstatSync(path).size <= MAX_STILL_BYTES, 'too-big', `${file} is over ${MAX_STILL_BYTES} bytes`)
    tv.set(`/games/${id}/${file}`, { type: TYPES.jpg, bytes: readFileSync(path) })
  }
}

function parseJson(bytes, file) {
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    throw new Refusal('bad-json', `${file}: ${error.message}`)
  }
}

export async function loadModule(dir, folder) {
  must(lstatSync(dir).isDirectory(), 'link', 'a game must be a real folder')
  const found = listFiles(dir)
  const names = found.map(({ file }) => file)
  must(names.includes('game.json') && names.includes('rules.mjs'), 'missing-file', 'game.json and rules.mjs are needed')
  const sizeOf = sounds => found.reduce((sum, { file, size }) => sum + (isSound(file) === sounds ? size : 0), 0)
  must(sizeOf(false) <= MAX_MODULE_BYTES, 'too-big', `over ${MAX_MODULE_BYTES} bytes in all`)
  must(sizeOf(true) <= MAX_SOUND_BYTES, 'too-big', `over ${MAX_SOUND_BYTES} bytes of sound`)
  const bytes = new Map(names.map(file => [file, readFileSync(join(dir, file))]))

  const manifest = parseJson(bytes.get('game.json'), 'game.json')
  validateManifest(manifest, folder)
  // This switch belongs to the server's picture route, outside the serialized room registry.
  if (manifest.body?.mirror) Object.defineProperty(manifest.body, 'mirror', { enumerable: false, writable: false, configurable: false })
  const listed = new Set(['game.json', 'rules.mjs', manifest.icon, ...manifest.phone, ...manifest.tv, ...manifest.server])
  for (const file of listed) must(bytes.has(file), 'missing-file', `${file} is listed but isn't there`)
  for (const file of names) must(listed.has(file), 'unlisted-file', `${file} isn't in game.json`)

  for (const file of names.filter(name => ending(name) === 'svg')) {
    const svg = validateSvg(bytes.get(file))
    must(svg.ok, 'bad-svg', `${file}: ${svg.reason}`)
  }
  for (const file of manifest.tv.filter(name => ending(name) === 'js')) {
    try { new Script(bytes.get(file).toString('utf8'), { filename: file }) } catch (error) {
      throw new Refusal('syntax-error', `${file}: ${error.message}`)
    }
  }

  let rules
  try { rules = await import(pathToFileURL(join(dir, 'rules.mjs')).href) } catch (error) {
    throw new Refusal(error instanceof SyntaxError ? 'syntax-error' : 'bad-rules', `rules.mjs: ${error.message}`)
  }
  const needed = [
    ...RULE_FUNCTIONS,
    ...(manifest.kind === 'live' ? LIVE_FUNCTIONS : []),
    ...(manifest.needs.includes('photos') ? PHOTO_FUNCTIONS : []),
  ]
  for (const name of needed) must(typeof rules[name] === 'function', 'bad-rules', `rules.mjs must export ${name}()`)
  must(manifest.kind !== 'live' || ['undefined', 'function'].includes(typeof rules.intent), 'bad-rules', 'intent must be a function')
  must(manifest.kind !== 'live' || ['undefined', 'function'].includes(typeof rules.late), 'bad-rules', 'late must be a function')
  must(manifest.kind !== 'live' || ['undefined', 'function'].includes(typeof rules.note), 'bad-rules', 'note must be a function')
  must(manifest.kind !== 'live' || (typeof rules.tell === typeof rules.told && ['undefined', 'function'].includes(typeof rules.tell)), 'bad-rules', 'tell and told must both be functions, or neither')
  must(rules.body?.sit === manifest.body?.sit, 'bad-rules', 'game.json and the bodyGame() of rules.mjs must say the same about sitting, and rules.mjs must export body')
  if (manifest.body) {
    const code = file => String(bytes.get(file)).replace(/\/\*[^]*?\*\/|(?<!:)\/\/.*/g, '') // What's in a comment sets nothing up.
    const pad = manifest.phone.some(file => ending(file) === 'js' && /\bthumb\s*:\s*\{/.test(code(file)))
    const said = Boolean(rules.body.thumb)
    must(said === pad, 'bad-rules', said ? 'rules.mjs says that a thumb can play, so phone.js must give bodyPhone() thumb: { words } too' : 'phone.js has a thumb: { } for bodyPhone(), so bodyGame() in rules.mjs must say thumb: true')
    must(said === (manifest.thumb !== 'none'), 'bad-manifest', said ? 'rules.mjs says that a thumb can play, so game.json can\'t say "thumb": "none"' : 'a game that no thumb can play must say "thumb": "none" in game.json')
  }
  try { validateActions(rules.actions) } catch (error) { throw new Refusal('bad-rules', error.message) }

  const web = files => new Map([...new Set([manifest.icon, ...files])].map(file =>
    [`/games/${manifest.id}/${file}`, { type: TYPES[ending(file)], bytes: bytes.get(file) }]))
  const files = { phone: web(manifest.phone), tv: web(manifest.tv) }
  if (manifest.stage) {
    files.stage = new Map([...manifest.stage.scripts.map(file => [file, { type: TYPES.js, bytes: bytes.get(file) }]), ...painterFiles(dir, manifest.stage)])
    addStills(dir, manifest, files.tv)
  }
  if (manifest.body) addBodyFiles(manifest, files, LOOKS[manifest.look])
  // The manifest is the single switch for both ends. Only the camera phone learns its upload format.
  const picture = manifest.body?.mirror
  if (picture) {
    const phone = rules.phone
    rules = { ...rules, phone(state, context) {
      const view = phone(state, context)
      return view?.body?.role === 'camera' ? { ...view, body: { ...view.body, picture } } : view
    } }
  }
  const data = Object.fromEntries(manifest.server.filter(file => ending(file) === 'json').map(file =>
    [file.slice(file.lastIndexOf('/') + 1, -5), parseJson(bytes.get(file), file)]))
  return { manifest, rules, data, files }
}

function addBodyFiles(manifest, { phone, tv }, look) {
  const { id } = manifest
  const inFront = (files, name, ...parts) => {
    const path = `/games/${id}/${name}`
    const file = files.get(path)
    const between = Buffer.from(ending(name) === 'js' ? '\n;\n' : '\n') // Nothing here ends its lines with a semicolon.
    files.set(path, { ...file, bytes: Buffer.concat([...parts, file.bytes].flatMap(part => [Buffer.from(part), between])) })
  }
  const styled = css => css.replaceAll('.game-body', `.game-${id}`)
  // The TV asks for one screen script. A body game can list its dependencies before that entry.
  const dependencies = manifest.tv.slice(0, manifest.tv.indexOf('screen.js'))
    .filter(name => ending(name) === 'js')
    .map(name => tv.get(`/games/${id}/${name}`).bytes)
  inFront(tv, 'screen.js', BODY_FILES.art, BODY_FILES.screen, ...(look ? look.scripts : []), ...dependencies)
  inFront(tv, 'screen.css', styled(BODY_FILES.screenStyle), ...(look ? [look.style] : []))
  inFront(phone, 'phone.css', styled(BODY_FILES.phoneStyle))
  phone.set(`/games/${id}/body.js`, { type: TYPES.js, bytes: BODY_FILES.phone })
  phone.set(`/games/${id}/body-art.js`, { type: TYPES.js, bytes: BODY_FILES.art })
}

export async function loadModules(folders = [MODULES_DIR]) {
  const modules = []
  const rejected = []
  for (const folder of folders) {
    let entries = []
    try {
      entries = readdirSync(folder, { withFileTypes: true })
    } catch (error) {
      rejected.push({ id: 'every-game', code: 'no-folder', reason: `the games folder can't be read (${error.code})` })
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.isFile()) continue // README.md
      const id = ID_RE.test(entry.name) ? entry.name : 'unnamed'
      try {
        must(!modules.some(({ manifest }) => manifest.id === entry.name), 'duplicate-id', `"${id}" is already loaded`)
        modules.push(await loadModule(join(folder, entry.name), entry.name))
      } catch (error) {
        rejected.push({ id, code: error instanceof Refusal ? error.code : 'unreadable', reason: error.message })
      }
    }
  }
  return { modules, rejected }
}
