import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { PEOPLE_ROW } from './body/body.mjs'
import { MAX_FILE_BYTES, MAX_PAINTER_BYTES, MAX_STILL_BYTES, MAX_SOUND_BYTES, loadModules } from './modules.mjs'

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><circle cx="128" cy="128" r="90" fill="#FFD13B"/></svg>'
const RULES = `const state = {}
export const actions = {}
export const start = () => ({ state }), advance = start, act = start, seat = start, skip = start
export const deadline = () => null, finished = () => null
export const tv = () => ({}), phone = () => ({})
`
const game = (id, changes = {}) => ({
  id,
  title: 'Try',
  goal: 'Try it!',
  group: 'everyone',
  order: 50,
  players: { min: 1, max: 8 },
  icon: 'icon.svg',
  options: [{ key: 'length', label: 'Length', value: 'short', values: [{ value: 'short', label: 'Short' }, { value: 'long', label: 'Long' }] }],
  needs: [],
  kind: 'turns',
  phone: ['phone.js', 'phone.css'],
  tv: ['screen.js', 'screen.css'],
  server: ['data/words.json'],
  ...changes,
})
const filesOf = (id, changes) => ({
  'game.json': JSON.stringify(game(id, changes)),
  'rules.mjs': RULES,
  'phone.js': 'export default {}\n',
  'screen.js': 'HafaGames.add("x", {})\n',
  'phone.css': '',
  'screen.css': '',
  'icon.svg': SVG,
  'data/words.json': '["reef"]',
})

function folder(t, games) {
  const root = mkdtempSync(join(tmpdir(), 'hafa-modules-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [id, files] of Object.entries(games)) {
    mkdirSync(join(root, id, 'data'), { recursive: true })
    for (const [file, text] of Object.entries(files)) if (text !== null) { mkdirSync(dirname(join(root, id, file)), { recursive: true }); writeFileSync(join(root, id, file), text) }
  }
  return root
}

test('a game is loaded with its rules, its data and only its own files to serve', async t => {
  const root = folder(t, { reef: { ...filesOf('reef'), 'rules.test.mjs': 'not even code (' } })
  writeFileSync(join(root, 'README.md'), 'hello')
  const { modules: [reef], rejected } = await loadModules([root])
  assert.deepEqual(rejected, [])
  assert.deepEqual(reef.data, { words: ['reef'] })
  assert.equal(typeof reef.rules.start, 'function')
  assert.deepEqual([...reef.files.phone.keys()], ['/games/reef/icon.svg', '/games/reef/phone.js', '/games/reef/phone.css'])
  assert.deepEqual([...reef.files.tv.keys()], ['/games/reef/icon.svg', '/games/reef/screen.js', '/games/reef/screen.css'])
  assert.equal(reef.files.tv.get('/games/reef/screen.js').type, 'text/javascript; charset=utf-8')
})

test("the folder look is the stage's own: it is left alone, however big, and no page gets it", async t => {
  const root = folder(t, { reef: filesOf('reef'), other: filesOf('other') })
  for (const at of [['reef', 'look', 'deep'], ['other', 'data', 'look']]) mkdirSync(join(root, ...at), { recursive: true })
  writeFileSync(join(root, 'reef', 'look', 'painter.js'), 'x'.repeat(MAX_FILE_BYTES + 1))
  const { modules: [reef, more], rejected } = await loadModules([root])
  assert.equal(more, undefined)
  assert.deepEqual(rejected.map(({ id, code }) => [id, code]), [['other', 'unlisted-file']]) // Only right under the game.
  assert.ok(![...reef.files.tv.keys(), ...reef.files.phone.keys()].some(name => name.includes('look')))
})

test('a game may say that it has no points', async t => {
  const { modules: [reef], rejected } = await loadModules([folder(t, { reef: filesOf('reef', { points: false }) })])
  assert.deepEqual([rejected, reef.manifest.points], [[], false])
})

test('a bad game is left out with its reason, and the others start', async t => {
  const options = (...values) => [{ key: 'k', label: 'K', value: 'a', values: values.map(value => ({ value, label: value })) }]
  const bad = {
    'unlisted': [{ 'extra.js': '' }, {}, 'unlisted-file'],
    'unlisted-data': [{ 'data/more.json': '[]' }, {}, 'unlisted-file'],
    'missing': [{ 'data/words.json': null }, {}, 'missing-file'],
    'no-rules': [{ 'rules.mjs': null }, {}, 'missing-file'],
    'big': [{ 'phone.js': 'x'.repeat(MAX_FILE_BYTES + 1) }, {}, 'too-big'],
    'bad-svg': [{ 'icon.svg': SVG.replace('<circle', '<script/><circle') }, {}, 'bad-svg'],
    'bad-json': [{ 'data/words.json': '{' }, {}, 'bad-json'],
    'bad-rules': [{ 'rules.mjs': 'export const start = (' }, {}, 'syntax-error'],
    'bad-screen': [{ 'screen.js': 'var = 1' }, {}, 'syntax-error'],
    'half-rules': [{ 'rules.mjs': 'export const actions = {}' }, {}, 'bad-rules'],
    'half-live': [{}, { kind: 'live' }, 'bad-rules'],
    'bad-intent': [{ 'rules.mjs': `${RULES}${['world', 'step', 'frame', 'scene', 'over'].map(name => `export const ${name} = () => null\n`).join('')}export const intent = 1` }, { kind: 'live' }, 'bad-rules'],
    'half-told': [{ 'rules.mjs': `${RULES}${['world', 'step', 'frame', 'scene', 'over', 'tell'].map(name => `export const ${name} = () => null\n`).join('')}` }, { kind: 'live' }, 'bad-rules'],
    'half-photos': [{ 'rules.mjs': `${RULES}export const checkPhotos = () => ({ ok: true })\nexport const photosNeeded = () => null` }, { needs: ['photos'] }, 'bad-rules'],
    'bad-actions': [{ 'rules.mjs': RULES.replace('actions = {}', 'actions = { go: { from: "everyone", fields: {} } }') }, {}, 'bad-rules'],
    'other-name': [{}, { id: 'reef' }, 'bad-manifest'],
    'match': [{}, {}, 'reserved-id'],
    'Shout': [{}, {}, 'bad-manifest'],
    'extra-key': [{}, { sound: true }, 'bad-manifest'],
    'some-points': [{}, { points: 'none' }, 'bad-manifest'],
    'nine': [{}, { players: { min: 1, max: 9 } }, 'bad-manifest'],
    'html-title': [{}, { title: '<b>Try</b>' }, 'bad-manifest'],
    'five-values': [{}, { options: options('a', 'b', 'c', 'd', 'e') }, 'bad-manifest'],
    'when-unknown': [{}, { options: [{ ...options('a', 'b')[0], when: { other: 'a' } }] }, 'bad-manifest'],
    'no-default': [{}, { options: options('b', 'c') }, 'bad-manifest'],
    'serves-rules': [{}, { phone: ['phone.js', 'phone.css', 'rules.mjs'] }, 'bad-manifest'],
    'serves-data': [{}, { phone: ['phone.js', 'phone.css', 'data/words.json'] }, 'bad-manifest'],
    'plays-without': [{}, { plays: { most: 2, how: 'at-a-time' } }, 'bad-manifest'],
    'camera-by-turns': [{}, { camera: true, plays: { most: 1, how: 'at-a-time' } }, 'bad-manifest'],
    'camera-false': [{}, { camera: false }, 'bad-manifest'],
    'alone-for-two': [{}, { alone: true, players: { min: 2, max: 8 } }, 'bad-manifest'],
    'alone-maybe': [{}, { alone: 'yes' }, 'bad-manifest'],
    'climbs': [{}, { phone: ['phone.js', 'phone.css', '../reef/icon.svg'] }, 'bad-manifest'],
  }
  const games = Object.fromEntries(Object.entries(bad).map(([id, [files, changes]]) => [id, { ...filesOf(id, changes), ...files }]))
  const { modules, rejected } = await loadModules([folder(t, { reef: filesOf('reef'), ...games })])
  assert.deepEqual(modules.map(m => m.manifest.id), ['reef'])
  const codes = Object.fromEntries(rejected.map(({ id, code }) => [id, code]))
  for (const [id, [, , code]] of Object.entries(bad)) assert.equal(codes[id === 'Shout' ? 'unnamed' : id], code, id)
  assert.equal(rejected.length, Object.keys(bad).length)
})

test('a look is for a body game and has to be one there is, and only then there may be music', async t => {
  const rules = `export const body = { sit: true }\n${RULES}export const world = () => null, step = world, frame = world, scene = world, over = world\n`
  const tv = ['screen.js', 'screen.css', 'tune.mp3']
  const game = (id, more = {}, files = {}) => ({
    ...filesOf(id, { kind: 'live', body: { sit: true }, thumb: 'none', plays: { most: 2, how: 'at-a-time' }, options: [structuredClone(PEOPLE_ROW)], look: 'storybook', tv, ...more }),
    'rules.mjs': rules, 'tune.mp3': 'music', ...files,
  })
  const { modules, rejected } = await loadModules([folder(t, {
    fine: game('fine'),
    unknown: game('unknown', { look: 'comic' }),
    inherited: game('inherited', { look: 'toString' }),
    plain: { ...filesOf('plain', { look: 'storybook' }) },
    silent: game('silent', { look: undefined }),
    loud: game('loud', {}, { 'tune.mp3': 'x'.repeat(MAX_SOUND_BYTES + 1) }),
    both: game('both', { tv: [...tv, 'more.mp3'] }, { 'tune.mp3': 'x'.repeat(MAX_SOUND_BYTES / 2 + 1), 'more.mp3': 'x'.repeat(MAX_SOUND_BYTES / 2) }),
  })])
  assert.deepEqual(modules.map(m => m.manifest.id), ['fine'])
  assert.deepEqual(modules[0].files.tv.get('/games/fine/tune.mp3').type, 'audio/mpeg')
  assert.equal([...modules[0].files.phone.keys()].some(name => name.endsWith('.mp3')), false)
  assert.match(modules[0].files.tv.get('/games/fine/screen.js').bytes.toString(), /HafaStory/)
  const codes = Object.fromEntries(rejected.map(({ id, code }) => [id, code]))
  const own = { ...game('own', { look: undefined, tv: ['screen.js', 'screen.css', 'sound/tune.m4a'] }, { 'sound/tune.m4a': 'music', 'sound/make.mjs': 'x'.repeat(MAX_FILE_BYTES + 1) }) }
  delete own['tune.mp3']
  const [alone] = (await loadModules([folder(t, { own })])).modules
  assert.deepEqual([...alone.files.tv].filter(([path]) => path.includes('/sound/')).map(([path, { type }]) => [path, type]), [['/games/own/sound/tune.m4a', 'audio/mp4']], 'a body game may have its own sounds, and what they are made with stays here')
  assert.deepEqual(codes, { unknown: 'bad-manifest', inherited: 'bad-manifest', plain: 'bad-manifest', silent: 'bad-manifest', loud: 'too-big', both: 'too-big' })
})

test('a painter for the TV\'s video comes with all it imports, and neither the TV nor a phone gets any of it', async t => {
  const rules = `export const body = { sit: true }\n${RULES}export const world = () => null, step = world, frame = world, scene = world, over = world\n`
  const stage = { painter: 'look/painter.js', scripts: ['world.js'] }
  const painted = (id, more = {}, files = {}) => ({
    ...filesOf(id, { kind: 'live', body: { sit: true }, thumb: 'none', plays: { most: 2, how: 'at-a-time' }, options: [structuredClone(PEOPLE_ROW)], tv: ['world.js', 'screen.js', 'screen.css'], stage, ...more }),
    'rules.mjs': rules, 'world.js': '',
    'look/painter.js': "import { sea } from './sea.js'\nimport './sky.js'\n", 'look/sea.js': "export * from './sky.js'\n", 'look/sky.js': 'export const sky = 1\n', 'look/studio.js': "import fs from 'node:fs'\n", ...files,
  })
  const games = {
    good: [painted('good')],
    plain: [painted('plain', { stage: undefined })],
    turns: [painted('turns', { body: undefined }), 'bad-manifest'],
    more: [painted('more', { stage: { ...stage, sound: true } }), 'bad-manifest'],
    outside: [painted('outside', { stage: { ...stage, painter: 'look/../screen.js' } }), 'bad-manifest'],
    script: [painted('script', { stage: { ...stage, scripts: ['rules.mjs'] } }), 'bad-manifest'],
    screen: [painted('screen', { stage: { ...stage, scripts: ['screen.js'] } }), 'bad-manifest'],
    missing: [painted('missing', {}, { 'look/sky.js': null }), 'missing-file'],
    reaches: [painted('reaches', {}, { 'look/sky.js': "import '../screen.js'\n" }), 'bad-painter'],
    net: [painted('net', {}, { 'look/sky.js': "import 'https://example.test/x.js'\n" }), 'bad-painter'],
    still: [painted('still', { stage: { ...stage, still: ['look/title.jpg'] } }, { 'look/title.jpg': 'a picture' })],
    'no-still': [painted('no-still', { stage: { ...stage, still: ['look/title.jpg'] } }), 'missing-file'],
    'big-still': [painted('big-still', { stage: { ...stage, still: ['look/title.jpg'] } }, { 'look/title.jpg': 'x'.repeat(MAX_STILL_BYTES + 1) }), 'too-big'],
    'bad-still': [painted('bad-still', { stage: { ...stage, still: ['look/../icon.svg'] } }), 'bad-manifest'],
    borrower: [painted('borrower', { body: { sit: true, mirror: 'live' }, stage: { ...stage, borrows: 'good' } }, { 'look/sea.js': null, 'look/sky.js': 'export const sky = 2\n' })],
    'borrows-nothing': [painted('borrows-nothing', { stage: { ...stage, borrows: 'plain' } }, { 'look/sky.js': null, 'look/painter.js': "import './moon.js'\n" }), 'missing-file'],
    'borrows-up': [painted('borrows-up', { stage: { ...stage, borrows: '../good' } }), 'bad-manifest'],
    'borrows-itself': [painted('borrows-itself', { stage: { ...stage, borrows: 'borrows-itself' } }), 'bad-manifest'],
    'live-alone': [painted('live-alone', { body: { sit: true, mirror: 'live' }, stage: undefined }), 'bad-manifest'],
    heavy: [painted('heavy', {}, { 'look/sky.js': `//${'x'.repeat(MAX_PAINTER_BYTES)}` }), 'too-big'],
  }
  const { modules, rejected } = await loadModules([folder(t, Object.fromEntries(Object.entries(games).map(([id, [files]]) => [id, files])))])
  assert.deepEqual(Object.fromEntries(rejected.map(({ id, code }) => [id, code])), Object.fromEntries(Object.entries(games).filter(([, [, code]]) => code).map(([id, [, code]]) => [id, code])))
  const { good, plain, still, borrower } = Object.fromEntries(modules.map(module => [module.manifest.id, module]))
  assert.deepEqual([...good.files.stage.keys()].sort(), ['look/painter.js', 'look/sea.js', 'look/sky.js', 'world.js'])
  assert.equal(plain.files.stage, undefined)
  assert.deepEqual([...borrower.files.stage].map(([file, { bytes }]) => [file, String(bytes)]).filter(([file]) => /sea|sky/.test(file)).sort(), [['look/sea.js', "export * from './sky.js'\n"], ['look/sky.js', 'export const sky = 2\n']], 'its own first, and the other game\'s where it has none')
  for (const { files } of [good, plain]) for (const path of [...files.tv.keys(), ...files.phone.keys()]) assert.doesNotMatch(path, /look/)
  assert.deepEqual([...still.files.tv.keys(), ...still.files.phone.keys()].filter(path => /look/.test(path)), ['/games/still/look/title.jpg']) // For the TV alone.
  assert.equal(still.files.tv.get('/games/still/look/title.jpg').type, 'image/jpeg')
})

test('a body game is served with the shared parts, under its own name, and has to say the same everywhere', async t => {
  const rules = `export const body = { sit: true }
${RULES}export const world = () => null, step = world, frame = world, scene = world, over = world
`
  const thumbed = rules.replace('sit: true', 'sit: true, thumb: true')
  const people = structuredClone(PEOPLE_ROW)
  const plays = { most: 2, how: 'at-a-time' }
  const body = (id, more = {}, files = {}) => ({ ...filesOf(id, { kind: 'live', body: { sit: true }, thumb: 'none', plays, options: [people], ...more }), 'rules.mjs': rules, ...files })
  const other = { ...people, label: 'How many' }
  const wrong = {
    stands: [body('stands', { body: { sit: false } }), 'bad-rules'],
    plain: [body('plain', { body: undefined, camera: true }), 'bad-rules'],
    turns: [body('turns', { kind: 'turns' }), 'bad-manifest'],
    more: [body('more', { body: { sit: true, lie: true } }), 'bad-manifest'],
    size: [body('size', { body: { sit: true, mirror: 'small' } }), 'bad-manifest'],
    words: [body('words', { options: [other] }), 'bad-manifest'],
    // A thumb has to be in all three files, or in none of them.
    padless: [body('padless', {}, { 'rules.mjs': thumbed, 'phone.js': 'bodyPhone({ hello: "Hi" })' }), 'bad-rules'],
    ruleless: [body('ruleless', { thumb: 'none' }, { 'phone.js': 'bodyPhone({ thumb: { words: "Slide" } })' }), 'bad-rules'],
    noted: [body('noted', { thumb: undefined }, { 'rules.mjs': thumbed, 'phone.js': 'bodyPhone({ hello: "Hi" })\n// thumb: { words: "Slide" }\n/* thumb: { } */' }), 'bad-rules'],
    unsaid: [body('unsaid', { thumb: undefined }), 'bad-manifest'],
    denied: [body('denied', { thumb: 'none' }, { 'rules.mjs': thumbed, 'phone.js': 'bodyPhone({ thumb: { words: "Slide" } })' }), 'bad-manifest'],
    uncounted: [body('uncounted', { plays: undefined }), 'bad-manifest'],
    crowded: [body('crowded', { plays: { most: 1, how: 'at-a-time' } }), 'bad-manifest'],
    twice: [body('twice', { camera: true }), 'bad-manifest'],
    taken: [body('taken', { phone: ['phone.js', 'phone.css', 'body.js'] }, { 'body.js': '' }), 'bad-manifest'],
  }
  const { modules: [good], rejected } = await loadModules([folder(t, { good: body('good'), ...Object.fromEntries(Object.entries(wrong).map(([id, [files]]) => [id, files])) })])
  assert.deepEqual(Object.fromEntries(rejected.map(({ id, code }) => [id, code])), Object.fromEntries(Object.entries(wrong).map(([id, [, code]]) => [id, code])))
  assert.match(rejected.find(({ id }) => id === 'padless').reason, /phone\.js must give bodyPhone\(\) thumb: \{ words \}/)
  const text = (list, name) => String(good.files[list].get(`/games/good/${name}`).bytes)
  assert.ok(text('tv', 'screen.js').indexOf('HafaBodyArt') < text('tv', 'screen.js').indexOf('root.HafaBody ='))
  assert.ok(text('tv', 'screen.js').trimEnd().endsWith('HafaGames.add("x", {})\n\n;'), 'the game’s own part comes last')
  for (const [list, name] of [['tv', 'screen.css'], ['phone', 'phone.css']]) assert.ok(text(list, name).includes('.game-good .body-') && !text(list, name).includes('.game-body'), name)
  assert.ok(text('phone', 'body.js').includes('bodyPhone') && text('phone', 'body-art.js').includes('HafaBodyArt'))
  assert.equal(good.files.tv.has('/games/good/body.js'), false)
})

test('links are refused: a file, a folder inside a game, and a whole game', async t => {
  const root = folder(t, { reef: filesOf('reef'), 'file-link': { ...filesOf('file-link'), 'phone.js': null }, 'dir-link': filesOf('dir-link') })
  symlinkSync(join(root, 'reef', 'phone.js'), join(root, 'file-link', 'phone.js'))
  symlinkSync(join(root, 'reef', 'data'), join(root, 'dir-link', 'art'))
  symlinkSync(join(root, 'reef'), join(root, 'game-link'))
  const { modules, rejected } = await loadModules([root])
  assert.deepEqual(modules.map(m => m.manifest.id), ['reef'])
  assert.deepEqual(rejected.map(({ id, code }) => [id, code]), [['dir-link', 'link'], ['file-link', 'link'], ['game-link', 'link']])
})

test('without its folder there are no more games, and the reason is said', async t => {
  const root = folder(t, { reef: filesOf('reef') })
  const { modules, rejected } = await loadModules([join(root, 'not-there'), root])
  assert.deepEqual(modules.map(m => m.manifest.id), ['reef'])
  assert.deepEqual(rejected, [{ id: 'every-game', code: 'no-folder', reason: 'the games folder can\'t be read (ENOENT)' }])
})

test('the same id twice keeps the first one', async t => {
  const { modules, rejected } = await loadModules([folder(t, { reef: filesOf('reef') }), folder(t, { reef: filesOf('reef') })])
  assert.equal(modules.length, 1)
  assert.deepEqual(rejected.map(r => r.code), ['duplicate-id'])
})
