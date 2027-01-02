// Opens the studio page in a headless Chrome with Metal, from a small server of its own on this Mac only. Both close with the test or the job.
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openBrowser } from '../../../test-browser.mjs'

const HOME = fileURLToPath(new URL('../../..', import.meta.url))
const TYPES = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.bin': 'application/octet-stream', '.m4a': 'audio/mp4' }

export async function openStudio(t, { width = 1920, height = 1080, gpu = true } = {}) {
  const server = createServer((request, response) => {
    const path = normalize(new URL(request.url, 'http://studio').pathname)
    try {
      if (!TYPES[extname(path)]) throw new Error('not here')
      response.writeHead(200, { 'content-type': TYPES[extname(path)], 'cache-control': 'no-store' }).end(readFileSync(join(HOME, path)))
    } catch { response.writeHead(404).end() }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const args = ['--mute-audio', ...(gpu && process.platform === 'darwin' ? ['--use-angle=metal', '--enable-gpu-rasterization'] : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'])] // Never a sound from a studio.
  const browser = await openBrowser(t, { gpu, args })
  if (!browser) return null
  if (process.env.LANTERN_LIFECYCLE) execFileSync('dev-lifecycle', ['claim', 'process', String(browser.pid), '--session', process.env.LANTERN_LIFECYCLE, '--reason', 'Lantern Run studio'])
  const page = await browser.page({ width, height, url: 'about:blank' }), said = []
  await page.send('Runtime.enable')
  browser.on(({ method, params }) => {
    if (method === 'Runtime.exceptionThrown') said.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
    if (method === 'Runtime.consoleAPICalled') said.push(params.args.map(one => one.value ?? one.description).join(' '))
  })
  await page.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/modules/lantern/look/studio.html` })
  await page.until('window.ready', 'the studio').catch(error => { throw new Error(`${error.message}\n${said.join('\n')}`) })
  return { page, said }
}

export const save = (path, data) => writeFileSync(path, Buffer.from(data, 'base64'))
