import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import move from './home.cjs'
import { openBrowser } from './games/test-browser.mjs'
import { screen } from './screen.mjs'

const html = readFileSync(new URL('./home.html', import.meta.url), 'utf8')
const names = [...html.matchAll(/<button [^>]*>([^<]+)<span class="art"/g)].map(m => m[1])
const js = readFileSync(new URL('./home.cjs', import.meta.url), 'utf8')

test('all nine favorites wrap in one row with each app within four presses', () => {
  assert.deepEqual(names, ['Jellyfin','YouTube','Disney+','Netflix','Hulu','Spotify','Peacock','Paramount+','Starz'])
  assert.deepEqual(names.map((_,i) => [37,38,39,40].map(key => move(i,key,names.length))), [
    [8,0,1,0],[0,1,2,1],[1,2,3,2],[2,3,4,3],[3,4,5,4],[4,5,6,5],[5,6,7,6],[6,7,8,7],[7,8,0,8]
  ])
  const seen = new Set([0])
  for (let step = 0; step < 4; step++) {
    for (const i of [...seen]) for (const k of [37,39]) seen.add(move(i,k,names.length))
  }
  assert.deepEqual([...seen].sort(), [0,1,2,3,4,5,6,7,8])
  assert.doesNotMatch(html, /position:\s*fixed|\binset:|\bgap:|What are we watching/)
  assert.match(html, /prefers-reduced-motion:reduce/)
})

function render(shortcut = false) {
  const visits = [], timers = []
  let active, updates = 0
  const elements = { clock:{}, check:{}, status:{set textContent(s){ this.value=s; updates++ }} }
  if (shortcut) elements['jellyfin-trial'] = {}
  const handlers = {}
  const tiles = names.map((textContent,i) => ({
    textContent, setAttribute(k,v){ this[k]=v },
    focus(){ if (active !== i) { active=i; this.onfocus() } }
  }))
  runInNewContext(js, {window:{
    location:{ hostname:'192.0.2.1', replace:url=>visits.push(url) },
    setTimeout(fn,ms){ timers.push({fn,ms}) }
  }, document:{
    querySelectorAll:()=>tiles, getElementById:id=>elements[id],
    addEventListener:(type,fn)=>{ handlers[type]=fn }
  },setInterval(){} })
  return { visits, timers, tiles, elements, active:()=>active, updates:()=>updates, key(keyCode,type='keydown'){
    let consumed=false
    handlers[type]({keyCode,preventDefault(){consumed=true}})
    return consumed
  }}
}

test('OK explains unavailability once, leaves focus usable, Home and Back pass through', () => {
  const ui = render()
  assert.equal(ui.active(),0)
  assert.equal(ui.key(13),true)
  assert.match(ui.elements.status.value,/Jellyfin is unavailable/)
  const count=ui.updates()
  ui.key(13)
  assert.equal(ui.updates(),count)
  ui.key(13,'keyup')
  ui.key(39)
  ui.key(13)
  assert.match(ui.elements.status.value,/YouTube is unavailable/)
  for (const key of [36,8,27,461,10009]) assert.equal(ui.key(key),false)
  assert.equal(ui.active(),1)
  assert.match(ui.elements.check.textContent,/No secure context/)
  ui.key(40)
  assert.equal(ui.active(),1)
  ui.key(37)
  ui.key(37)
  assert.equal(ui.active(),8)
})

test('static screen accepts only two file requests and has no command or account endpoint', () => {
  const local='10.0.0.1', tv='10.0.0.2'
  const serve=screen(local,tv)
  function request(url,method='GET',remoteAddress=tv,host=local+':8754'){
    let status
    serve({url,method,headers:{host},socket:{remoteAddress}},{
      writeHead(code){status=code},end(){}
    })
    return status
  }
  assert.equal(request('/'),200)
  assert.equal(request('/home.cjs'),200)
  for(const path of ['/start','/forget','/launch','/app/current','/stop','/confirm','/ack','/?url=test']) {
    assert.equal(request(path),404)
  }
  assert.equal(request('/','POST'),404)
  assert.equal(request('/','GET','10.0.0.3'),404)
  assert.equal(request('/','GET',tv,'other'),404)
  assert.throws(()=>screen('0.0.0.0',tv))
})

test('trial offers only Jellyfin and ignores duplicate input during handoff', () => {
  const ui = render(true)
  assert.equal(ui.tiles[0]['aria-disabled'],'false')
  for (const tile of ui.tiles.slice(1)) {
    assert.equal(tile['aria-disabled'],'true')
    tile.onclick()
    assert.match(ui.elements.status.value,/unavailable/)
  }
  assert.deepEqual(ui.visits,[])
  ui.tiles[0].focus()
  ui.key(13)
  ui.key(13,'keyup')
  ui.key(13)
  ui.tiles[0].onclick()
  ui.key(39)
  assert.equal(ui.active(),0)
  assert.equal(ui.key(36),false)
  assert.equal(ui.key(8),false)
  assert.deepEqual(ui.visits,['http://192.0.2.1:8753/web/index.html'])
  assert.equal(ui.timers.length,1)
  assert.equal(ui.timers[0].ms,10000)
  ui.timers[0].fn()
  assert.match(ui.elements.status.value,/unconfirmed/)
  ui.tiles[0].onclick()
  assert.equal(ui.visits.length,1)
})

test('only explicit trial host enables shortcut and a request cannot select another destination', () => {
  const local='10.0.0.1'
  const opt=screen(local,local,{shortcut:true})
  const normal=screen(local,local)
  function get(handler,url) {
    let result
    handler({method:'GET',url,headers:{host:local+':8754'},socket:{remoteAddress:local}},
      {writeHead(){},end(body){result=body?.toString()}})
    return result
  }
  assert.match(get(opt,'/'),/id="jellyfin-trial"/)
  assert.doesNotMatch(get(normal,'/'),/id="jellyfin-trial"/)
  assert.equal(get(opt,'/?url=other'),undefined)
  assert.equal(get(normal,'/?shortcut=true'),undefined)
  assert.equal(get(opt,'/web/index.html'),undefined)
  const ui=render()
  ui.tiles[0].onclick()
  assert.deepEqual(ui.visits,[])
})

function findBrowser() {
  const direct = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium'
  ].filter(Boolean)
  for (const p of direct) if (existsSync(p)) return p
  for (const cache of [join(homedir(), 'Library', 'Caches', 'ms-playwright'), join(homedir(), '.cache', 'ms-playwright')]) {
    if (!existsSync(cache)) continue
    for (const dir of readdirSync(cache).sort().reverse()) {
      for (const rel of [
        ['chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'],
        ['chrome-mac', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'],
        ['chrome-linux', 'chrome'],
        ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'],
        ['chrome-headless-shell-linux64', 'chrome-headless-shell']
      ]) {
        const p = join(cache, dir, ...rel)
        if (existsSync(p)) return p
      }
    }
  }
  return null
}

function rectsOverlap(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

test('browser layout keeps home message clear of header, clock, tiles, caption and reserved Games area without clipping', async t => {
  const browser = findBrowser()
  assert.ok(browser, 'Chromium executable must be available for layout test')

  const server = createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(html)
    } else if (req.url === '/home.cjs') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
      res.end(js)
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const url = `http://127.0.0.1:${port}/`
  const profile = mkdtempSync(join(tmpdir(), 'hafa-layout-'))
  const headlessArgs = browser.includes('chrome-headless-shell') ? [] : ['--headless=new']
  const proc = spawn(browser, [
    ...(process.env.HAFA_SOUND === 'on' ? [] : ['--mute-audio']),
    ...headlessArgs, '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] })

  let ws = null
  t.after(async () => {
    try { ws?.close() } catch {}
    if (proc.exitCode === null) {
      const exited = new Promise(resolve => proc.once('exit', resolve))
      proc.kill('SIGTERM')
      const killed = setTimeout(() => { if (proc.exitCode === null) proc.kill('SIGKILL') }, 1000)
      await exited
      clearTimeout(killed)
    }
    server.close()
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) } catch {}
  })

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = ''
    const timer = setTimeout(() => reject(new Error('Chromium startup timed out: ' + stderr)), 15000)
    proc.stderr.on('data', chunk => {
      stderr += chunk.toString()
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (m) { clearTimeout(timer); resolve(m[1]) }
    })
    proc.once('exit', code => { clearTimeout(timer); reject(new Error(`Chromium exited ${code}: ${stderr}`)) })
  })
  const targets = await (await fetch(wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*/, '/json/list'))).json()
  const target = targets.find(entry => entry.type === 'page')
  assert.ok(target?.webSocketDebuggerUrl, 'expected page debugging target')
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })

  let nextId = 0
  const pending = new Map()
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message))
      else resolve(msg.result)
    }
  }
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  const evalPage = async expression => {
    const r = await cdp('Runtime.evaluate', { expression, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'Page evaluation failed')
    return r.result.value
  }

  await cdp('Page.enable')
  await cdp('Runtime.enable')

  const viewports = [[1920, 1080], [1280, 720], [1024, 768]]
  const samples = [
    ['short', 'Dinner at 6'],
    ['120W', 'W'.repeat(120)],
    ['120emoji', '😀'.repeat(120)],
    ['unbroken', 'supercalifragilisticexpialidocious'.repeat(4).slice(0, 120)],
    ['accents', "å ñ '"]
  ]

  for (const [width, height] of viewports) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    const loaded = new Promise(resolve => {
      const prev = ws.onmessage
      ws.onmessage = ev => {
        prev(ev)
        const m = JSON.parse(ev.data)
        if (m.method === 'Page.loadEventFired') { ws.onmessage = prev; resolve() }
      }
    })
    await cdp('Page.navigate', { url })
    await loaded

    // Empty message is hidden.
    const emptyState = await evalPage(`(() => {
      const m = document.getElementById('message');
      const r = m.getBoundingClientRect();
      return { display: getComputedStyle(m).display, w: r.width, h: r.height };
    })()`)
    assert.equal(emptyState.display, 'none', `${width}x${height}: empty message hidden`)

    for (const [label, text] of samples) {
      const m = await evalPage(`(() => {
        document.getElementById('check').textContent = 'Favorites · Choose an app';
        document.getElementById('focused').textContent = 'Jellyfin';
        document.getElementById('status').textContent = 'OK to open';
        const el = document.getElementById('message');
        el.textContent = ${JSON.stringify(text)};
        const rect = node => {
          const r = node.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        };
        const range = document.createRange();
        range.selectNodeContents(el);
        const tr = range.getBoundingClientRect();
        return {
          msg: rect(el),
          textRange: { left: tr.left, top: tr.top, right: tr.right, bottom: tr.bottom },
          scrollW: el.scrollWidth, clientW: el.clientWidth,
          scrollH: el.scrollHeight, clientH: el.clientHeight,
          children: el.children.length,
          header: rect(document.querySelector('header')),
          clock: rect(document.querySelector('.clock')),
          nav: rect(document.querySelector('nav')),
          caption: rect(document.querySelector('.caption'))
        };
      })()`)

      const tag = `${width}x${height} [${label}]`
      assert.ok(m.msg.width > 0 && m.msg.height > 0, `${tag}: message is visible`)
      assert.equal(m.children, 0, `${tag}: textContent creates no child elements`)
      assert.ok(m.msg.left >= 0 && m.msg.top >= 0 && m.msg.right <= width && m.msg.bottom <= height,
        `${tag}: message stays inside viewport`)
      assert.ok(m.scrollW <= m.clientW + 1, `${tag}: no horizontal overflow (${m.scrollW} <= ${m.clientW})`)
      assert.ok(m.scrollH <= m.clientH + 1, `${tag}: no vertical overflow (${m.scrollH} <= ${m.clientH})`)
      assert.ok(m.textRange.left >= m.msg.left - 1 && m.textRange.right <= m.msg.right + 1 &&
        m.textRange.top >= m.msg.top - 1 && m.textRange.bottom <= m.msg.bottom + 1,
        `${tag}: text is not clipped outside message panel`)

      // Reserved rectangle for the future Games button: above the tiles at the right end of the clock line.
      const gamesRect = {
        left: Math.max(m.clock.right, width * 0.65),
        right: width * 0.95,
        top: m.clock.top,
        bottom: m.nav.top
      }
      assert.equal(rectsOverlap(m.msg, m.header), false, `${tag}: message must not meet header`)
      assert.equal(rectsOverlap(m.msg, m.clock), false, `${tag}: message must not meet clock`)
      assert.equal(rectsOverlap(m.msg, m.nav), false, `${tag}: message must not meet tiles`)
      assert.equal(rectsOverlap(m.msg, m.caption), false, `${tag}: message must not meet caption`)
      assert.equal(rectsOverlap(m.msg, gamesRect), false, `${tag}: message must not meet future Games button area`)
    }

    // Markup is shown literally as text and .ended hides the message.
    const endedCheck = await evalPage(`(() => {
      const el = document.getElementById('message');
      el.textContent = '<b>Hi</b><script>1</script>';
      const kids = el.children.length;
      const text = el.textContent;
      document.body.className = 'ended';
      const endedDisplay = getComputedStyle(el).display;
      document.body.className = '';
      el.textContent = '';
      return { kids, text, endedDisplay };
    })()`)
    assert.equal(endedCheck.kids, 0, `${width}x${height}: markup creates no DOM nodes`)
    assert.equal(endedCheck.text, '<b>Hi</b><script>1</script>')
    assert.equal(endedCheck.endedDisplay, 'none', `${width}x${height}: .ended hides message`)

    // Nobody uses the remote: only the photo, a message and the small clock are left.
    for (const reduced of [false, true]) {
      await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] })
      const rest = await evalPage(`(() => {
        const main = document.querySelector('main'), message = document.getElementById('message');
        const parts = [[main, ':before'], ...['header', '.clock', 'nav', '.caption', '#rest', '#message', '#theme'].map(s => [document.querySelector(s)])];
        const look = () => parts.map(([node, pseudo]) => Number(getComputedStyle(node, pseudo).opacity));
        const box = s => document.querySelector(s).getBoundingClientRect().toJSON();
        message.textContent = 'Dinner at 6';
        document.getElementById('rest-date').textContent = 'Wednesday, September 30'; // The longest there is, on every day of the year.
        const awake = look();
        main.className = 'resting';
        const moves = parts.slice(0, 6).map(([node, pseudo]) => { const s = getComputedStyle(node, pseudo); return s.transitionProperty + ' ' + s.transitionDuration; });
        document.getAnimations().forEach(a => a.finish());
        const resting = look(), focus = document.activeElement.textContent;
        const out = { awake, moves, resting, focus, rest: box('#rest'), date: box('#rest-date'), message: box('#message') };
        document.body.className = 'ended';
        out.ended = look();
        document.body.className = main.className = '';
        out.back = look();
        message.textContent = '';
        return out;
      })()`)
      const tag = `${width}x${height}${reduced ? ' reduced motion' : ''}`
      assert.deepEqual(rest.awake, [1, 1, 1, 1, 1, 0, 1, 1], tag)
      assert.deepEqual(rest.resting, [0, 0, 0, 0, 0, 1, 1, 1], `${tag}: the message, the lights and the snow stay and the small clock appears`)
      assert.deepEqual(rest.ended.slice(0, 6), rest.awake.slice(0, 6), `${tag}: an ended page shows what to press even if it never woke`)
      assert.deepEqual(rest.back, rest.awake, `${tag}: everything is back at once`)
      assert.ok(rest.moves.every(move => reduced ? / 0s$/.test(move) : move === 'opacity 1.5s'), `${tag}: ${rest.moves}`)
      assert.equal(rest.focus, 'Jellyfin', `${tag}: focus stays`)
      assert.ok(rest.rest.left === 0 && rest.rest.bottom === height && rest.rest.right < width * (width > 1024 ? 0.5 : 0.55), `${tag}: a corner, not a bar: ${rest.rest.right / width}`)
      assert.ok(rest.rest.top >= height * 0.88 - 1, `${tag}: text and shade stay below the faces`)
      assert.ok(rest.date.height > 0 && rest.date.bottom < height * 0.97, `${tag}: the date is on screen`)
      assert.equal(rectsOverlap(rest.rest, rest.message), false, `${tag}: clear of the message`)
    }
  }
})

// The page with only what a theme touches. `at` is the time in Guam.
function themedPage(at) {
  let now = Date.parse(at + '+10:00')
  const timers = []
  const elements = Object.fromEntries(['status', 'clock', 'date', 'greeting', 'check', 'backdrop', 'theme'].map(id => [id, {}]))
  let drawn = 0
  Object.defineProperty(elements.theme, 'innerHTML', { get: () => elements.theme.markup ?? '', set(value) { drawn += 1; elements.theme.markup = value } })
  const window = { addEventListener() {} }
  class Clock extends Date {
    constructor(value = now) { super(value) }
    static now() { return now }
  }
  runInNewContext(js, {
    window, Date: Clock, Image: class {}, setTimeout() {}, clearTimeout() {}, setInterval: fn => timers.push(fn),
    document: {
      addEventListener() {}, getElementById: id => elements[id] ?? null, querySelector: () => null,
      querySelectorAll: () => [{ setAttribute() {}, focus() {} }]
    }
  })
  return {
    theme: value => window.hafaBackdrop.theme(value),
    look: () => ({ dressed: elements.theme.innerHTML !== '', greeting: elements.greeting.textContent }),
    drawn: () => drawn,
    markup: () => elements.theme.markup,
    goTo(later) { now = Date.parse(later + '+10:00'); timers.forEach(fn => fn()) }
  }
}

test('the theme follows the date in Guam by itself: Christmas from December 1 to 26', () => {
  const plain = { dressed: false, greeting: 'Buenas noches' }
  const christmas = { dressed: true, greeting: 'Merry Christmas' }
  const page = themedPage('2026-11-30T23:59:50')
  page.theme(undefined) // A host that says nothing about a theme means the date decides.
  assert.deepEqual(page.look(), plain)
  page.goTo('2026-12-01T00:00:05')
  assert.deepEqual(page.look(), christmas)
  page.goTo('2026-12-26T23:59:59')
  assert.deepEqual(page.look(), christmas)
  assert.equal(page.drawn(), 1, 'drawn once, not on every tick')
  page.goTo('2026-12-27T00:00:05')
  assert.deepEqual(page.look(), plain)
})

test('a chosen theme wins over the date, and an unknown one goes by the date', () => {
  const page = themedPage('2026-12-24T22:00:00')
  assert.equal(page.look().dressed, false, 'nothing before a session says so')
  page.theme('none')
  assert.deepEqual(page.look(), { dressed: false, greeting: 'Buenas noches' })
  page.theme('christmas')
  page.goTo('2027-03-01T22:00:00')
  assert.equal(page.look().dressed, true)
  page.theme('auto')
  assert.equal(page.look().dressed, false)
  page.goTo('2027-12-24T22:00:00')
  page.theme('<img src=x>')
  assert.equal(page.look().dressed, true)
  assert.doesNotMatch(move.christmas(), /<img|script|url\(|href|undefined|NaN/)
})

test('New Year is up by date from December 30 to January 2 in Guam, and never on Christmas days', () => {
  const plain = { dressed: false, greeting: 'Buenas noches' }, newYear = { dressed: true, greeting: 'Happy New Year' }
  const page = themedPage('2026-12-29T23:59:50')
  page.theme(undefined)
  assert.deepEqual(page.look(), plain)
  for (const [at, look] of [['2026-12-30T00:00:05', newYear], ['2026-12-31T23:00:00', newYear], ['2027-01-02T23:59:59', newYear], ['2027-01-03T00:00:05', plain]]) {
    page.goTo(at)
    assert.deepEqual(page.look(), look, at)
  }
  assert.equal(page.drawn(), 2, 'drawn once and taken down once')
  page.theme('newyear')
  page.goTo('2027-06-01T22:00:00')
  assert.deepEqual(page.look(), newYear, 'chosen, it stays')
  assert.deepEqual(['2026-12-31T23:59:59', '2027-01-01T00:00:01', '2026-12-01T00:00:00', '2026-11-30T23:59:59'].map(at => move.toNewYear(Date.parse(at + '+10:00'))), [
    { year: 2027, left: 1000 }, { year: 2027, left: -1000 }, { year: 2027, left: 31 * 86400000 }, { year: 2026, left: -334 * 86400000 + 1000 }
  ])
})

test('decoration moves only by transform and opacity, and never by percentages, which an older browser does on the main thread', () => {
  const frames = [...html.matchAll(/@keyframes (\w+)\{((?:[^{}]*\{[^{}]*\})*)\}/g)]
  assert.deepEqual(frames.map(([, name]) => name), ['glow', 'fall', 'drift', 'shine', 'flutter', 'tumble', 'open', 'sink', 'beat', 'arrive'])
  for (const [, name, steps] of frames) {
    const moves = [...steps.matchAll(/\{([^{}]*)\}/g)].flatMap(([, step]) => step.split(';').filter(Boolean))
    for (const move of moves) assert.match(move, /^(opacity|transform|animation-timing-function):/, name)
    assert.doesNotMatch(moves.join(), /translate[^)]*%/, name)
  }
})

test('the garland carries the year that is greeted, whatever its figures are', () => {
  const figures = year => move.newYear(year).match(/<g class="under">(.*?)<\/g><\/svg>/)[1].match(/scale\(1\.7\)/g)?.length ?? 0
  assert.deepEqual([2027, 2034, 2058, 2069, 2100, undefined].map(figures), [4, 4, 4, 4, 4, 0])
  for (const year of [2027, 2034, 2058, 2069, 2100]) assert.doesNotMatch(move.newYear(year), /<img|script|url\(|href|undefined|NaN/)
  assert.notEqual(move.newYear(2027), move.newYear(2028))
  // Chosen by hand it may stay for months, and then it's the next year's.
  const page = themedPage('2027-11-30T23:59:50')
  page.theme('newyear')
  assert.equal(page.markup(), move.newYear(2027))
  page.goTo('2027-12-01T00:00:05')
  assert.equal(page.markup(), move.newYear(2028))
  page.goTo('2028-01-01T00:00:05')
  assert.equal(page.drawn(), 2, 'and stays over midnight')
})

test('there are never more than six fireworks at a time, and usually two or three', () => {
  const drawn = move.newYear()
  assert.doesNotMatch(drawn, /<img|script|url\(|href|undefined|NaN/)
  const until = Number(html.match(/@keyframes sink\{.*?([\d.]+)%,100%\{opacity:0/)[1]) / 100
  const starts = text => [...text.matchAll(/class="sparks"[^>]*animation-duration:([\d.]+)s;animation-delay:([\d.]+)s/g)].map(found => found.slice(1).map(Number))
  const [usual, more] = drawn.split('<div class="more">').map(starts)
  assert.deepEqual([usual.length, more.length], [6, 5])
  const most = list => {
    const at = []
    for (let time = 30; time < 90; time += 0.1) at.push(list.filter(([every, delay]) => (time - delay) % every < every * until).length)
    return [Math.min(...at), Math.max(...at)]
  }
  assert.deepEqual(most(usual), [2, 3])
  // The richer minute can begin anywhere in a round of the others.
  assert.ok(most(usual)[1] + most(more)[1] <= 6)
})

test('no firework comes near what is there to read, with the longest message too', async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const page = html.replace('<script src="home.cjs" defer></script>', '').replace('</nav>', '</nav><button id="games">Games</button>')
    .replace('<div id="theme" aria-hidden="true">', '<div id="theme" class="beside rich" aria-hidden="true">' + move.newYear(2027))
  for (const [width, height] of [[1920, 1080], [1280, 720], [1440, 900], [1440, 1080], [1024, 768]]) {
    const tab = await browser.page({ width, height, url: 'data:text/html;base64,' + Buffer.from(page).toString('base64') })
    await tab.until("document.readyState === 'complete' && document.querySelectorAll('.burst').length")
    const { bursts, read, year, hidden } = await tab.run(`(() => {
      document.getElementById('check').textContent = 'Favorites · Choose an app'
      document.getElementById('message').textContent = 'W'.repeat(120)
      document.getElementById('clock').textContent = '12:58 AM'
      document.getElementById('rest-clock').textContent = '10'
      document.getElementById('rest-clock').className = 'counts'
      document.getElementById('rest-date').textContent = 'Thursday, December 31'
      document.querySelectorAll('#taken div div').forEach(line => { line.textContent = 'September 30, 2019' })
      const box = node => { const { left, top, right, bottom } = node.getBoundingClientRect(); return { left, top, right, bottom } }
      return {
        bursts: [...document.querySelectorAll('.burst')].map(node => ({ ...box(node), under: node.className.includes('under'), seen: getComputedStyle(node).visibility === 'visible' })),
        // The count is as wide as the screen, and what it says stands in the middle of it.
        read: Object.fromEntries(['header', '#message', '.clock', 'nav', '.caption', '#games', '#rest-clock', '#rest-date', '#taken>div'].map(name => {
          const node = document.querySelector(name), words = document.createRange()
          words.selectNodeContents(node)
          return [name, box(name === '#rest-clock' ? words : node)]
        })),
        year: box(document.querySelector('.garland .under')), hidden: getComputedStyle(document.querySelector('.garland .under')).visibility
      }
    })()`)
    assert.equal(bursts.length, 11)
    // The year on the garland makes room for a message as the fireworks do, and none of those reaches up to it.
    assert.equal(hidden, 'hidden')
    assert.ok(year.top >= 0 && year.left > width * 0.4 && year.right < width * 0.6, JSON.stringify(year))
    for (const burst of bursts) assert.ok(burst.top + (burst.bottom - burst.top) * 0.04 > year.bottom || burst.left > year.right || burst.right < year.left, `${width}: ${JSON.stringify([burst, year])}`)
    for (const burst of bursts) {
      // The message of a 4:3 screen takes its whole width, so there they all wait for it.
      const waits = burst.under || width / height <= 4 / 3
      assert.equal(burst.seen, !waits)
      // The rays reach 88 % of the size, and at the end the sparks sink by 14 %. The rest is empty.
      const size = burst.right - burst.left
      const light = { left: burst.left + size * 0.04, right: burst.right - size * 0.04, top: burst.top + size * 0.04, bottom: burst.bottom + size * 0.1 }
      for (const [name, box] of Object.entries(read)) {
        if (name === '#message' && waits) continue
        assert.equal(rectsOverlap(light, box), false, `${width}: ${JSON.stringify(light)} ${name} ${JSON.stringify(box)}`)
      }
      assert.ok(light.left >= 0 && light.right <= width && light.top >= 0, `${width}: on the screen`)
    }
  }
})

test('a firework that waited for a message begins anew, in its turn, and is never seen from the middle', async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const page = html.replace('<script src="home.cjs" defer></script>', '') +
    `<script>${readFileSync(new URL('./home.cjs', import.meta.url), 'utf8')}</script>`
  const tab = await browser.page({ width: 1280, height: 720, url: 'data:text/html;base64,' + Buffer.from(page).toString('base64') })
  await tab.until("document.readyState === 'complete'")
  await tab.run(`{
    hafaBackdrop.theme('newyear')
    window.say = text => {
      const mono = performance.now(), wall = Date.now()
      if (text) hafaBackdrop.message(text, { monoFrom: mono, monoUntil: mono + 60000, wallFrom: wall, wallUntil: wall + 60000 })
      else hafaBackdrop.clearMessage()
    }
    // Puts every firework at this second since the theme began, and says which of the six may be seen.
    window.at = async second => {
      for (const a of document.getAnimations()) if (a.effect.target.closest('#theme')) a.currentTime = second * 1000
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame)
      return [...document.querySelectorAll('#theme>.burst')].map(node => getComputedStyle(node).visibility === 'visible' ? 1 : 0).join('')
    }
  }`)
  // The first and the fifth are under a message. They start at 0 and 10 seconds, and every 15 from there.
  assert.equal(await tab.run('at(16)'), '111111')
  await tab.run("say('Dinner is ready')")
  assert.equal(await tab.run('at(16.5)'), '011101')
  assert.equal(await tab.run('at(26)'), '011101', 'a start during the message changes nothing')
  await tab.run('say(null)')
  assert.equal(await tab.run('at(27)'), '011101', 'the fifth is in the middle of it, and the first has not begun')
  assert.equal(await tab.run('at(30.05)'), '111101', 'the first begins')
  assert.equal(await tab.run('at(40.05)'), '111111', 'and the fifth')
  // Where nothing moves, there is no start to wait for.
  await tab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await tab.run("say('Dinner is ready')")
  assert.equal((await tab.run('at(0)'))[0], '0')
  await tab.run('say(null)')
  assert.equal((await tab.run('at(0)'))[0], '1')
  // Then three of them stand still, with the garland, and no foil hangs in the air.
  assert.deepEqual(await tab.run(`['.burst', '.garland', '.bit'].map(what => [...document.querySelectorAll('#theme>' + what)].filter(node => node.getClientRects().length).length)`), [3, 5, 0])
  assert.equal(await tab.run("document.getAnimations().filter(a => a.playState === 'running').length"), 0)
})

test('how long ago a photo is from, by today in Guam, never more exactly than it is known', () => {
  const noon = Date.UTC(2026, 11, 25, 2) // December 25, 2026
  const at = (text, now = noon) => move.takenLines(text, now)?.join(' / ') ?? null
  for (const [text, lines] of [
    ['2026-12-25', 'December 25, 2026 / Today'], ['2026-12-24', 'December 24, 2026 / Yesterday'],
    ['2026-12-22', 'December 22, 2026 / 3 days ago'], ['2026-12-19', 'December 19, 2026 / 6 days ago'],
    ['2026-12-18', 'December 18, 2026 / 1 week ago'], ['2026-12-11', 'December 11, 2026 / 2 weeks ago'],
    ['2026-11-26', 'November 26, 2026 / 4 weeks ago'], ['2026-11-25', 'November 25, 2026 / 1 month ago'],
    ['2026-07-04', 'July 4, 2026 / 5 months ago'], ['2025-12-26', 'December 26, 2025 / 11 months ago'],
    ['2025-12-25', 'December 25, 2025 / 1 year ago today'], ['2025-12-24', 'December 24, 2025 / 1 year ago'],
    ['2019-12-25', 'December 25, 2019 / 7 years ago today'], ['2019-06-14', 'June 14, 2019 / 7 years ago'],
    ['1900-01-01', 'January 1, 1900 / 126 years ago'],
    ['2026-12', 'December 2026 / This month'], ['2026-11', 'November 2026 / Last month'], ['2026-07', 'July 2026 / 5 months ago'],
    ['2026-01', 'January 2026 / 11 months ago'], ['2025-12', 'December 2025 / 1 year ago'], ['2019-06', 'June 2019 / 7 years ago'],
    ['2026', '2026 / This year'], ['2025', '2025 / Last year'], ['1994', '1994 / 32 years ago'],
    ['2026-12-26', null], ['2027-01', null], ['2027', null], ['1899', null], ['2026-02-29', null], ['2026-00', null], ['2026-1-1', null],
    ['2019-06-14T15:42', null], ['', null], [undefined, null], [2019, null], [{}, null]
  ]) assert.equal(at(text), lines, String(text))
  // Midnight is Guam's: 14:00 UTC.
  assert.equal(at('2026-12-25', Date.UTC(2026, 11, 25, 13, 59)), 'December 25, 2026 / Today')
  assert.equal(at('2026-12-25', Date.UTC(2026, 11, 25, 14)), 'December 25, 2026 / Yesterday')
  assert.equal(at('2026-01', Date.UTC(2026, 1, 2)), 'January 2026 / Last month')
  assert.equal(at('2025-12', Date.UTC(2026, 0, 2)), 'December 2025 / Last month')
  assert.equal(at('2024-02-29', Date.UTC(2028, 1, 29, 2)), 'February 29, 2024 / 4 years ago today')
  assert.equal(at('2019-06-14', NaN), null)
})

test('how long ago a photo was on, in words without a clock time', () => {
  const minute = 60000, hour = 60 * minute
  const at = (ms, guamHour = 15) => move.playedAgo(ms, Date.UTC(2026, 5, 10, guamHour - 10))
  for (const none of [null, undefined, NaN, -1, 'x', Infinity]) assert.equal(at(none), 'Earlier')
  assert.deepEqual([0, 59999, minute, 2 * minute, 59 * minute, hour, 2 * hour].map(ms => at(ms)),
    ['Just now', 'Just now', 'A minute ago', '2 minutes ago', '59 minutes ago', 'An hour ago', '2 hours ago'])
  assert.deepEqual([at(5 * hour), at(3 * hour, 17), at(5 * hour, 11), at(9 * hour, 20)],
    ['This morning', '3 hours ago', '5 hours ago', 'This morning'])
  assert.deepEqual([at(20 * hour), at(3 * hour, 1), at(50 * hour)], ['Yesterday', 'Yesterday', '2 days ago'])
})
