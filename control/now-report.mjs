// The TV's own report (status/now.json) for this server. A newer TV service also says which of its photos is in front
// (`front`). ../published-manifest.mjs belongs to the TV service too, and its reader doesn't know that key yet. Once it
// does, this file can go.
import { MAX_NOW_BYTES, parseNowStatus } from '../published-manifest.mjs'

const utf8 = new TextDecoder('utf-8', { fatal: true })

// As parseNowStatus(), with `front` when the report has one. Anything odd is null.
export function parseNowReport(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_NOW_BYTES) return null
  let report
  try { report = JSON.parse(utf8.decode(bytes)) } catch { return null }
  if (!report || !Object.hasOwn(report, 'front')) return parseNowStatus(bytes)
  const { front, ...rest } = report
  const status = parseNowStatus(Buffer.from(JSON.stringify(rest)))
  return status?.photos.includes(front) ? Object.freeze({ ...status, front }) : null
}
