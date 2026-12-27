// The TV's photo page with the real TV service behind it: the signed session, a real published set, the photo
// order and the report for the phones. Only the TV itself is missing. The photos are drawn.
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { ORDER } from './destination.mjs'
import { gridHandler } from './proof.mjs'
import { NOW_FILENAME, parseNowStatus } from './published-manifest.mjs'
import { createNowStatusWriter, createPhotoOrder, createPublishedReader } from './published.mjs'
import { createPublishedFixture, syntheticPhotoId } from './published.fixture.mjs'
import { simulation } from './supervisor.mjs'

const NAME = 'launcher.example.test:8754', TV = '10.0.0.20', LOCAL = '10.0.0.10'
export const JELLYFIN = `http://${LOCAL}:8753/web/index.html`

// Drawn landscapes, every third one upright. The number in the middle says which one it is.
export const drawPhotos = async (page, count, width = 1920, height = 1080) => {
  const photos = []
  for (let n = 1; n <= count; n++) {
    const data = await page.run(`(() => {
      const upright = ${n % 3 === 0}, c = document.createElement('canvas'), x = c.getContext('2d')
      c.width = upright ? ${height} * .75 : ${width}; c.height = ${height}
      const w = c.width, h = c.height, hue = ${n} * 67 % 360, sky = x.createLinearGradient(0, 0, 0, h)
      sky.addColorStop(0, 'hsl(' + hue + ' 55% ${n % 2 ? 78 : 30}%)'); sky.addColorStop(1, 'hsl(' + (hue + 40) + ' 60% ${n % 2 ? 92 : 48}%)')
      x.fillStyle = sky; x.fillRect(0, 0, w, h)
      for (let layer = 0; layer < 3; layer++) {
        x.fillStyle = 'hsl(' + (hue + 90 + layer * 12) + ' 32% ' + (${n % 2 ? 70 : 34} - layer * 9) + '%)'
        x.beginPath(); x.moveTo(0, h)
        for (let i = 0; i <= w; i += 8) x.lineTo(i, h * (.55 + layer * .14) + Math.sin(i / (170 + layer * 60) + ${n} + layer * 2) * h * .06)
        x.lineTo(w, h); x.fill()
      }
      x.fillStyle = '#fffd'; x.font = '700 ' + h * .2 + 'px Helvetica, Arial'; x.textAlign = 'center'
      x.fillText(${n}, w / 2, h * .42)
      return c.toDataURL('image/jpeg', .86).split(',')[1]
    })()`)
    photos.push({ id: syntheticPhotoId(n), data: Buffer.from(data, 'base64') })
  }
  return photos
}

// `quick` shortens only the waits of the page itself: the tiles rest after 0.4 s, and a photo of n seconds
// stays n tenths of a second. So are its heartbeats, until `window.beat` says how far they are apart.
export async function realScreen(photos, { quick = true, seconds = 60, random } = {}) {
  const set = createPublishedFixture({ photos, withStatus: true, seconds })
  const owner = { ownerUid: set.ownerUid, groupGid: set.groupGid }
  let serve, sim, attempt = null
  const served = new Map(), sent = []
  const tv = { down: false, delay: 0, later: 0, events: [], requests: [] }
  const status = createNowStatusWriter({ dir: set.statusDir, ...owner })
  const order = createPhotoOrder(random ? { random } : {})
  const page = {
    live: () => sim.page.live(),
    comparison: () => sim.page.comparison(),
    begin: () => {
      const start = sim.page.begin()
      return start && { ...start, tiles: start.tiles.map(tile => ({ ...tile, enabled: true })), combinedTrial: true, unattended: true, jellyfinDestination: JELLYFIN }
    },
    async submit(packet, ...rest) {
      if (packet?.[0] !== 'focus' && sim.page.comparison()) sim.operator.match(attempt, sim.page.comparison())
      const reply = await sim.page.submit(packet, ...rest)
      return reply?.state === 'simulated' ? { state: 'nativeChoice' } : reply
    }
  }
  const server = createServer(async (req, res) => {
    tv.requests.push(req.method + ' ' + req.url)
    if (tv.down) return res.destroy()
    if (req.url.startsWith('/photos/') && tv.delay) await new Promise(resolve => setTimeout(resolve, tv.delay))
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    if (req.url === '/event') tv.events.push(JSON.parse(Buffer.concat(chunks))[0])
    const headers = { ...req.headers, host: NAME }
    if (headers.origin) headers.origin = 'https://' + NAME
    await serve({ method: req.method, url: req.url, headers, socket: { encrypted: true, remoteAddress: TV },
      async *[Symbol.asyncIterator]() { yield* chunks } }, {
      setHeader: (name, value) => res.setHeader(name, value), writeHead: (code, more) => res.writeHead(code, more),
      end(body = '') {
        if (req.url === '/home.cjs' && quick) {
          body = body.replace('REST_AFTER = 10000', 'REST_AFTER = 400').replace('nextRotate = seconds * 1000', 'nextRotate = seconds * 100')
        }
        if (req.url === '/proof.cjs' && quick) body = body.replace('(gamesOpening ? 500 : 2000)', '(window.beat || 300)')
        const at = photos.findIndex(photo => photo.data.equals(Buffer.from(body)))
        if (at >= 0) sent.push(at + 1)
        if (at >= 0) served.set(`http://${req.headers.host}${req.url}`, at + 1)
        res.end(body)
      },
      once: (...args) => res.once(...args), off: (...args) => res.off(...args), get writable() { return res.writable }, get destroyed() { return res.destroyed }
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  // What an app service would need to open an app. Nothing here can.
  const app = n => ({ namespace: 1, appId: 'fixture-' + n })
  const session = () => {
    let record = null
    return simulation({ origin, store: { load: async () => record, save: async value => { record = value } }, observedFirmware: 'fw', unattended: true,
      mappings: { firmware: 'fw', runtime: [app(0)], services: Object.fromEntries(ORDER.map((name, i) =>
        [name, i ? { firmware: 'fw', launch: app(i + 10), readback: [app(i)] } : { manual: true }])) } })
  }
  sim = await session()
  serve = gridHandler(NAME, TV, page, () => {}, { jellyfinLocal: LOCAL, combinedTrial: true, comesBack: true,
    published: { ...createPublishedReader({ dir: set.dir, ...owner }), order }, nowStatus: status,
    clock: () => performance.now() + tv.later }) // `later` lets time pass for the service alone.
  return {
    tv, set, order,
    sent: number => sent.filter(one => one === number).length,
    number: src => served.get(src) ?? null, // Which photo an address was answered with.
    // The Mac opens the page: every page has a session of its own.
    async open(browser) {
      sim = await session()
      const started = await sim.operator.start()
      if (!started.ok) throw Error('No session: ' + started.reason)
      attempt = started.attempt
      await browser.open(origin + '/')
    },
    async now() {
      await status.flush()
      const path = join(set.statusDir, NOW_FILENAME)
      if (!existsSync(path)) return null
      const report = parseNowStatus(readFileSync(path)), number = id => photos.findIndex(photo => photo.id === id) + 1
      return { photos: report.photos.map(number), front: report.front && number(report.front) }
    },
    close() { server.closeAllConnections(); server.close(); serve.close(); set.cleanup() }
  }
}
