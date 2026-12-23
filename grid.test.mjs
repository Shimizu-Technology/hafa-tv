import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { createHash, createPublicKey, verify, webcrypto } from 'node:crypto'

const home = readFileSync(new URL('./home.cjs', import.meta.url), 'utf8')
const client = readFileSync(new URL('./grid.cjs', import.meta.url), 'utf8')
const names = ['Jellyfin', 'YouTube', 'Disney+', 'Netflix', 'Hulu', 'Spotify', 'Peacock']
const origin = 'https://simulation.invalid'
const id = 'synthetic-attempt'

function browser({setup = () => {}, secure = true, approve = true, delay = '', result = 'simulated', photoKey = null, backdrop = null} = {}) {
  const tiles = names.map(name => ({ name, enabled: true, reason: '' }))
  setup(tiles)
  const handlers = {}, timers = new Map(), events = [], paths = [], errors = [], sent = []
  const elements = { clock:{}, status:{}, check:{}, 'proof-trial':{} }
  let time = 0, sequence = 0, challenge = 'step0', key, release, comparison
  const on = (name, fn, capture) => {
    const listeners = handlers[name] ||= []
    if (capture) listeners.unshift(fn)
    else listeners.push(fn)
  }
  const document = {
    hidden: false, addEventListener: on, getElementById: id => elements[id],
    querySelectorAll: () => buttons
  }
  const buttons = names.map((name,i) => ({
    textContent: name,
    setAttribute(k,v) { this[k] = v },
    addEventListener(k,fn) { this[k + 'Listener'] = fn },
    focus() {
      document.activeElement = this
      this.onfocus()
      this.focusListener?.()
    }
  }))
  function emit(type, props = {}) {
    let stopped = false, prevented = false
    const event = { ...props, preventDefault(){ prevented = true }, stopImmediatePropagation(){ stopped = true } }
    for (const fn of handlers[type] || []) {
      fn(event)
      if (stopped) break
    }
    return prevented
  }
  async function fetch(path, options) {
    paths.push(path)
    try {
      assert.equal(options.method,'POST')
      assert.equal(options.credentials,'omit')
      assert.equal(options.redirect,'error')
      const body = JSON.parse(options.body)
      sent.push(options.headers['X-Hafa-Photos'] ?? null)
      let reply
      if (path === '/begin') {
        assert.equal(body,null)
        reply = { id, challenge, tiles }
      } else {
        assert.equal(path,'/event')
        const [event,pub,sig] = body
        if (event === 'focus') {
          assert(!key)
          key = createPublicKey({key:Buffer.from(pub,'base64'), format:'der', type:'spki'})
          comparison = createHash('sha256').update(JSON.stringify([origin,id,pub])).digest('hex')
            .slice(0,12).match(/..../g).join(' ')
        } else assert.equal(pub,null)
        const message = Buffer.from(JSON.stringify([origin,id,challenge,event]))
        assert(verify('sha256', message, {key,dsaEncoding:'ieee-p1363'}, Buffer.from(sig,'base64')))
        events.push(event)
        challenge = 'step' + events.length
        reply = names.includes(event) ? {state:result} : {
          state: event === 'focus' || !approve ? 'comparing' : 'active', challenge
        }
        if (event === delay) await new Promise(resolve => { release = resolve })
      }
      const offered = photoKey && reply?.state === 'active' ? photoKey : null
      return {ok:true, headers:{get:name => name === 'X-Hafa-Photos' ? offered :
        name === 'X-Hafa-Photo-Count' && offered ? '3' : null}, json:async () => reply}
    } catch (error) { errors.push(error); throw error }
  }
  const context = {
    window:{isSecureContext:secure,crypto:webcrypto,addEventListener:on, ...(backdrop ? {hafaBackdrop:backdrop} : {})},
    document, location:{origin}, btoa, TextEncoder, fetch, performance:{now:() => time},
    setTimeout(fn,ms) { timers.set(++sequence,{fn,at:time+ms}); return sequence },
    clearTimeout(n) { timers.delete(n) }, setInterval(){}
  }
  runInNewContext(home,context)
  runInNewContext(client,context)
  function advance(ms) {
    time += ms
    for (const [n,timer] of [...timers]) {
      if (timer.at <= time && timers.delete(n)) timer.fn()
    }
  }
  async function until(done) {
    const end = Date.now() + 3000
    while (!done()) {
      if (errors.length) throw errors[0]
      assert(Date.now()<end, 'browser condition timed out')
      await new Promise(resolve => setImmediate(resolve))
    }
  }
  const status = () => elements.status.textContent
  const press = key => { emit('keydown',{key}); emit('keyup',{key}) }
  async function activate() {
    await until(() => events.length && [...timers.values()].some(t=>t.at === 500))
    assert.equal(status(),'Match on Mac: '+comparison)
    assert.equal(buttons[0]['aria-disabled'],'true')
    press('ArrowRight')
    press('Enter')
    assert.equal(document.activeElement, buttons[0])
    assert.deepEqual(events,['focus'])
    advance(500)
    await until(()=>elements.check.textContent.includes('Test only'))
  }
  async function heartbeat(ms) {
    advance(ms)
    await until(()=>[...timers.values()].some(t=>t.at === time + ms))
  }
  return { events, paths, sent, activate, status, press, emit, buttons, document, advance, until, heartbeat,
    release:()=>release(), jump:ms=>{time+=ms} }
}

test('each enabled choice signs exactly its fixed name and one challenge', async () => {
  for (const [i,name] of names.entries()) {
    const b = browser()
    await b.activate()
    for (let j=0;j<i;j++) b.press('ArrowRight')
    assert.equal(b.document.activeElement,b.buttons[i])
    assert.equal(b.buttons[i]['aria-disabled'],'false')
    b.emit('keydown',{keyCode:13})
    b.emit('keydown',{keyCode:13,repeat:true})
    b.press('ArrowLeft')
    b.buttons[0].onclick()
    b.press('Enter')
    assert.equal(b.document.activeElement,b.buttons[i])
    await b.until(()=>b.status().includes('choice verified'))
    assert(b.status().includes(name))
    assert(b.buttons.every(btn=>btn['aria-disabled']==='true'))
    b.advance(20000)
    assert.deepEqual(b.events,['focus','pulse',name])
  }
})

test('disabled tiles explain themselves and allow movement without signing a choice', async () => {
  const b = browser({setup:tiles=>{tiles[1]={name:'YouTube',enabled:false,reason:'Unavailable. Try another tile.'}}})
  await b.activate()
  b.press('ArrowRight')
  b.press('Enter')
  assert.equal(b.status(),'Unavailable. Try another tile.')
  assert.equal(b.document.activeElement,b.buttons[1])
  assert.equal(b.buttons[1]['aria-disabled'],'true')
  assert.deepEqual(b.events,['focus','pulse'])
  b.press('ArrowRight')
  b.press('Enter')
  await b.until(()=>b.status().includes('choice verified'))
  assert.deepEqual(b.events,['focus','pulse','Disney+'])
})

test('in-flight movement sends the pending choice once with the next challenge', async () => {
  const b = browser({delay:'move'})
  await b.activate()
  for (let j=0;j<3;j++) b.press('ArrowLeft')
  b.advance(2000)
  await b.until(()=>b.events.includes('move'))
  b.press('Enter')
  b.press('ArrowRight')
  b.press('Enter')
  assert.deepEqual(b.events,['focus','pulse','move'])
  b.release()
  await b.until(()=>b.status().includes('choice verified'))
  assert.deepEqual(b.events,['focus','pulse','move','Hulu'])
})

test('wrong order, extra fields, missing tiles and invalid enablement fail closed', async () => {
  for (const setup of [a=>a.reverse(),a=>a.pop(),a=>{a[0].enabled='true'},a=>{a[1].url='invalid'}]) {
    const b = browser({setup})
    await b.until(()=>b.status().includes('unconfirmed'))
    b.press('Enter')
    assert.deepEqual(b.paths,['/begin'])
    assert(b.buttons.every(btn=>btn['aria-disabled']==='true'))
  }
  assert.deepEqual(browser({secure:false}).paths,[])
})

test('page exit, hidden page, watchdog and suspended timers prevent later choices', async () => {
  for (const exit of [
    b=>b.emit('pagehide'), b=>{b.document.hidden=true;b.emit('visibilitychange')},
    b=>b.advance(9000), b=>b.jump(9000)
  ]) {
    const b = browser()
    await b.activate()
    exit(b)
    b.document.hidden=false
    b.press('Enter')
    b.advance(10000)
    assert.match(b.status(),/Press Home/)
    assert.deepEqual(b.events,['focus','pulse'])
  }
})

test('a late success or unexpected result cannot verify a choice', async () => {
  for (const delay of ['', 'Jellyfin']) {
    const b = browser({delay,result:delay?'simulated':'active'})
    await b.activate()
    b.press('Enter')
    await b.until(()=>b.events.includes('Jellyfin'))
    if (delay) {
      b.advance(9000)
      b.release()
      await new Promise(resolve=>setImmediate(resolve))
    }
    await b.until(()=>b.status().includes('choice unconfirmed'))
    assert.deepEqual(b.events,['focus','pulse','Jellyfin'])
  }
})

test('comparison expires locally at ten seconds even with a responding host', async () => {
  const b = browser({approve:false})
  await b.until(()=>b.events.length === 1)
  for (let i=0;i<19;i++) await b.heartbeat(500)
  assert.match(b.status(),/Match on Mac/)
  b.advance(500)
  b.press('Enter')
  assert.match(b.status(),/expired/)
  assert(b.events.every(event=>event==='focus'||event==='pulse'))
})

test('heartbeats cannot extend idle expiry and movement cannot extend absolute expiry', async () => {
  for (const moving of [false,true]) {
    const b = browser()
    await b.activate()
    const limit = moving ? 900000 : 300000
    for (let time=2500;time<limit;time+=2000) {
      if (moving) b.press('ArrowRight')
      await b.heartbeat(2000)
    }
    b.advance(1499)
    assert.match(b.status(),/Press OK/)
    b.advance(1)
    b.press('Enter')
    assert.match(b.status(),/expired/)
    assert(b.events.every(event=>!names.includes(event)))
  }
})

test('the grid passes its photo key to the backdrop, returns it on later requests and ends the backdrop', async () => {
  const keys = [], ends = []
  const backdrop = { key: (k, count) => keys.push([k, count]), end: () => ends.push(true) }
  const photoKey = 'c'.repeat(32)
  const b = browser({ photoKey, backdrop })
  await b.activate()
  assert.deepEqual(keys, [[photoKey, 3]], 'only the active reply hands over a key and current count')
  assert.deepEqual(b.sent.slice(0, 2), [null, null], 'enrollment and focus carry no key')
  await b.heartbeat(2000)
  assert.equal(b.sent.at(-1), photoKey, 'later requests present the key')
  assert.deepEqual(ends, [])
  b.document.hidden = true
  b.advance(2000)
  await b.until(() => ends.length === 1)
  assert.match(b.status(), /expired|unconfirmed|ended/i)

  // A malformed key is ignored.
  const odd = []
  const c = browser({ photoKey: 'not-a-key', backdrop: { key: k => odd.push(k), end() {} } })
  await c.activate()
  assert.deepEqual(odd, [])
})
