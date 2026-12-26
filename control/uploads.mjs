import { createHash } from 'node:crypto'
import { readdirSync, realpathSync, rmSync, statfsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { createConverter } from './convert.mjs'
import { ControlError } from './devices.mjs'
import { anonymousInput, directory, preparedJpeg, withQuarterTurns } from './photo-files.mjs'

const MOST_AT_ONCE = 4
const MOST_FROM_ONE = 2 // One is prepared while the next one arrives. The photos are still prepared one at a time.
const minimumFreeBytes = 5 * 1024 ** 3

function freeBytes(path) {
  const { bsize, bavail } = statfsSync(path)
  return bsize * bavail
}

function conversionError(reason) {
  switch (reason) {
    case 'unsupported': return new ControlError(415, 'unsupported-photo')
    case 'damaged': return new ControlError(422, 'damaged-photo')
    case 'too_many_pixels': return new ControlError(422, 'photo-dimensions')
    case 'file_too_big': return new ControlError(413, 'body-too-large')
    case 'result_too_big': return new ControlError(422, 'prepared-photo-too-large')
    case 'queue_full': return new ControlError(429, 'uploads-busy')
    default: return new ControlError(503, 'converter-unavailable')
  }
}

export function photoUploads({ state, publishedDir, converterPath }, {
  convertPhoto, convertGamePhoto, availableBytes = freeBytes, checkpoint = () => {}
} = {}) {
  const work = join(realpathSync(state), 'work')
  directory(work, 0o700, process.geteuid(), undefined, true)
  // Only the process holding the state database lock may use this directory.
  for (const name of readdirSync(work)) rmSync(join(work, name), { recursive: true, force: true })

  if (converterPath && !isAbsolute(converterPath)) throw Error('invalid-converter-path')
  const converter = converterPath && createConverter({ toolPath: converterPath, workDir: work, useAnonymousInput: true })
  const convert = convertPhoto ?? converter?.convert
  const convertForGames = convertGamePhoto ?? converter?.convertForGames
  const active = new Map()
  let closing = false

  async function receive(chunks, signal) {
    const original = await anonymousInput(work)
    const source = createHash('sha256')
    const library = createHash('sha1')
    try {
      checkpoint('receiving')
      for await (const chunk of chunks) {
        signal.throwIfAborted()
        source.update(chunk)
        library.update(chunk)
        for (let offset = 0; offset < chunk.length;) {
          const { bytesWritten } = await original.write(chunk, offset, chunk.length - offset)
          if (!bytesWritten) throw Error('incomplete-write')
          offset += bytesWritten
        }
      }
      signal.throwIfAborted()
      if (!(await original.stat()).size) throw conversionError('damaged')
      checkpoint('preparing')
      return {
        prepared: await convert(original, { signal }),
        sourceHash: source.digest('hex'), libraryHash: 'sha1:' + library.digest('hex')
      }
    } finally {
      await original.close()
    }
  }

  async function prepare(chunks, signal) {
    const { prepared, sourceHash, libraryHash } = await receive(chunks, signal)
    signal.throwIfAborted()
    if (!prepared?.ok) throw conversionError(prepared?.reason)
    if (!preparedJpeg(prepared.photo) || !preparedJpeg(prepared.thumbnail)) {
      throw conversionError('invalid_output')
    }
    return { sourceHash, libraryHash, photo: prepared.photo, thumbnail: prepared.thumbnail, taken: prepared.taken }
  }

  // Turns from the picture as it was added, so turning again and again loses nothing.
  async function turn(jpeg, quarters, signal) {
    if (closing || !convert) throw conversionError('closed')
    if (!hasFreeSpace()) throw new ControlError(507, 'photo-storage-full')
    const input = await anonymousInput(work)
    try {
      await input.writeFile(withQuarterTurns(jpeg, quarters))
      const turned = await convert(input, { signal })
      signal.throwIfAborted()
      if (!turned?.ok) throw conversionError(turned?.reason)
      if (!preparedJpeg(turned.photo) || !preparedJpeg(turned.thumbnail)) throw conversionError('invalid_output')
      return { photo: turned.photo, thumbnail: turned.thumbnail }
    } finally {
      await input.close()
    }
  }

  function hasFreeSpace() {
    const paths = [work, join(state, 'photos'), ...(publishedDir ? [publishedDir] : [])]
    return paths.every(path => availableBytes(path) >= minimumFreeBytes)
  }

  function read(chunks, onCleanup, signal, identity) {
    if (closing || !publishedDir || !convert) throw conversionError('closed')
    const mine = [...active.values()].filter(id => id === identity.id).length
    if (active.size >= MOST_AT_ONCE || mine >= MOST_FROM_ONE) throw new ControlError(429, 'uploads-busy')
    if (!hasFreeSpace()) {
      throw new ControlError(507, 'photo-storage-full')
    }
    const task = prepare(chunks, signal)
    active.set(task, identity.id)
    onCleanup(async () => {
      try { await task } catch { /* The request owns the error. */ }
      active.delete(task)
    })
    return task
  }

  return {
    read, turn, convert, convertForGames, work, hasFreeSpace,
    async close() {
      closing = true
      await converter?.close()
      await Promise.allSettled(active.keys())
    }
  }
}
