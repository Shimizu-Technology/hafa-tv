import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { choiceTrial } from './choice.mjs'
import { handler } from './proof.mjs'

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
  assert.match(await call('/',null,{method:'GET'}),/proof\.cjs/)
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
  assert.equal(reports.length,0)
  assert.equal(JSON.parse(await call('/begin')).id.length,43)
  assert.equal(JSON.parse(await call('/event',focus)).state,'comparing')
  assert.equal(reports.length,1)
  assert.equal(trial.comparison(),viewer.match)
})
