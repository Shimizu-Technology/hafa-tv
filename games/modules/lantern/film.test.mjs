// Optional picture review and film exporter. It drives the production scene on a fixed 60 Hz clock.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { openBrowser } from '../../test-browser.mjs'
import { createIntent } from '../../camera/intent.mjs'
import { race } from './replay.test.mjs'
import { show } from './run.mjs'
import { pieceOf } from './sound/piece.mjs'

const out = process.env.LANTERN_FILM
const enabled = process.env.LANTERN_RENDER === '1' || out
const target = process.env.LANTERN_STYLE ?? 'ordinary'
const cut = process.env.LANTERN_EXCERPTS === '1'
const master = process.env.LANTERN_MASTER === '1'
const clipAt = process.env.LANTERN_CLIP_AT === undefined ? null : Number(process.env.LANTERN_CLIP_AT)
const tier = process.env.LANTERN_TIER ?? 'standard'
const start = Math.round(Number(process.env.LANTERN_SEED ?? '17'))
const fps = cut ? 24 : 60
const width = master ? 1920 : 1280, height = master ? 1080 : 720

function claim(pid, reason) {
  if (process.env.LANTERN_LIFECYCLE) execFileSync('dev-lifecycle', [
    'claim', 'process', String(pid), '--session', process.env.LANTERN_LIFECYCLE, '--reason', reason,
  ])
}

function reviewPosture(action, at) {
  if (process.env.LANTERN_IMPACT_TAKE === '1') {
    return at > 14600 && at < 21650 ? { ...action, side: 0 } : action
  }
  if (process.env.LANTERN_HIGH_FORK) {
    const entry = process.env.LANTERN_HIGH_FORK === '2' ? 48500 : 16400
    return at > entry - 1800 && at < entry + 180 ? { ...action, side: 0.8 } : action
  }
  const beingReviewed = [[3800, 'jump', -740], [9450, 'duck', -1100], [27000, 'duck', -90], [33500, 'jump', -150]]
    .find(([contact]) => Math.abs(at - contact) <= 1200)
  if (!beingReviewed) return action
  const [contact, move, lead] = beingReviewed
  const duration = move === 'duck' ? 170 : 155
  return { side: 0, jump: 0, duck: 0, [move]: Number(at >= contact + lead && at < contact + lead + duration) }
}

function frames(profile, strategy = 'natural', seed = start, people = 1, pace = 'standard') {
  const pictures = []
  const sees = Array.from({ length: people }, createIntent)
  const replay = race({ profile, strategy, seed, people, tier: pace,
    posture: process.env.LANTERN_TIMING === '1' || process.env.LANTERN_HIGH_FORK || process.env.LANTERN_IMPACT_TAKE === '1' ? reviewPosture : undefined, sample(round, poses, at) {
    const draw = show(round)
    const codes = poses.map((pose, i) => !pose?.here ? sees[i](null, at) : sees[i]({ ...pose, jump: pose.jumped, sign: 0 }, pose.seenAt))
    pictures.push([draw, codes, Math.round(at), poses[0]?.here ? Math.round(at - poses[0].seenAt) : 0])
  } })
  return { pictures, result: replay.results }
}

const BROWSER = `(() => {
  const mounted = document.createElement('div');
  mounted.className = 'game-lantern';
  mounted.style.cssText = 'position:absolute;top:0;right:0;bottom:0;left:0';
  const style = document.createElement('style');
  style.textContent = ${JSON.stringify(readFileSync(new URL('screen.css', import.meta.url), 'utf8'))};
  document.head.appendChild(style);
  document.body.appendChild(mounted);
  const capture = document.createElement('canvas');
  capture.width = ${width}; capture.height = ${height};
  const output = capture.getContext('2d', { alpha: false });
  let notes = [], when = 0, run, lastAt=-1, ending=false, audioStart = 0;
  window.prepare = (quality, people, pace) => {
    if (run) run.close();
    notes = []; ending=false; lastAt=-1;
    run = HafaLanternScene.create(mounted, { quality, sound(name, level) { notes.push([when, name, level || 1]); } });
    run.view({ step: 'play', stageNumber: 1, courseLength: 907, people, pace });
    return run.isReady();
  };
  window.batch = (items, captureVideo, jpegQuality) => items.map(item => {
    const [from,to,time,blend,codes,age,now,result] = item;
    when = now - audioStart;
    if (result && !ending) {
      ending = true;
      run.view({step:'rest',stageNumber:2,people:result.length,result:{ runners:result }});
    }
    if (time !== lastAt && codes.some(Boolean)) run.intent(codes, now, codes.map(()=>age));
    lastAt = time;
    run.draw({ from,to,mix:blend,newest:to,ms:from[3] + blend * (to[3] - from[3]),at:now,isStill:false });
    if (!captureVideo) return '';
    run.copy(output);
    return capture.toDataURL('image/jpeg', jpegQuality).split(',')[1];
  });
  window.beginClip = ms => { notes = []; audioStart = ms; };
  window.snapshot = () => {
    run.copy(output);
    return capture.toDataURL('image/png').split(',')[1];
  }
  window.restart = (people) => {
    notes = []; ending=false; lastAt=-1;
    run.view({ step:'play', stageNumber:3, courseLength:907, people });
  };
  window.summary = () => ({ notes, counts:run.metrics() });
  window.wave = async ms => {
    const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const sampleRate = 48000;
    const offline = new Ctx(2, Math.ceil((ms + 240) * sampleRate / 1000), sampleRate);
    const audio = HafaLanternAudio.synth(offline, offline.destination);
    notes.forEach(([time,name,level])=>audio(name, Math.max(0,time/1000),level));
    const rendered = await offline.startRendering();
    const left = rendered.getChannelData(0), right = rendered.getChannelData(1);
    const wave = new ArrayBuffer(44+left.length*4), v = new DataView(wave);
    const str = (offset, value) => { for (let i=0;i<value.length;i++) v.setUint8(offset+i,value.charCodeAt(i)); };
    str(0,'RIFF'); v.setUint32(4,wave.byteLength-8,true); str(8,'WAVE'); str(12,'fmt ');
    v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,2,true);
    v.setUint32(24,sampleRate,true); v.setUint32(28,4*sampleRate,true);
    v.setUint16(32,4,true); v.setUint16(34,16,true); str(36,'data'); v.setUint32(40,4*left.length,true);
    for(let i=0;i<left.length;i++) {
      v.setInt16(44+4*i,Math.max(-32767,Math.min(32767,left[i]*32767)),true);
      v.setInt16(46+4*i,Math.max(-32767,Math.min(32767,right[i]*32767)),true);
    }
    const bytes = new Uint8Array(wave);
    let chunks = [];
    for(let i=0;i<bytes.length;i+=8192) chunks.push(String.fromCharCode(...bytes.subarray(i,i+8192)));
    return btoa(chunks.join(''));
  };
})()`

// An empty page, and the recordings beside it: without them the film would be silent.
async function serveRecordings(t) {
  const files = ['effects', ...pieceOf().files]
  const server = createServer((request, response) => {
    if (request.url === '/') return response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>')
    const name = files.find(one => request.url === `/${one}.m4a`)
    if (!name) return response.writeHead(404).end()
    response.writeHead(200, { 'content-type': 'audio/mp4' }).end(readFileSync(new URL(`sound/${name}.m4a`, import.meta.url)))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  return { files, url: `http://127.0.0.1:${server.address().port}/` }
}

function runFfmpeg(args) {
  const ff = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['pipe', 'ignore', 'pipe'] })
  let errors = ''
  ff.stderr.on('data', b => { errors += b })
  ff.stdin.on('error', () => {})
  const done = once(ff, 'close').then(([code]) => {
    if (code !== 0) throw new Error(errors || 'ffmpeg exited ' + code)
  })
  done.catch(() => {})
  return { ff, done }
}

function item(replay, ms, now, finished = true) {
  const num = ms * 30 / 1000
  const last = replay.pictures.length - 1
  const i = Math.max(0, Math.min(last, Math.floor(num)))
  const a = replay.pictures[i]
  const b = replay.pictures[Math.min(i + 1, last)]
  return [[...a[0], a[2]], [...b[0], b[2]], a[2], num - Math.floor(num), a[1], a[3], now,
    finished && num > last + 1 ? replay.result : null]
}

test('Lantern Run draws the production scene in a complete course or selected review moments', { skip: !enabled, timeout: 600_000 }, async t => {
  claim(process.pid, 'Lantern Run WebGL film harness')
  const gpu = process.env.LANTERN_NATIVE_FILM === '1'
  const args = gpu ? (process.platform === 'darwin' ? ['--use-angle=metal'] : [])
    : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader']
  const browser = await openBrowser(t, { gpu, args })
  assert.ok(browser, 'headless Chromium required for film')
  claim(browser.pid, 'Lantern Run WebGL Chromium')
  const { files, url } = await serveRecordings(t), page = await browser.page({ width, height, url })
  for (const file of ['mesh.js','music.js','audio.js','world.js','scene.js']) await page.run(readFileSync(new URL(file, import.meta.url), 'utf8'))
  await page.run(BROWSER)
  const quality = Number(process.env.LANTERN_QUALITY ?? (cut ? 0 : 1))
  const people = Number(process.env.LANTERN_PEOPLE ?? 1)
  const recording = frames(target, process.env.LANTERN_STRATEGY ?? 'natural', start, people, tier)
  const last = recording.pictures[recording.pictures.length - 1][2]
  assert.equal(await page.run(`prepare(${quality},${people},${JSON.stringify(tier)})`), true, 'WebGL scene in Chromium')

  if (!out) {
    for (const ms of [3100, 17900, 39000, 54900].filter(time => time <= last)) {
      await page.run(`batch([${JSON.stringify(item(recording, ms, ms, false))}],false,0.8)`)
      const { counts } = await page.run('summary()')
      assert.equal(counts.batch[0], people)
      assert.ok(counts.batch[1] > 500 && counts.batch[1] < 24000, counts.batch[1])
    }
    return
  }

  assert.deepEqual((await page.run("HafaLanternAudio.load('/').then(bank => Object.keys(bank))")).sort(), files.sort(), 'the recordings are open')
  mkdirSync(out, { recursive: true })
  const path = join(out, `${target}-silent.mp4`)
  const windows = [2500, Math.min(17_100, last * 0.52), Math.min(34_300, last * 0.83), last - 700]
  const partLength = 3600
  const length = clipAt !== null ? Number(process.env.LANTERN_CLIP_MS ?? 5000)
    : cut ? partLength * windows.length : last + 3200
  if (clipAt !== null) {
    assert.ok(!cut && Number.isFinite(clipAt) && clipAt >= 0 && length > 0 && clipAt + length <= last + 3200)
    for (let time = 0; time < clipAt; time += 400) {
      const pictures = []
      for (let j = 0; j < 12 && time + j * 1000 / 30 < clipAt; j++) {
        const at = time + j * 1000 / 30
        pictures.push(item(recording, at, at))
      }
      await page.run(`batch(${JSON.stringify(pictures)},false,0.8)`)
    }
    await page.run(`beginClip(${clipAt})`)
  }
  const { ff, done } = runFfmpeg(['-threads', '2', '-framerate', String(fps), '-f', 'image2pipe', '-vcodec', 'mjpeg',
    '-i', 'pipe:0', '-an', '-threads', '3', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', cut ? '26' : master ? '16' : '23',
    ...(master ? [] : ['-maxrate', '1550k', '-bufsize', '1100k']), '-pix_fmt', 'yuv420p', path])
  claim(ff.pid, 'Lantern Run film encoder')
  t.after(() => { ff.stdin.destroy(); if (ff.exitCode === null) ff.kill('SIGKILL') })
  const total = Math.ceil(length * fps / 1000)
  for (let first = 0; first < total; first += 8) {
    const packets = []
    for (let index = first; index < Math.min(total, first + 8); index++) {
      const now = index * 1000 / fps
      const ms = clipAt !== null ? clipAt + now
        : cut ? Math.max(0, windows[Math.floor(now / partLength)] + now % partLength) : now
      packets.push(item(recording, ms, clipAt !== null ? ms : now))
    }
    const batch = await page.run(`batch(${JSON.stringify(packets)},true,${cut ? 0.60 : 0.76})`)
    for (const jpeg of batch) if (!ff.stdin.write(Buffer.from(jpeg, 'base64'))) {
      await Promise.race([once(ff.stdin, 'drain'), done])
    }
  }
  ff.stdin.end()
  await done
  const wav = join(out, `${target}.wav`)
  const wave = Buffer.from(await page.run(`wave(${length})`), 'base64')
  let loudest = 0
  for (let at = 44; at < wave.length; at += 2) loudest = Math.max(loudest, Math.abs(wave.readInt16LE(at)))
  assert.ok(loudest > 1_000, `the film has its sound: ${loudest}`)
  writeFileSync(wav, wave)
  const video = join(out, `${target}.mp4`)
  const mux = runFfmpeg(['-i', path, '-i', wav, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-af', 'loudnorm=I=-18:TP=-1.5:LRA=10', '-ar', '48000', '-shortest', '-movflags', '+faststart', video])
  claim(mux.ff.pid, 'Lantern Run film soundtrack mux')
  await mux.done
  const summary = await page.run('summary()')
  const gap = summary.counts.roadsideSpacing
  const posts = Array.from({ length: Math.ceil(last / 1000) }, (_, i) => {
    const first = recording.pictures[i * 30]?.[0][1] ?? 0
    const end = recording.pictures[Math.min((i + 1) * 30, recording.pictures.length - 1)][0][1]
    return 2 * (Math.floor(end / (100 * gap)) - Math.floor(first / (100 * gap)))
  })
  writeFileSync(join(out, `${target}.json`), JSON.stringify({ result: recording.result, ...summary, posts, fps, quality, tier, seed: start }, null, 2))
  rmSync(wav); rmSync(path)
})

test('a whole run on the local Chrome requestAnimationFrame clock', {
  skip: process.env.LANTERN_REALTIME !== '1', timeout: 100_000,
}, async t => {
  claim(process.pid, 'Lantern Run local frame pacing harness')
  const args = process.platform === 'darwin' ? ['--use-angle=metal'] : []
  const browser = await openBrowser(t, { gpu: true, args })
  assert.ok(browser)
  claim(browser.pid, 'Lantern Run native GPU Chromium')
  const page = await browser.page({ width, height, url: 'about:blank' })
  for (const file of ['mesh.js', 'music.js', 'audio.js', 'world.js', 'scene.js']) await page.run(readFileSync(new URL(file, import.meta.url), 'utf8'))
  await page.run(BROWSER)
  const quality = Number(process.env.LANTERN_QUALITY ?? 1)
  const run = frames('good', 'plan', 14)
  const metrics = await page.run(`(async () => {
    const rows = ${JSON.stringify(run.pictures)};
    const outcome = ${JSON.stringify(run.result)};
    if (!prepare(${quality},1)) throw new Error('WebGL 1 unavailable');
    const canvas = document.querySelector('canvas');
    const probe = canvas.getContext('webgl2') || canvas.getContext('webgl');
    const api = probe instanceof WebGL2RenderingContext ? 2 : 1;
    const debug = probe.getExtension('WEBGL_debug_renderer_info');
    const via = debug ? probe.getParameter(debug.UNMASKED_RENDERER_WEBGL) : probe.getParameter(probe.RENDERER);
    await new Promise(resolve => {
      let warm = 0;
      function frame(now) {
        if (++warm > 110) return resolve();
        const [picture, codes, time] = rows[Math.floor(rows.length * (warm - 1) / 110)];
        batch([[[...picture,time],[...picture,time],time,0,codes,0,now,null]],false,0.8);
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    });
    restart(1);
    return new Promise(resolve => {
      const overBudget = [];
      let start, prior, maxGap = 0, prevDraw = 0;
      function frame(now) {
        if (start === undefined) start = now;
        const ms = now - start;
        if (prior !== undefined) {
          const gap = now - prior;
          maxGap = Math.max(maxGap, gap);
          if (gap > 34) overBudget.push([Math.round(ms), Math.round(gap), Math.round(prevDraw)]);
        }
        prior = now;
        const beforeDraw = performance.now();
        const n = 30*ms/1000, last = rows.length - 1;
        const a=rows[Math.min(Math.floor(n),last)], b=rows[Math.min(Math.floor(n)+1,last)];
        const finished = n > last + 1;
        batch([[[...a[0],a[2]],[...b[0],b[2]],a[2],n-Math.floor(n),a[1],a[3],now,finished?outcome:null]],false,0.8);
        prevDraw = performance.now() - beforeDraw;
        if (finished) return resolve({ via, api, maxGap, overBudget, counts:summary().counts });
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    });
  })()`)
  t.diagnostic(JSON.stringify(metrics))
  if (quality === 3) assert.equal(metrics.api, 2)
  assert.ok(metrics.counts.gaps[0] > 3200, JSON.stringify(metrics))
  assert.ok(metrics.maxGap <= 34, JSON.stringify(metrics))
})
