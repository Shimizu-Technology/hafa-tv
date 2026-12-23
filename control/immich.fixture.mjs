import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'

// Minimal real 16x16 baseline JPEG (same synthetic picture as photos.test.mjs).
const BASE_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAQABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdAB//2Q==',
  'base64'
)

// Minimal valid 1x1 lossless WebP (RIFF + size + WEBP + VP8L chunk).
const BASE_WEBP_VP8L = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64')

export function makeSyntheticJpeg(tag = 'photo') {
  const payload = Buffer.from(String(tag), 'utf8')
  const com = Buffer.alloc(4 + payload.length)
  com[0] = 0xff
  com[1] = 0xfe
  com.writeUInt16BE(payload.length + 2, 2)
  payload.copy(com, 4)
  return Buffer.concat([BASE_JPEG.subarray(0, 2), com, BASE_JPEG.subarray(2)])
}

export function makeSyntheticWebp(tag = 'thumb') {
  const raw = Buffer.from(String(tag), 'utf8')
  const padded = raw.length % 2 === 1 ? Buffer.concat([raw, Buffer.from([0])]) : raw
  const junk = Buffer.alloc(8 + padded.length)
  junk.write('JUNK', 0, 'ascii')
  junk.writeUInt32LE(raw.length, 4)
  padded.copy(junk, 8)
  const payload = Buffer.concat([BASE_WEBP_VP8L.subarray(12), junk])
  const out = Buffer.alloc(12 + payload.length)
  out.write('RIFF', 0, 'ascii')
  out.writeUInt32LE(4 + payload.length, 4)
  out.write('WEBP', 8, 'ascii')
  payload.copy(out, 12)
  return out
}

export function makeSyntheticHeic(tag = 'heic') {
  const ftyp = Buffer.from([
    0x00, 0x00, 0x00, 0x18,
    0x66, 0x74, 0x79, 0x70, // ftyp
    0x68, 0x65, 0x69, 0x63, // heic
    0x00, 0x00, 0x00, 0x00,
    0x6d, 0x69, 0x66, 0x31, // mif1
    0x68, 0x65, 0x69, 0x63  // heic
  ])
  return Buffer.concat([ftyp, Buffer.from(String(tag), 'utf8')])
}

export function sha1Base64(buf) {
  return createHash('sha1').update(buf).digest('base64')
}

export function sha1Digest(buf) {
  return `sha1:${createHash('sha1').update(buf).digest('hex')}`
}

export function sha256Digest(buf) {
  return `sha256:${createHash('sha256').update(buf).digest('hex')}`
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function toIso(value) {
  if (typeof value === 'string') return value
  if (value instanceof Date) return value.toISOString()
  return new Date(value).toISOString()
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

function classifyEndpoint(method, pathname, searchParams) {
  if (method === 'GET' && pathname === '/api/server/version') return 'version'
  if (method === 'GET' && pathname === '/api/api-keys/me') return 'api-key'
  if (method === 'POST' && pathname === '/api/search/metadata') return 'search'
  if (method === 'GET' && /^\/api\/assets\/[^/]+$/.test(pathname)) return 'asset'
  if (method === 'GET' && /^\/api\/assets\/[^/]+\/thumbnail$/.test(pathname)) {
    return searchParams.get('size') === 'preview' ? 'preview' : 'thumbnail'
  }
  if (method === 'GET' && /^\/api\/assets\/[^/]+\/original$/.test(pathname)) return 'original'
  return 'unknown'
}

function formatAsset(record, { withExif = true } = {}) {
  const dto = {
    id: record.id,
    createdAt: record.createdAt,
    ownerId: record.ownerId,
    libraryId: record.libraryId,
    type: record.type,
    originalPath: `/upload/library/${record.ownerId}/${record.originalFileName}`,
    originalFileName: record.originalFileName,
    originalMimeType: record.originalMimeType,
    thumbhash: null,
    fileCreatedAt: record.fileCreatedAt,
    fileModifiedAt: record.fileModifiedAt,
    localDateTime: record.localDateTime,
    updatedAt: record.updatedAt,
    isFavorite: false,
    isArchived: record.visibility === 'archive' || record.isArchived,
    isTrashed: record.isTrashed,
    visibility: record.visibility,
    duration: null,
    livePhotoVideoId: record.livePhotoVideoId,
    tags: [],
    people: [],
    checksum: record.checksum,
    isOffline: record.isOffline,
    hasMetadata: true,
    duplicateId: null,
    resized: true,
    width: record.width,
    height: record.height,
    isEdited: record.isEdited
  }
  if (withExif && record.exifInfo !== undefined) {
    dto.exifInfo = record.exifInfo
  }
  return dto
}

/**
 * Fake Immich v3.1.0 HTTP server on 127.0.0.1:0 for tests and page checks.
 * Uses synthetic pictures only and models v3.1.0 partner access, position paging,
 * uncropped edit fallback, WebP thumbnails, Date clock control, and fault switches.
 */
export async function createFakeImmich({
  key = 'synthetic-immich-api-key-0001',
  permissions = ['asset.read', 'asset.view', 'asset.download'],
  now = Date.parse('2026-12-24T00:00:00.000Z'),
  mode = 'partner',
  sharingEnabled = true,
  version = { major: 3, minor: 1, patch: 0, prerelease: null }
} = {}) {
  let clockMs = typeof now === 'number' ? now : Date.parse(toIso(now))
  let accessMode = mode
  let sharing = sharingEnabled
  let inTimeline = true
  let serverVersion = { ...version }
  let photoSeq = 0

  const ownerUserId = '10000000-0000-4000-8000-000000000001'
  const keys = new Map()
  keys.set(key, {
    id: '20000000-0000-4000-8000-000000000001',
    name: 'Test key',
    createdAt: new Date(clockMs).toISOString(),
    updatedAt: new Date(clockMs).toISOString(),
    permissions: [...permissions]
  })

  const photos = new Map()
  const requests = []
  const faults = []
  const sockets = new Set()
  const activeTimers = new Set()

  function schedule(fn, ms) {
    const timer = setTimeout(() => {
      activeTimers.delete(timer)
      fn()
    }, ms)
    activeTimers.add(timer)
    return timer
  }

  function hasPermission(keyRecord, required) {
    if (keyRecord.permissions.includes('all')) return true
    return keyRecord.permissions.includes(required)
  }

  function dateHeader() {
    return new Date(clockMs).toUTCString()
  }

  function sendJson(res, status, data, extraHeaders = {}) {
    const body = Buffer.from(JSON.stringify(data), 'utf8')
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(body.length),
      Date: dateHeader(),
      ...extraHeaders
    }
    if (headers.Date === null) delete headers.Date
    res.writeHead(status, headers)
    res.end(body)
  }

  function canAccessPhoto(record) {
    if (!record) return false
    if (accessMode === 'partner') {
      if (!sharing) return false
      if (record.isTrashed) return false
      return record.visibility === 'timeline' || record.visibility === 'hidden'
    }
    // Owner API key (no elevated session): locked assets are refused; archived/trashed readable.
    return record.visibility !== 'locked'
  }

  function nextMatchingFault(endpoint, reqInfo) {
    for (let i = 0; i < faults.length; i++) {
      const f = faults[i]
      const endpointMatch = !f.endpoint || f.endpoint === 'any' || f.endpoint === endpoint ||
        (Array.isArray(f.endpoint) && f.endpoint.includes(endpoint))
      if (!endpointMatch) continue
      if (f.match && !f.match(reqInfo)) continue
      if (f.once) faults.splice(i, 1)
      return f
    }
    return null
  }

  async function applyFault(fault, req, res, defaultHandler) {
    if (fault.type === 'slow') {
      if (fault.onStart) fault.onStart(req, res)
      if (fault.hold) {
        await fault.hold
        if (res.destroyed || req.destroyed) return
      }
      if (fault.delayMs > 0) {
        await new Promise(resolve => {
          const timer = schedule(resolve, fault.delayMs)
          res.once('close', () => {
            clearTimeout(timer)
            activeTimers.delete(timer)
            resolve()
          })
        })
        if (res.destroyed || req.destroyed) return
      }
      await defaultHandler()
      return
    }

    if (fault.type === 'endless') {
      if (fault.onStart) fault.onStart(req, res)
      if (fault.beforeHeaders) {
        // Hold open before sending headers until client aborts or server closes.
        return
      }
      const contentType = fault.contentType ?? 'application/octet-stream'
      res.writeHead(200, {
        'Content-Type': contentType,
        Date: dateHeader()
      })
      if (fault.initialChunk) {
        res.write(fault.initialChunk)
      }
      if (fault.dripMs > 0) {
        const drip = () => {
          if (res.destroyed || res.writableEnded) return
          res.write(fault.dripChunk ?? Buffer.from([0x00]))
          schedule(drip, fault.dripMs)
        }
        schedule(drip, fault.dripMs)
      }
      return
    }

    if (fault.type === 'oversized') {
      const totalBytes = fault.bytes ?? 1024 * 1024
      const head = fault.head ?? makeSyntheticJpeg('oversized')
      const chunk = Buffer.alloc(16 * 1024, 0x41)
      const headers = {
        'Content-Type': fault.contentType ?? 'image/jpeg',
        Date: dateHeader()
      }
      if (fault.mode === 'declared') {
        headers['Content-Length'] = String(totalBytes)
      }
      res.writeHead(200, headers)
      let sent = 0
      const writeMore = () => {
        while (!res.destroyed && !res.writableEnded && sent < totalBytes) {
          const piece = sent === 0
            ? head.subarray(0, Math.min(head.length, totalBytes))
            : chunk.subarray(0, Math.min(chunk.length, totalBytes - sent))
          sent += piece.length
          if (!res.write(piece)) {
            res.once('drain', writeMore)
            return
          }
        }
        if (!res.destroyed && !res.writableEnded) res.end()
      }
      writeMore()
      return
    }

    if (fault.type === 'wrong-type') {
      const body = fault.body ?? Buffer.from('<html><body>not an image</body></html>', 'utf8')
      res.writeHead(200, {
        'Content-Type': fault.contentType ?? 'image/jpeg',
        'Content-Length': String(body.length),
        Date: dateHeader()
      })
      res.end(body)
      return
    }

    if (fault.type === 'redirect') {
      const status = fault.status ?? 302
      const location = fault.location ?? '/api/server/version'
      res.writeHead(status, {
        Location: location,
        Date: dateHeader(),
        'Content-Length': '0'
      })
      res.end()
      return
    }

    if (fault.type === 'broken') {
      if (fault.drop) {
        req.socket.destroy()
        return
      }
      if (fault.status !== undefined) {
        sendJson(res, fault.status, {
          message: fault.message ?? 'Broken reply',
          statusCode: fault.status
        })
        return
      }
      if (fault.malformedJson) {
        const bad = Buffer.from('{not valid json', 'utf8')
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': String(bad.length),
          Date: dateHeader()
        })
        res.end(bad)
        return
      }
      if (fault.truncated) {
        const prefix = fault.prefix ?? makeSyntheticJpeg('truncated').subarray(0, 32)
        res.writeHead(200, {
          'Content-Type': fault.contentType ?? 'application/octet-stream',
          'Content-Length': String(prefix.length + 4096),
          Date: dateHeader()
        })
        res.write(prefix, () => {
          req.socket.destroy()
        })
        return
      }
      if (fault.badDate || fault.missingDate) {
        const origWriteHead = res.writeHead.bind(res)
        res.writeHead = (status, hdrs = {}) => {
          const copy = { ...hdrs }
          if (fault.missingDate) {
            res.sendDate = false
            delete copy.Date
            delete copy.date
          } else {
            copy.Date = 'not-a-valid-http-date'
          }
          return origWriteHead(status, copy)
        }
        await defaultHandler()
        return
      }
      if (fault.mutateBody || fault.stalledNextPage !== undefined || fault.corruptOriginal) {
        await defaultHandler(fault)
        return
      }
    }

    await defaultHandler()
  }

  async function handleRequest(req, res) {
    const parsed = new URL(req.url, 'http://127.0.0.1')
    const pathname = parsed.pathname
    const endpoint = classifyEndpoint(req.method, pathname, parsed.searchParams)
    let body = null
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      try {
        body = await readJsonBody(req)
      } catch {
        sendJson(res, 400, { message: 'Invalid JSON', statusCode: 400 })
        return
      }
    }

    const reqInfo = {
      method: req.method,
      url: req.url,
      path: pathname,
      query: Object.fromEntries(parsed.searchParams.entries()),
      headers: { ...req.headers },
      body
    }
    requests.push(reqInfo)

    const run = async (brokenOpts = null) => {
      // GET /api/server/version requires no auth (matches Immich v3.1.0 ServerController).
      if (endpoint === 'version') {
        let payload = { ...serverVersion }
        if (brokenOpts?.mutateBody) payload = brokenOpts.mutateBody(payload)
        sendJson(res, 200, payload)
        return
      }

      // Authenticate via x-api-key header (or apiKey query param in Immich, though our client only uses header).
      const apiKeyHeader = req.headers['x-api-key']
      const keyRecord = typeof apiKeyHeader === 'string' ? keys.get(apiKeyHeader) : null
      if (!keyRecord) {
        sendJson(res, 401, { message: 'Invalid API key', statusCode: 401 })
        return
      }

      if (endpoint === 'api-key') {
        let payload = {
          id: keyRecord.id,
          name: keyRecord.name,
          createdAt: keyRecord.createdAt,
          updatedAt: keyRecord.updatedAt,
          permissions: [...keyRecord.permissions]
        }
        if (brokenOpts?.mutateBody) payload = brokenOpts.mutateBody(payload)
        sendJson(res, 200, payload)
        return
      }

      if (endpoint === 'search') {
        if (!hasPermission(keyRecord, 'asset.read')) {
          sendJson(res, 403, { message: 'Missing required permission: asset.read', statusCode: 403 })
          return
        }
        const dto = body ?? {}
        const page = dto.page ?? 1
        const size = dto.size || 250
        const order = (dto.order ?? 'desc').toLowerCase()
        const withDeleted = Boolean(dto.withDeleted)
        const withExif = Boolean(dto.withExif)
        const createdAfterMs = dto.createdAfter ? Date.parse(dto.createdAfter) : null
        const updatedAfterMs = dto.updatedAfter ? Date.parse(dto.updatedAfter) : null

        const matched = []
        for (const record of photos.values()) {
          if (accessMode === 'partner') {
            // 'Show in timeline' off hides shared photos from search, but they still open by ID.
            if (!sharing || !inTimeline) continue
            if (record.isTrashed) continue
            if (record.visibility !== 'timeline' && record.visibility !== 'hidden') continue
          } else {
            if (record.visibility === 'locked') continue
          }
          if (!withDeleted && record.isTrashed) continue
          if (dto.type && record.type !== dto.type) continue
          if (dto.visibility && record.visibility !== dto.visibility) continue
          if (createdAfterMs !== null && Date.parse(record.createdAt) < createdAfterMs) continue
          if (updatedAfterMs !== null && Date.parse(record.updatedAt) < updatedAfterMs) continue
          matched.push(record)
        }

        // Matches Immich v3.1.0 search.repository.ts: orderBy(fileCreatedAt, dir).orderBy(id, dir)
        matched.sort((a, b) => {
          const ta = Date.parse(a.fileCreatedAt)
          const tb = Date.parse(b.fileCreatedAt)
          if (ta !== tb) return order === 'asc' ? ta - tb : tb - ta
          return order === 'asc' ? a.id.localeCompare(b.id) : b.id.localeCompare(a.id)
        })

        // Position-based offset paging (matches Immich v3.1.0 searchMetadata).
        const offset = (page - 1) * size
        const slice = matched.slice(offset, offset + size + 1)
        const hasNextPage = slice.length > size
        const items = slice.slice(0, size).map(rec => formatAsset(rec, { withExif }))
        let nextPage = hasNextPage ? String(page + 1) : null
        if (brokenOpts?.stalledNextPage !== undefined) {
          nextPage = String(brokenOpts.stalledNextPage)
        }

        let payload = {
          albums: { total: 0, count: 0, items: [], facets: [] },
          assets: {
            total: items.length,
            count: items.length,
            items,
            facets: [],
            nextPage
          }
        }
        if (brokenOpts?.mutateBody) payload = brokenOpts.mutateBody(payload)
        sendJson(res, 200, payload)
        return
      }

      if (endpoint === 'asset') {
        if (!hasPermission(keyRecord, 'asset.read')) {
          sendJson(res, 403, { message: 'Missing required permission: asset.read', statusCode: 403 })
          return
        }
        const id = pathname.slice('/api/assets/'.length)
        if (!UUID_RE.test(id)) {
          sendJson(res, 400, { message: 'Validation failed (uuid is expected)', statusCode: 400 })
          return
        }
        const record = photos.get(id.toLowerCase())
        if (!canAccessPhoto(record)) {
          // Matches Immich v3.1.0 requireAccess -> BadRequestException (400).
          sendJson(res, 400, { message: 'Not found or no asset.read access', statusCode: 400 })
          return
        }
        let payload = formatAsset(record, { withExif: true })
        if (brokenOpts?.mutateBody) payload = brokenOpts.mutateBody(payload)
        sendJson(res, 200, payload)
        return
      }

      if (endpoint === 'preview' || endpoint === 'thumbnail') {
        if (!hasPermission(keyRecord, 'asset.view')) {
          sendJson(res, 403, { message: 'Missing required permission: asset.view', statusCode: 403 })
          return
        }
        const id = pathname.slice('/api/assets/'.length, -'/thumbnail'.length)
        const record = photos.get(id.toLowerCase())
        if (!canAccessPhoto(record)) {
          sendJson(res, 400, { message: 'Not found or no asset.view access', statusCode: 400 })
          return
        }
        const size = parsed.searchParams.get('size') ?? 'thumbnail'
        const wantEdited = parsed.searchParams.get('edited') === 'true'
        if (size === 'preview') {
          if (!record.previewReady) {
            sendJson(res, 404, { message: 'Asset media not found', statusCode: 404 })
            return
          }
          const bytes = wantEdited && record.isEdited && record.editReady && record.editedPreviewBytes
            ? record.editedPreviewBytes
            : record.previewBytes
          const type = record.previewContentType
          res.writeHead(200, {
            'Content-Type': type,
            'Content-Length': String(bytes.length),
            Date: dateHeader()
          })
          res.end(bytes)
          return
        }
        if (!record.thumbnailReady) {
          sendJson(res, 404, { message: 'Asset media not found', statusCode: 404 })
          return
        }
        const bytes = wantEdited && record.isEdited && record.editReady && record.editedThumbnailBytes
          ? record.editedThumbnailBytes
          : record.thumbnailBytes
        res.writeHead(200, {
          'Content-Type': record.thumbnailContentType,
          'Content-Length': String(bytes.length),
          Date: dateHeader()
        })
        res.end(bytes)
        return
      }

      if (endpoint === 'original') {
        if (!hasPermission(keyRecord, 'asset.download')) {
          sendJson(res, 403, { message: 'Missing required permission: asset.download', statusCode: 403 })
          return
        }
        const id = pathname.slice('/api/assets/'.length, -'/original'.length)
        const record = photos.get(id.toLowerCase())
        if (!canAccessPhoto(record)) {
          // Matches Immich v3.1.0 sendFile wrapping downloadOriginal: 404 NotFoundException.
          sendJson(res, 404, { message: 'Not Found', statusCode: 404 })
          return
        }
        if (record.originalMissing) {
          sendJson(res, 404, { message: 'Not Found', statusCode: 404 })
          return
        }
        const wantEdited = parsed.searchParams.get('edited') === 'true'
        let bytes = wantEdited && record.isEdited && record.editReady
          ? record.editedBytes
          : record.originalBytes
        if (brokenOpts?.corruptOriginal) {
          bytes = Buffer.concat([bytes, Buffer.from('corrupted')])
        }
        const headers = {
          'Content-Type': record.originalMimeType,
          Date: dateHeader()
        }
        if (!record.omitContentLength) {
          headers['Content-Length'] = String(bytes.length)
        }
        res.writeHead(200, headers)
        res.end(bytes)
        return
      }

      sendJson(res, 404, { message: 'Cannot ' + req.method + ' ' + pathname, statusCode: 404 })
    }

    const fault = nextMatchingFault(endpoint, reqInfo)
    if (fault) {
      await applyFault(fault, req, res, run)
    } else {
      await run()
    }
  }

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch(() => {
      if (!res.destroyed && !res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json', Date: dateHeader() })
        res.end(JSON.stringify({ message: 'Internal Server Error', statusCode: 500 }))
      }
    })
  })

  server.on('connection', socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  const { port } = server.address()
  const address = `http://127.0.0.1:${port}`

  function addPhoto(overrides = {}) {
    photoSeq++
    const id = (overrides.id ?? randomUUID()).toLowerCase()
    const createdAt = toIso(overrides.createdAt ?? clockMs)
    const updatedAt = toIso(overrides.updatedAt ?? createdAt)
    const fileCreatedAt = toIso(overrides.fileCreatedAt ?? createdAt)
    const fileModifiedAt = toIso(overrides.fileModifiedAt ?? fileCreatedAt)
    const localDateTime = toIso(overrides.localDateTime ?? fileCreatedAt)

    const originalBytes = overrides.originalBytes ?? makeSyntheticJpeg(`orig-${photoSeq}-${id.slice(0, 8)}`)
    const editedBytes = overrides.editedBytes ?? makeSyntheticJpeg(`edited-${photoSeq}-${id.slice(0, 8)}`)
    const previewBytes = overrides.previewBytes ?? makeSyntheticJpeg(`preview-${photoSeq}-${id.slice(0, 8)}`)
    const editedPreviewBytes = overrides.editedPreviewBytes ?? makeSyntheticJpeg(`edited-preview-${photoSeq}-${id.slice(0, 8)}`)
    // Immich defaults thumbnails to WebP.
    const thumbnailBytes = overrides.thumbnailBytes ?? makeSyntheticWebp(`thumb-${photoSeq}-${id.slice(0, 8)}`)
    const editedThumbnailBytes = overrides.editedThumbnailBytes ?? makeSyntheticWebp(`edited-thumb-${photoSeq}-${id.slice(0, 8)}`)

    const visibility = overrides.visibility ?? (overrides.isArchived ? 'archive' : 'timeline')
    const record = {
      id,
      ownerId: overrides.ownerId ?? ownerUserId,
      type: overrides.type ?? 'IMAGE',
      visibility,
      isArchived: overrides.isArchived ?? (visibility === 'archive'),
      isTrashed: overrides.isTrashed ?? false,
      isOffline: overrides.isOffline ?? false,
      libraryId: overrides.libraryId ?? null,
      isEdited: overrides.isEdited ?? false,
      editReady: overrides.editReady ?? false,
      originalFileName: overrides.originalFileName ?? `IMG_${String(photoSeq).padStart(4, '0')}.JPG`,
      originalMimeType: overrides.originalMimeType ?? 'image/jpeg',
      createdAt,
      updatedAt,
      fileCreatedAt,
      fileModifiedAt,
      localDateTime,
      livePhotoVideoId: overrides.livePhotoVideoId ?? null,
      width: overrides.width ?? 16,
      height: overrides.height ?? 16,
      exifInfo: 'exifInfo' in overrides
        ? overrides.exifInfo
        : {
            make: 'Apple',
            model: 'iPhone 15',
            exifImageWidth: 16,
            exifImageHeight: 16,
            fileSizeInByte: originalBytes.length,
            orientation: '1',
            dateTimeOriginal: fileCreatedAt,
            modifyDate: fileModifiedAt,
            timeZone: 'Pacific/Guam',
            lensModel: null,
            fNumber: 1.8,
            focalLength: 6.76,
            iso: 100,
            exposureTime: '1/120',
            latitude: 13.4443,
            longitude: 144.7937,
            city: 'Synthetic City',
            state: 'Synthetic State',
            country: 'Synthetic Country',
            description: 'Synthetic description',
            projectionType: null,
            rating: null
          },
      originalBytes,
      editedBytes,
      previewBytes,
      editedPreviewBytes,
      previewContentType: overrides.previewContentType ?? 'image/jpeg',
      thumbnailBytes,
      editedThumbnailBytes,
      thumbnailContentType: overrides.thumbnailContentType ?? 'image/webp',
      previewReady: overrides.previewReady ?? true,
      thumbnailReady: overrides.thumbnailReady ?? true,
      originalMissing: overrides.originalMissing ?? false,
      omitContentLength: overrides.omitContentLength ?? false,
      checksum: overrides.checksum ?? sha1Base64(originalBytes)
    }

    photos.set(id, record)
    return {
      id,
      sha1: sha1Digest(originalBytes),
      sha256: sha256Digest(originalBytes),
      editedSha1: sha1Digest(editedBytes),
      editedSha256: sha256Digest(editedBytes),
      checksum: record.checksum,
      originalBytes,
      editedBytes,
      previewBytes,
      thumbnailBytes,
      asset: formatAsset(record, { withExif: true })
    }
  }

  function updatePhoto(id, patch) {
    const record = photos.get(id.toLowerCase())
    if (!record) throw new Error('unknown-photo')
    Object.assign(record, patch)
    if (patch.visibility !== undefined && patch.isArchived === undefined) {
      record.isArchived = patch.visibility === 'archive'
    } else if (patch.isArchived === true && patch.visibility === undefined) {
      record.visibility = 'archive'
    } else if (patch.isArchived === false && record.visibility === 'archive' && patch.visibility === undefined) {
      record.visibility = 'timeline'
    }
    if (patch.originalBytes && patch.checksum === undefined) {
      record.checksum = sha1Base64(patch.originalBytes)
    }
    if (patch.updatedAt !== undefined) {
      record.updatedAt = toIso(patch.updatedAt)
    } else {
      record.updatedAt = new Date(clockMs).toISOString()
    }
    if (patch.createdAt !== undefined) record.createdAt = toIso(patch.createdAt)
    if (patch.fileCreatedAt !== undefined) record.fileCreatedAt = toIso(patch.fileCreatedAt)
    if (patch.localDateTime !== undefined) record.localDateTime = toIso(patch.localDateTime)
    return formatAsset(record, { withExif: true })
  }

  function deletePhoto(id) {
    return photos.delete(id.toLowerCase())
  }

  function getPhoto(id) {
    const rec = photos.get(id.toLowerCase())
    return rec ? formatAsset(rec, { withExif: true }) : null
  }

  function addKey(secret, perms, name = 'Extra key') {
    keys.set(secret, {
      id: randomUUID(),
      name,
      createdAt: new Date(clockMs).toISOString(),
      updatedAt: new Date(clockMs).toISOString(),
      permissions: [...perms]
    })
  }

  function setKeyPermissions(secret, perms) {
    const existing = keys.get(secret)
    if (!existing) throw new Error('unknown-key')
    existing.permissions = [...perms]
    existing.updatedAt = new Date(clockMs).toISOString()
  }

  function revokeKey(secret) {
    keys.delete(secret)
  }

  function setFault(fault) {
    faults.length = 0
    if (fault) faults.push(fault)
  }

  function addFault(fault) {
    faults.push(fault)
  }

  function clearFaults() {
    faults.length = 0
  }

  function close() {
    for (const timer of activeTimers) clearTimeout(timer)
    activeTimers.clear()
    for (const socket of sockets) socket.destroy()
    sockets.clear()
    return new Promise(resolve => server.close(() => resolve()))
  }

  return {
    address,
    port,
    defaultKey: key,
    requests,
    clearRequests() { requests.length = 0 },
    now: () => clockMs,
    setNow(value) { clockMs = typeof value === 'number' ? value : Date.parse(toIso(value)) },
    advanceTime(deltaMs) { clockMs += deltaMs },
    setVersion(v) { serverVersion = { ...v } },
    setMode(m) { accessMode = m },
    setSharingEnabled(enabled) { sharing = Boolean(enabled) },
    setShowInTimeline(enabled) { inTimeline = Boolean(enabled) },
    addKey,
    setKeyPermissions,
    revokeKey,
    addPhoto,
    updatePhoto,
    deletePhoto,
    getPhoto,
    setFault,
    addFault,
    clearFaults,
    openSockets: () => sockets.size,
    close
  }
}
