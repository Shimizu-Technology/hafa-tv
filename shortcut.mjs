import { createServer } from 'node:http'
import { screen } from './screen.mjs'
import { loadPhotos } from './photos.mjs'
import { trial } from './jellyfin.mjs'

const { LOCAL, TV, JF } = process.env
const page = createServer(screen(LOCAL, TV, {shortcut: true, photos: loadPhotos()}))
const player = trial({local: LOCAL, tv: TV, jellyfin: JF})
let stopping = false
function stop() {
  stopping = true
  for (const server of [page, player]) {
    server.close()
    server.closeAllConnections()
  }
}
for (const server of [page, player]) {
  server.once('error', () => {
    console.error('Could not start both trial pages. No automatic retry.')
    process.exitCode = 1
    stop()
  })
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
player.listen(8753, LOCAL, () => {
  if (stopping) return stop()
  page.listen(8754, LOCAL, () => {
    if (stopping) return stop()
    console.log('Jellyfin shortcut ready for 15 minutes. Sign out before stopping.')
  })
})
setTimeout(stop, 900000).unref()
