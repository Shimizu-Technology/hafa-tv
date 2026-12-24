import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { webcrypto } from 'node:crypto'

import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { choiceTrial } from './choice.mjs'
import { handler, supervise } from './proof.mjs'

const tv = '192.0.2.1'
const host = 'trial.invalid:8754'
const origin = 'https://' + host
const keys = () => generateKeyPairSync('ec', {namedCurve:'prime256v1'})
function page(trial, {privateKey, publicKey} = keys()) {
  const pub = publicKey.export({format:'der', type:'spki'}).toString('base64')
  const {id, challenge} = trial.begin()
  let next = challenge
  function packet(event) {
    const body = Buffer.from(JSON.stringify([origin,id,next,event]))
    const sig = sign('sha256',body,{key:privateKey,dsaEncoding:'ieee-p1363'})
    return [event, event === 'focus' ? pub : null, sig.toString('base64')]
  }
  return {
    packet,
    match: createHash('sha256').update(JSON.stringify([origin,id,pub])).digest('hex').slice(0,12),
    send(event) {
      const reply = trial.submit(packet(event))
      if (reply) next = reply.challenge
      return reply?.state
    }
  }
}
function setup() {
  let t = 0
  const trial = choiceTrial(origin, () => t)
  const viewer = page(trial)
  assert.equal(viewer.send('focus'),'comparing')
  assert.equal(trial.comparison(),viewer.match)
  return {trial, viewer, at(n){ t=n }}
}

test('one matching screen, local approval, one simulated choice', () => {
  const {trial,viewer} = setup()
  assert.equal(viewer.send('move'),undefined)
  assert.equal(viewer.send('Jellyfin'),undefined)
  assert.equal(viewer.send('focus'),undefined)
  assert.equal(trial.confirm(viewer.match),true)
  for (const action of ['Netflix','confirm','start','stop','forget','acknowledge','https://trial.invalid', {url:'Jellyfin'}]) {
    assert.equal(viewer.send(action),undefined)
  }
  const choice = viewer.packet('Jellyfin')
  assert.equal(trial.submit([...choice,'extra']),null)
  assert.deepEqual(trial.submit(choice),{state:'simulated'})
  assert.equal(trial.submit(choice),null)
  assert.equal(trial.begin(),null)
})

test('invalid signature, stale readiness, another page, modified content and replay fail', () => {
  const trial = choiceTrial(origin)
  const viewer = page(trial), stranger = page(trial)
  const focus = viewer.packet('focus')
  assert.equal(trial.submit([focus[0],focus[1],stranger.packet('focus')[2]]),null)
  assert.equal(viewer.send('focus'),'comparing')
  assert.equal(trial.submit(focus),null)
  assert.equal(choiceTrial(origin).submit(focus),null)
  assert.equal(stranger.send('focus'),undefined)
  assert(trial.confirm(viewer.match))
  const move = viewer.packet('move')
  assert.equal(trial.submit(['Jellyfin',null,move[2]]),null)
  assert.equal(trial.submit(move).state,'active')
  assert.equal(trial.submit(move),null)
  trial.stop()
  assert.equal(trial.live(),false)
})

test('mismatch and readiness deadline permanently close the attempt', () => {
  for (const late of [false,true]) {
    const {trial,viewer,at}=setup()
    if (late) { at(8000); viewer.send('pulse'); at(10000) }
    assert.equal(trial.confirm(late ? viewer.match : 'wrong'),false)
    assert.equal(trial.confirm(viewer.match),false)
    assert.equal(viewer.send('Jellyfin'),undefined)
  }
})

test('lost contact, idle and absolute deadlines are independent', () => {
  for (const [limit,event] of [[9000,null],[300000,'pulse'],[900000,'move']]) {
    const {trial,viewer,at}=setup()
    assert(trial.confirm(viewer.match))
    if (event) for (let n=8000;n<limit;n+=8000) {
      at(n)
      assert.equal(viewer.send(event),'active')
    }
    at(limit)
    assert.equal(viewer.send('Jellyfin'),undefined)
  }
})

test('HTTPS boundary allows only the fixed page, enrollment and signed events',async()=>{
  const trial=choiceTrial(origin)
  const reports=[]
  const serve=handler(host,tv,trial,line=>reports.push(line))
  async function call(url, body=null, options={}) {
    const req={url,method:options.method??'POST',socket:{remoteAddress:tv,encrypted:true,...options.socket},
      headers:{host,origin,'content-type':'application/json',...options.headers},
      async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(body))}}
    let result,code=200
    await serve(req,{setHeader(){},writeHead(n){code=n},end(msg){result=msg}})
    return code===200 ? result : null
  }
  assert.equal(await call('/',null,{method:'GET',headers:{host:'other.invalid'}}),null)
  assert.equal(await call('/proof.cjs',null,{method:'GET',socket:{remoteAddress:'192.0.2.2'}}),null)
  assert.deepEqual(reports,[])
  for (let i=0;i<2;i++) {
    assert.match(await call('/',null,{method:'GET'}),/proof\.cjs/)
    await call('/proof.cjs',null,{method:'GET'})
  }
  assert.equal(trial.comparison(),null)
  for (const url of ['/start','/forget','/confirm','/stop','/relaunch','/acknowledge','/event?tile=Jellyfin','/pair']) {
    assert.equal(await call(url),null)
  }
  const viewer=page(trial)
  const focus=viewer.packet('focus')
  for (const options of [{socket:{encrypted:false}},{socket:{remoteAddress:'192.0.2.2'}},
    {headers:{origin:'https://other.invalid'}},{headers:{host:'other.invalid'}},
    {headers:{origin:null}},{headers:{'content-type':'text/plain'}}]) {
    assert.equal(await call('/event',focus,options),null)
  }
  assert.equal(await call('/event','x'.repeat(513)),null)
  assert.deepEqual(reports,['Rehearsal page requested','Signing script requested'])
  assert.equal(JSON.parse(await call('/begin')).id.length,43)
  assert.equal(JSON.parse(await call('/event',focus)).state,'comparing')
  assert.equal(reports[2],'Enrollment started')
  assert.equal(reports.length,4)
  assert.equal(trial.comparison(),viewer.match)
})

function operator() {
  const terminal = new EventEmitter()
  terminal.close = () => terminal.emit('close')
  let stops=0, time=0, poll
  const session = supervise(terminal, origin, () => stops++, () => time, (fn, ms) => {
    assert.equal(ms, 200)
    poll=fn
  })
  return {session, line: value => terminal.emit('line',value),
    tick: t => { time=t; poll() }, stops: () => stops}
}

test('terminal only arms once and expiry shuts down once', () => {
  for (const input of ['match','start','invalid',null]) {
    const op=operator()
    assert.equal(op.session.begin(),undefined)
    op.line('start')
    assert(op.session.begin())
    if (input) op.line(input)
    else { op.tick(9999); assert.equal(op.stops(),0); op.tick(10000) }
    op.line('start')
    op.session.stop()
    assert.equal(op.stops(),1)
    assert.equal(op.session.begin(),null)
  }
})

test('browser signs key-only arrow activity and the handler reports a single held OK', async () => {
  const op=operator()
  const events=[], reports=[], timers=[], handlers={}
  const button={setAttribute(){},addEventListener(){}}
  const status={}
  const serve=handler(host,tv,op.session,line=>reports.push(line))
  async function fetch(url,{body}) {
    const packet=JSON.parse(body)
    if (url==='/event') events.push(packet[0])
    let ok=true, reply
    await serve({method:'POST',url,headers:{origin,host,'content-type':'application/json'},
      socket:{remoteAddress:tv,encrypted:true},
      async *[Symbol.asyncIterator](){yield Buffer.from(body)}},
      {setHeader(){},writeHead(){ok=false},end(b){reply=b}})
    return {ok,json:()=>JSON.parse(reply)}
  }
  assert.equal((await fetch('/begin',{body:'null'})).ok,false)
  op.line('start')
  assert.equal((await fetch('/begin',{body:'{}'})).ok,false)
  runInNewContext(readFileSync(new URL('./proof.cjs',import.meta.url),'utf8'),{
    fetch, btoa, TextEncoder, location:{origin},
    window:{isSecureContext:true,crypto:webcrypto,addEventListener(){}},
    document:{activeElement:button,querySelectorAll:()=>[button],
      getElementById:id=>id==='status'?status:{},addEventListener:(k,f)=>{handlers[k]=f}},
    setTimeout(fn,ms){if(ms<9000) timers.push(fn)}, clearTimeout(){}
  })
  async function until(done) {
    const deadline=Date.now()+3000
    while(!done() && Date.now()<deadline) await new Promise(resolve=>setImmediate(resolve))
    assert(done())
  }
  await until(()=>timers.length===1)
  assert.deepEqual(reports.slice(0,1),['Enrollment started'])
  assert(reports[1].includes(status.textContent.split(': ')[1]))
  op.line('match')
  timers.shift()()
  await until(()=>timers.length===1)
  handlers.keydown({key:'ArrowRight',keyCode:0})
  timers.shift()()
  await until(()=>timers.length===1)
  const enter={key:'Enter',preventDefault(){},stopImmediatePropagation(){}}
  handlers.keydown(enter)
  handlers.keydown({...enter,repeat:true})
  await until(()=>status.textContent.includes('choice verified'))
  assert.deepEqual(events,['focus','pulse','move','Jellyfin'])
  assert.equal(reports.length,3)
  assert.match(reports[2],/Choice verified/)
  op.tick(200)
  assert.equal(op.stops(),1)
})

test('signals validation rejects reserved names, active choices, and invalid entries at creation', () => {
  for (const bad of ['focus', 'pulse', 'move', 'Jellyfin', '', null, 42]) {
    assert.throws(() => choiceTrial(origin, () => 0, ['Jellyfin'], false, [bad]))
  }
  assert.throws(() => choiceTrial(origin, () => 0, [], true, ['Vizio Home']))
  assert.throws(() => choiceTrial(origin, () => 0, [], true, 'End game'))
  // A disabled app name not in enabled is not in choices, and custom names like 'End game' / 'Games' succeed.
  assert.ok(choiceTrial(origin, () => 0, [], true, ['End game']))
  assert.ok(choiceTrial(origin, () => 0, ['Jellyfin'], true, ['Games']))
})

test('signals work like move when active and are refused before active, with bad signature, replayed, unknown, or after stop', () => {
  let t = 0
  const trial = choiceTrial(origin, () => t, ['Jellyfin'], false, ['End game', 'Games'])
  const viewer = page(trial)
  const stranger = page(choiceTrial(origin))

  // Refused in waiting state (before focus).
  assert.equal(viewer.send('End game'), undefined)

  // Focus moves to comparing; signal still refused before active.
  assert.equal(viewer.send('focus'), 'comparing')
  assert.equal(viewer.send('End game'), undefined)
  assert.equal(viewer.send('Games'), undefined)

  // Confirm moves to active.
  assert.equal(trial.confirm(viewer.match), true)

  // Unknown signal is refused.
  assert.equal(viewer.send('Other'), undefined)

  // Bad signature or non-null publicKey on signal is refused without rotating challenge.
  const validSignal = viewer.packet('End game')
  assert.equal(trial.submit(['End game', null, stranger.packet('focus')[2]]), null)
  assert.equal(trial.submit(['End game', stranger.packet('focus')[1], validSignal[2]]), null)
  // Valid signal succeeds, stays active, rotates challenge, and refreshes input idle window.
  t = 8000
  const firstReply = trial.submit(validSignal)
  assert.equal(firstReply?.state, 'active')
  assert.ok(typeof firstReply.challenge === 'string' && firstReply.challenge.length > 0)

  // Replaying the same signed signal packet is refused.
  assert.equal(trial.submit(validSignal), null)

  // Session stays active and accepts further signals and pulses past the 5-minute idle limit because signals refresh input.
  const nextViewer = (() => {
    const k = keys()
    let t2 = 0
    const tr = choiceTrial(origin, () => t2, [], false, ['End game'])
    const v = page(tr, k)
    assert.equal(v.send('focus'), 'comparing')
    assert.equal(tr.confirm(v.match), true)
    for (let step = 8000; step <= 320000; step += 8000) {
      t2 = step
      assert.equal(v.send('End game'), 'active')
    }
    assert.equal(v.send('pulse'), 'active')
    tr.stop()
    assert.equal(v.send('End game'), undefined)
    return true
  })()
  assert.equal(nextViewer, true)

  // After stop(), signals are refused.
  trial.stop()
  assert.equal(trial.live(), false)
  assert.equal(trial.submit(validSignal), null)
})
