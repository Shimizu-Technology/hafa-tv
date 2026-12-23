import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import move from './home.cjs'
import { screen } from './screen.mjs'

const html = readFileSync(new URL('./home.html', import.meta.url), 'utf8')
const names = [...html.matchAll(/<button [^>]*>([^<]+)<span class="art"/g)].map(m => m[1])
const js = readFileSync(new URL('./home.cjs', import.meta.url), 'utf8')

test('all seven favorites wrap in one row with each app within three presses', () => {
  assert.deepEqual(names, ['Jellyfin','YouTube','Disney+','Netflix','Hulu','Spotify','Peacock'])
  assert.deepEqual(names.map((_,i) => [37,38,39,40].map(key => move(i,key))), [
    [6,0,1,0],[0,1,2,1],[1,2,3,2],[2,3,4,3],[3,4,5,4],[4,5,6,5],[5,6,0,6]
  ])
  const seen = new Set([0])
  for (let step = 0; step < 3; step++) {
    for (const i of [...seen]) for (const k of [37,39]) seen.add(move(i,k))
  }
  assert.deepEqual([...seen].sort(), [0,1,2,3,4,5,6])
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
  assert.equal(ui.active(),6)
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
