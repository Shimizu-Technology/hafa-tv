// Optional picture review and film exporter. It drives the production scene on a fixed 60 Hz clock.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { openBrowser } from '../../test-browser.mjs'
import { createIntent } from '../../camera/intent.mjs'
import { race } from './replay.test.mjs'
import { show } from './run.mjs'

const out = process.env.LANTERN_FILM
const enabled = process.env.LANTERN_RENDER === '1' || out
const target = process.env.LANTERN_STYLE ?? 'ordinary'
const cut = process.env.LANTERN_EXCERPTS === '1'
const start = Math.round(Number(process.env.LANTERN_SEED ?? '17'))
const fps = cut ? 15 : 60

function claim(pid, reason) {
  if (process.env.LANTERN_LIFECYCLE) execFileSync('dev-lifecycle', [
    'claim', 'process', String(pid), '--session', process.env.LANTERN_LIFECYCLE, '--reason', reason,
  ])
}

function frames(profile, strategy = 'natural', seed = start, people = 1) {
  const pictures = []
  const sees = Array.from({ length: people }, createIntent)
  const replay = race({ profile, strategy, seed, people, sample(round, poses, at) {
    const draw = show(round)
    const codes = poses.map((pose, i) => !pose?.here ? sees[i](null, at) : sees[i]({ ...pose, jump: pose.jumped, sign: 0 }, pose.seenAt))
    pictures.push([draw, codes, Math.round(at), poses[0]?.here ? Math.round(at - poses[0].seenAt) : 0])
  } })
  return { pictures, result: replay.results }
}

const BROWSER = `(() => {
  const mounted = document.createElement('div');
  document.body.appendChild(mounted);
  const capture = document.createElement('canvas');
  capture.width = 1280; capture.height = 720;
  const output = capture.getContext('2d', { alpha: false });
  let notes = [], when = 0, run, lastAt=-1, ending=false;
  window.prepare = (quality, people) => {
    if (run) run.close();
    notes = []; ending=false; lastAt=-1;
    run = HafaLanternScene.create(mounted, { quality, sound(name) { notes.push([when, name]); } });
    run.view({ step: 'play', stageNumber: 1, people });
    return run.isReady();
  };
  window.batch = (items, captureVideo, jpegQuality) => items.map(item => {
    const [from,to,time,blend,codes,age,now,result] = item;
    when = now;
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
  window.snapshot = () => {
    run.copy(output);
    return capture.toDataURL('image/png').split(',')[1];
  }
  window.restart = (people) => {
    notes = []; ending=false; lastAt=-1;
    run.view({ step:'play', stageNumber:3, people });
  };
  window.summary = () => ({ notes, counts:run.metrics() });
  window.wave = async ms => {
    const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const sampleRate = 32000;
    const offline = new Ctx(1, Math.ceil((ms + 240) * sampleRate / 1000), sampleRate);
    const audio = HafaLanternAudio.synth(offline, offline.destination);
    notes.forEach(([time,name])=>audio(name, Math.max(0,time/1000)));
    const data = (await offline.startRendering()).getChannelData(0);
    const wave = new ArrayBuffer(44+data.length*2), v = new DataView(wave);
    const str = (offset, value) => { for (let i=0;i<value.length;i++) v.setUint8(offset+i,value.charCodeAt(i)); };
    str(0,'RIFF'); v.setUint32(4,wave.byteLength-8,true); str(8,'WAVE'); str(12,'fmt ');
    v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,1,true);
    v.setUint32(24,sampleRate,true); v.setUint32(28,2*sampleRate,true);
    v.setUint16(32,2,true); v.setUint16(34,16,true); str(36,'data'); v.setUint32(40,2*data.length,true);
    for(let i=0;i<data.length;i++) v.setInt16(44+2*i,Math.max(-32767,Math.min(32767,data[i]*32767)),true);
    const bytes = new Uint8Array(wave);
    let chunks = [];
    for(let i=0;i<bytes.length;i+=8192) chunks.push(String.fromCharCode(...bytes.subarray(i,i+8192)));
    return btoa(chunks.join(''));
  };
})()`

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

test('Lantern Run draws a WebGL 1 world, in a complete fixed course or selected review moments', { skip: !enabled, timeout: 600_000 }, async t => {
  claim(process.pid, 'Lantern Run WebGL film harness')
  const gpu = process.env.LANTERN_NATIVE_FILM === '1'
  const args = gpu ? (process.platform === 'darwin' ? ['--use-angle=metal'] : [])
    : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader']
  const browser = await openBrowser(t, { gpu, args })
  assert.ok(browser, 'headless Chromium required for film')
  claim(browser.pid, 'Lantern Run WebGL Chromium')
  const page = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
  for (const file of ['mesh.js','audio.js','scene.js']) await page.run(readFileSync(new URL(file, import.meta.url), 'utf8'))
  await page.run(BROWSER)
  const quality = Number(process.env.LANTERN_QUALITY ?? (cut ? 0 : 1))
  const people = Number(process.env.LANTERN_PEOPLE ?? 1)
  const recording = frames(target, process.env.LANTERN_STRATEGY ?? 'natural', start, people)
  const last = recording.pictures[recording.pictures.length - 1][2]
  assert.equal(await page.run(`prepare(${quality},${people})`), true, 'WebGL 1 context in Chromium')

  if (!out) {
    for (const ms of [3100, 17900, 39000, 54900].filter(time => time <= last)) {
      await page.run(`batch([${JSON.stringify(item(recording, ms, ms, false))}],false,0.8)`)
      const { counts } = await page.run('summary()')
      assert.equal(counts.batch[0], people)
      assert.ok(counts.batch[1] > 500 && counts.batch[1] < 24000, counts.batch[1])
    }
    return
  }

  mkdirSync(out, { recursive: true })
  const path = join(out, `${target}-silent.mp4`)
  const length = cut ? 11_400 : last + 2100
  const { ff, done } = runFfmpeg(['-threads', '2', '-framerate', String(fps), '-f', 'image2pipe', '-vcodec', 'mjpeg',
    '-i', 'pipe:0', '-an', '-threads', '3', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', cut ? '27' : '23',
    '-maxrate', '1550k', '-bufsize', '1100k', '-pix_fmt', 'yuv420p', path])
  claim(ff.pid, 'Lantern Run film encoder')
  t.after(() => { if (ff.exitCode === null) ff.kill('SIGTERM') })
  const total = Math.ceil(length * fps / 1000)
  for (let first = 0; first < total; first += 8) {
    const packets = []
    for (let index = first; index < Math.min(total, first + 8); index++) {
      const now = index * 1000 / fps
      const ms = cut ? (now < 3800 ? now + 1500 : now < 7600 ? now + Math.min(15000,last * 0.35) - 3800 : last - 11200 + now) : now
      packets.push(item(recording, ms, now))
    }
    const batch = await page.run(`batch(${JSON.stringify(packets)},true,${cut ? 0.60 : 0.76})`)
    for (const jpeg of batch) if (!ff.stdin.write(Buffer.from(jpeg, 'base64'))) {
      await Promise.race([once(ff.stdin, 'drain'), done])
    }
  }
  ff.stdin.end()
  await done
  const wav = join(out, `${target}.wav`)
  writeFileSync(wav, Buffer.from(await page.run(`wave(${length})`), 'base64'))
  const video = join(out, `${target}.mp4`)
  const mux = runFfmpeg(['-i', path, '-i', wav, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '96k', '-shortest', '-movflags', '+faststart', video])
  claim(mux.ff.pid, 'Lantern Run film soundtrack mux')
  await mux.done
  writeFileSync(join(out, `${target}.json`), JSON.stringify({ result: recording.result, ...await page.run('summary()'), fps, quality, seed: start }, null, 2))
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
  const page = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
  for (const file of ['mesh.js', 'audio.js', 'scene.js']) await page.run(readFileSync(new URL(file, import.meta.url), 'utf8'))
  await page.run(BROWSER)
  const quality = Number(process.env.LANTERN_QUALITY ?? 1)
  const run = frames('good', 'plan', 8)
  const metrics = await page.run(`(async () => {
    const rows = ${JSON.stringify(run.pictures)};
    const outcome = ${JSON.stringify(run.result)};
    if (!prepare(${quality},1)) throw new Error('WebGL 1 unavailable');
    const probe = document.querySelector('canvas').getContext('webgl');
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
        if (finished) return resolve({ via, maxGap, overBudget, counts:summary().counts });
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    });
  })()`)
  t.diagnostic(JSON.stringify(metrics))
  assert.ok(metrics.counts.gaps[0] > 3200, JSON.stringify(metrics))
  assert.ok(metrics.maxGap <= 34, JSON.stringify(metrics))
})
