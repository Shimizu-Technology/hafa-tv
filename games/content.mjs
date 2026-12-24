// Startup loader and validator for Hafa TV game art and packs.
//
// Reads `games/art/*.svg` and `games/packs/*.json` once at start, validates every
// SVG against the strict safety and style rules, validates each pack in isolation
// through `games/packs.mjs`, skips bad optional packs with a reason, and refuses
// to start if any SVG is invalid, any avatar is missing, or the kids' pack fails.
//
// ---------------------------------------------------------------------------
// SHARED ILLUSTRATION STYLE & PALETTE
// ---------------------------------------------------------------------------
//
// Every picture in `games/art/` belongs to one storybook family:
//   - Canvas:          256 x 256 (`viewBox="0 0 256 256"`), one centered object
//                      filling roughly 80-88% of the square (padding ~20-24 px).
//   - Outlines:        Primary structural outline `stroke-width="10"` in Ink
//                      (`#1A2332`), interior detail lines `stroke-width="6"` or
//                      `stroke-width="7"`, all with `stroke-linecap="round"` and
//                      `stroke-linejoin="round"`.
//   - Corner softness: Generously rounded rectangles (`rx="10"`..`rx="20"`) and
//                      smooth organic curves; no harsh razor spikes.
//   - Shading:         Flat shapes only (no gradients, filters, blur, or text),
//                      with at most 1-2 flat highlight/shadow tints per form so
//                      every subject stays clear at 120 px on a phone, at 45%
//                      of a TV's height from 3 m, on `#08131C`/`#0B1D2A` dark
//                      blue, on `#FFFFFF` white cards, and in greyscale.
//   - Animal eyes:     Solid Ink (`#1A2332`) circles with an upper-left crisp
//                      white catchlight (`#FFFFFF`) and gentle rosy cheeks.
//
// Shared flat palette:
//   - Ink:             #1A2332 (outlines, pupils, noses)
//   - White / Cream:   #FFFFFF (highlights, whites), #FFF6E5 (warm cream)
//   - Yellow / Gold:   #FFD13B (sun yellow), #F2A91D (warm gold shade)
//   - Orange:          #FF8533 (tangerine), #E05E1B (deep orange)
//   - Red / Coral:     #EF4B4C (coral red), #C92E36 (deep red)
//   - Pink / Blush:    #FF9BB3 (soft pink), #F26D8F (rose pink)
//   - Green / Mint:    #43C667 (leaf green), #24934A (deep green),
//                      #9FF3DC (Hafa TV mint highlight)
//   - Blue / Sky:      #3BA3F8 (ocean blue), #2174C9 (deep blue),
//                      #C2E8FF (pale sky tint)
//   - Purple / Berry:  #9B6BFF (soft violet), #7346D9 (deep violet)
//   - Brown / Tan:     #C87D44 (caramel brown), #8F4E24 (cocoa brown),
//                      #F2C58D (biscuit tan)
//   - Slate / Grey:    #8DA0B5 (soft elephant grey), #54687E (mid-dark slate,
//                      keeps separation from #0B1D2A dark blue), #CBD7E3 (silver)
//
// ---------------------------------------------------------------------------
// EXPORTS
// ---------------------------------------------------------------------------
//
// - PALETTE
// - MAX_SVG_BYTES (8192), MAX_TOTAL_SVG_BYTES (409600), KIDS_PACK_ID ('kids')
// - ALLOWED_SVG_ELEMENTS
// - ContentError
// - validateSvg(source, { maxBytes? }) -> { ok: true, bytes } | { ok: false, code, reason }
// - loadContent({ artDir?, packsDir?, avatars?, kidsPackId?, maxSvgBytes?, maxTotalSvgBytes? })
//     -> frozen { avatars, packs, packsById, kidsPack, art, artBytes, totalArtBytes, rejectedPacks }

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_AVATARS, validateAvatars, validatePack } from './packs.mjs'

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_ART_DIR = path.join(MODULE_DIR, 'art')
export const DEFAULT_PACKS_DIR = path.join(MODULE_DIR, 'packs')

export const KIDS_PACK_ID = 'kids'
export const MAX_SVG_BYTES = 8 * 1024
export const MAX_TOTAL_SVG_BYTES = 400 * 1024
export const EXPECTED_VIEWBOX = '0 0 256 256'
export const EXPECTED_XMLNS = 'http://www.w3.org/2000/svg'
export const EXPECTED_SIZE = '256'

export const PALETTE = Object.freeze({
  ink: '#1A2332',
  white: '#FFFFFF',
  cream: '#FFF6E5',
  yellow: '#FFD13B',
  gold: '#F2A91D',
  orange: '#FF8533',
  orangeDark: '#E05E1B',
  red: '#EF4B4C',
  redDark: '#C92E36',
  pink: '#FF9BB3',
  pinkDark: '#F26D8F',
  green: '#43C667',
  greenDark: '#24934A',
  mint: '#9FF3DC',
  blue: '#3BA3F8',
  blueDark: '#2174C9',
  sky: '#C2E8FF',
  purple: '#9B6BFF',
  purpleDark: '#7346D9',
  brown: '#C87D44',
  brownDark: '#8F4E24',
  tan: '#F2C58D',
  grey: '#8DA0B5',
  slate: '#54687E',
  silver: '#CBD7E3',
})

export const ALLOWED_SVG_ELEMENTS = Object.freeze(new Set([
  'svg',
  'g',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polygon',
]))

const DRAWABLE_ELEMENTS = new Set([
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polygon',
])

const PRESENTATION_ATTRS = new Set([
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-opacity',
  'opacity',
  'transform',
])

const ELEMENT_SPECIFIC_ATTRS = {
  svg: new Set(['xmlns', 'viewBox', 'width', 'height']),
  g: new Set(),
  path: new Set(['d']),
  circle: new Set(['cx', 'cy', 'r']),
  ellipse: new Set(['cx', 'cy', 'rx', 'ry']),
  rect: new Set(['x', 'y', 'width', 'height', 'rx', 'ry']),
  line: new Set(['x1', 'y1', 'x2', 'y2']),
  polygon: new Set(['points']),
}

const NON_NEGATIVE_NUM_ATTRS = new Set(['r', 'rx', 'ry', 'width', 'height', 'stroke-width'])
const SIGNED_NUM_ATTRS = new Set(['cx', 'cy', 'x', 'y', 'x1', 'y1', 'x2', 'y2'])
const OPACITY_ATTRS = new Set(['opacity', 'fill-opacity', 'stroke-opacity'])
const COLOR_ATTRS = new Set(['fill', 'stroke'])

const KEY_RE = /^[a-z0-9][a-z0-9-]*$/
const CONTROL_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/
const FORBIDDEN_REF_RE = /(?:url\s*\(|data:|javascript:|vbscript:|https?:|\/\/|@import|expression\s*\()/i
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/
const NUMBER_RE = /^-?(?:\d+\.?\d*|\.\d+)$/
const PATH_DATA_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9.,+\-\s]+$/
const POINTS_RE = /^[0-9.,+\-\s]+$/
const TRANSFORM_RE = /^(?:\s*(?:translate|rotate|scale)\(\s*-?(?:\d+\.?\d*|\.\d+)(?:[\s,]+-?(?:\d+\.?\d*|\.\d+)){0,2}\s*\))+$/
const LINECAP_VALUES = new Set(['butt', 'round', 'square'])
const LINEJOIN_VALUES = new Set(['miter', 'round', 'bevel'])
const FILL_RULE_VALUES = new Set(['nonzero', 'evenodd'])

export class ContentError extends Error {
  constructor(code, message, details = null) {
    super(message)
    this.name = 'ContentError'
    this.code = code
    if (details !== null) this.details = details
  }
}

function validateAttributeValue(tagName, attrName, value) {
  if (tagName === 'svg' && attrName === 'xmlns') {
    if (value !== EXPECTED_XMLNS) {
      return { ok: false, code: 'invalid-xmlns', reason: `svg xmlns must be "${EXPECTED_XMLNS}"` }
    }
    return { ok: true }
  }

  if (FORBIDDEN_REF_RE.test(value)) {
    return {
      ok: false,
      code: 'forbidden-reference',
      reason: `Attribute "${attrName}" on <${tagName}> contains a forbidden reference or embedded data`,
    }
  }

  if (tagName === 'svg' && attrName === 'viewBox') {
    if (value !== EXPECTED_VIEWBOX) {
      return { ok: false, code: 'invalid-viewbox', reason: `svg viewBox must be "${EXPECTED_VIEWBOX}"` }
    }
    return { ok: true }
  }

  if (tagName === 'svg' && (attrName === 'width' || attrName === 'height')) {
    if (value !== EXPECTED_SIZE) {
      return {
        ok: false,
        code: 'invalid-dimensions',
        reason: `svg ${attrName} must be "${EXPECTED_SIZE}" when specified`,
      }
    }
    return { ok: true }
  }

  if (COLOR_ATTRS.has(attrName)) {
    if (value !== 'none' && !HEX_COLOR_RE.test(value)) {
      return {
        ok: false,
        code: 'invalid-attribute-value',
        reason: `Attribute "${attrName}" on <${tagName}> must be "none" or a hex color`,
      }
    }
    return { ok: true }
  }

  if (NON_NEGATIVE_NUM_ATTRS.has(attrName)) {
    if (!NUMBER_RE.test(value) || Number(value) < 0) {
      return {
        ok: false,
        code: 'invalid-attribute-value',
        reason: `Attribute "${attrName}" on <${tagName}> must be a non-negative number`,
      }
    }
    return { ok: true }
  }

  if (SIGNED_NUM_ATTRS.has(attrName)) {
    if (!NUMBER_RE.test(value)) {
      return {
        ok: false,
        code: 'invalid-attribute-value',
        reason: `Attribute "${attrName}" on <${tagName}> must be a number`,
      }
    }
    return { ok: true }
  }

  if (OPACITY_ATTRS.has(attrName)) {
    const n = Number(value)
    if (!NUMBER_RE.test(value) || n < 0 || n > 1) {
      return {
        ok: false,
        code: 'invalid-attribute-value',
        reason: `Attribute "${attrName}" on <${tagName}> must be between 0 and 1`,
      }
    }
    return { ok: true }
  }

  if (attrName === 'stroke-linecap') {
    if (!LINECAP_VALUES.has(value)) {
      return { ok: false, code: 'invalid-attribute-value', reason: `Invalid stroke-linecap "${value}"` }
    }
    return { ok: true }
  }

  if (attrName === 'stroke-linejoin') {
    if (!LINEJOIN_VALUES.has(value)) {
      return { ok: false, code: 'invalid-attribute-value', reason: `Invalid stroke-linejoin "${value}"` }
    }
    return { ok: true }
  }

  if (attrName === 'fill-rule') {
    if (!FILL_RULE_VALUES.has(value)) {
      return { ok: false, code: 'invalid-attribute-value', reason: `Invalid fill-rule "${value}"` }
    }
    return { ok: true }
  }

  if (attrName === 'd') {
    if (value.trim() === '' || !PATH_DATA_RE.test(value)) {
      return { ok: false, code: 'invalid-attribute-value', reason: 'Invalid path data in attribute "d"' }
    }
    return { ok: true }
  }

  if (attrName === 'points') {
    if (value.trim() === '' || !POINTS_RE.test(value)) {
      return { ok: false, code: 'invalid-attribute-value', reason: 'Invalid polygon points attribute' }
    }
    return { ok: true }
  }

  if (attrName === 'transform') {
    if (!TRANSFORM_RE.test(value)) {
      return {
        ok: false,
        code: 'invalid-attribute-value',
        reason: 'Transform may only use numeric translate(), rotate(), or scale()',
      }
    }
    return { ok: true }
  }

  return { ok: false, code: 'forbidden-attribute', reason: `Attribute "${attrName}" is not allowed` }
}

function parseAttributes(tagName, attrSource) {
  const attrs = new Map()
  let i = 0
  const len = attrSource.length

  while (i < len) {
    while (i < len && /\s/.test(attrSource[i])) i++
    if (i >= len) break

    const nameStart = i
    while (i < len && /[a-zA-Z0-9_:-]/.test(attrSource[i])) i++
    const name = attrSource.slice(nameStart, i)
    if (name === '') {
      return { ok: false, code: 'invalid-svg-syntax', reason: `Malformed attribute on <${tagName}>` }
    }

    while (i < len && /\s/.test(attrSource[i])) i++
    if (i >= len || attrSource[i] !== '=') {
      return { ok: false, code: 'invalid-svg-syntax', reason: `Expected "=" after attribute "${name}" on <${tagName}>` }
    }
    i++
    while (i < len && /\s/.test(attrSource[i])) i++

    if (i >= len || (attrSource[i] !== '"' && attrSource[i] !== "'")) {
      return { ok: false, code: 'invalid-svg-syntax', reason: `Attribute "${name}" on <${tagName}> must be quoted` }
    }
    const quote = attrSource[i++]
    const valStart = i
    while (i < len && attrSource[i] !== quote) i++
    if (i >= len) {
      return { ok: false, code: 'invalid-svg-syntax', reason: `Unterminated attribute "${name}" on <${tagName}>` }
    }
    const value = attrSource.slice(valStart, i)
    i++

    // Require whitespace or end-of-tag after a closing quote.
    if (i < len && !/\s/.test(attrSource[i])) {
      return { ok: false, code: 'invalid-svg-syntax', reason: `Missing space after attribute "${name}" on <${tagName}>` }
    }

    if (attrs.has(name)) {
      return { ok: false, code: 'duplicate-attribute', reason: `Duplicate attribute "${name}" on <${tagName}>` }
    }

    const lower = name.toLowerCase()
    if (lower.startsWith('on') || name.includes(':')) {
      return { ok: false, code: 'forbidden-attribute', reason: `Forbidden attribute "${name}" on <${tagName}>` }
    }

    const specific = ELEMENT_SPECIFIC_ATTRS[tagName]
    if (!PRESENTATION_ATTRS.has(name) && !specific.has(name)) {
      return { ok: false, code: 'forbidden-attribute', reason: `Attribute "${name}" is not allowed on <${tagName}>` }
    }

    const valCheck = validateAttributeValue(tagName, name, value)
    if (!valCheck.ok) return valCheck

    attrs.set(name, value)
  }

  return { ok: true, attrs }
}

export function validateSvg(source, { maxBytes = MAX_SVG_BYTES } = {}) {
  let text
  let bytes
  if (typeof source === 'string') {
    text = source
    bytes = Buffer.byteLength(text, 'utf8')
  } else if (Buffer.isBuffer(source)) {
    bytes = source.length
    text = source.toString('utf8')
  } else {
    return { ok: false, code: 'invalid-svg-type', reason: 'SVG source must be a string or Buffer' }
  }

  if (bytes === 0 || text.trim() === '') {
    return { ok: false, code: 'svg-empty', reason: 'SVG file is empty' }
  }
  if (bytes > maxBytes) {
    return { ok: false, code: 'svg-too-large', reason: `SVG exceeds ${maxBytes} bytes (${bytes} bytes)` }
  }
  if (CONTROL_CHAR_RE.test(text)) {
    return { ok: false, code: 'invalid-svg-syntax', reason: 'SVG contains forbidden control characters' }
  }
  if (text.includes('<!') || text.includes('<?')) {
    return {
      ok: false,
      code: 'forbidden-construct',
      reason: 'SVG must not contain declarations, comments, CDATA, or processing instructions',
    }
  }
  if (text.includes('&')) {
    return { ok: false, code: 'forbidden-entity', reason: 'SVG must not contain XML entities or "&"' }
  }

  const stack = []
  let sawRoot = false
  let rootClosed = false
  let drawableCount = 0
  let i = 0
  const len = text.length

  while (i < len) {
    const lt = text.indexOf('<', i)
    if (lt === -1) {
      const trailing = text.slice(i)
      if (trailing.trim() !== '') {
        return { ok: false, code: 'forbidden-text', reason: 'SVG must not contain text content' }
      }
      break
    }

    const between = text.slice(i, lt)
    if (between.trim() !== '') {
      return { ok: false, code: 'forbidden-text', reason: 'SVG must not contain text content' }
    }
    if (between.includes('>')) {
      return { ok: false, code: 'invalid-svg-syntax', reason: 'Unexpected ">" outside a tag' }
    }

    // Find the matching '>' outside quoted attribute values.
    let gt = -1
    let inQuote = null
    for (let j = lt + 1; j < len; j++) {
      const ch = text[j]
      if (inQuote) {
        if (ch === inQuote) inQuote = null
      } else if (ch === '"' || ch === "'") {
        inQuote = ch
      } else if (ch === '<') {
        return { ok: false, code: 'invalid-svg-syntax', reason: 'Unexpected "<" inside a tag' }
      } else if (ch === '>') {
        gt = j
        break
      }
    }
    if (gt === -1) {
      return { ok: false, code: 'invalid-svg-syntax', reason: 'Unclosed "<" tag' }
    }

    const rawTag = text.slice(lt + 1, gt)
    i = gt + 1

    if (rawTag.startsWith('/')) {
      const closeName = rawTag.slice(1).trim()
      if (!/^[a-zA-Z][a-zA-Z0-9-]*$/.test(closeName)) {
        return { ok: false, code: 'invalid-svg-syntax', reason: `Invalid closing tag "</${rawTag.slice(1)}>"` }
      }
      if (stack.length === 0 || stack[stack.length - 1] !== closeName) {
        return { ok: false, code: 'invalid-svg-syntax', reason: `Mismatched closing tag "</${closeName}>"` }
      }
      stack.pop()
      if (stack.length === 0) rootClosed = true
      continue
    }

    if (rootClosed) {
      return { ok: false, code: 'invalid-svg-syntax', reason: 'SVG must have a single root element' }
    }

    let selfClosing = false
    let body = rawTag
    if (body.endsWith('/')) {
      selfClosing = true
      body = body.slice(0, -1)
    }

    const tagMatch = /^([a-zA-Z][a-zA-Z0-9_:-]*)(?:\s([\s\S]*))?$/.exec(body)
    if (!tagMatch) {
      return { ok: false, code: 'invalid-svg-syntax', reason: `Malformed tag "<${rawTag}>"` }
    }

    const tagName = tagMatch[1]
    const attrSource = tagMatch[2] ?? ''

    if (!ALLOWED_SVG_ELEMENTS.has(tagName)) {
      return { ok: false, code: 'forbidden-element', reason: `Element <${tagName}> is not allowed` }
    }

    if (!sawRoot) {
      if (tagName !== 'svg') {
        return { ok: false, code: 'invalid-root', reason: `Root element must be <svg>, got <${tagName}>` }
      }
      sawRoot = true
    } else if (tagName === 'svg') {
      return { ok: false, code: 'nested-svg', reason: 'Nested <svg> elements are not allowed' }
    }

    const parsedAttrs = parseAttributes(tagName, attrSource)
    if (!parsedAttrs.ok) return parsedAttrs

    if (tagName === 'svg') {
      if (parsedAttrs.attrs.get('xmlns') !== EXPECTED_XMLNS) {
        return { ok: false, code: 'invalid-xmlns', reason: `Root <svg> must set xmlns="${EXPECTED_XMLNS}"` }
      }
      if (parsedAttrs.attrs.get('viewBox') !== EXPECTED_VIEWBOX) {
        return { ok: false, code: 'invalid-viewbox', reason: `Root <svg> must set viewBox="${EXPECTED_VIEWBOX}"` }
      }
    }

    if (DRAWABLE_ELEMENTS.has(tagName)) {
      drawableCount++
    }

    if (!selfClosing) {
      stack.push(tagName)
    } else if (stack.length === 0) {
      rootClosed = true
    }
  }

  if (!sawRoot || !rootClosed || stack.length > 0) {
    return { ok: false, code: 'invalid-svg-syntax', reason: 'SVG has unclosed or missing root element' }
  }
  if (drawableCount === 0) {
    return { ok: false, code: 'empty-svg', reason: 'SVG must draw at least one shape' }
  }

  return { ok: true, bytes }
}

function readRegularFileOrThrow(filePath, code) {
  let stat
  try {
    stat = fs.lstatSync(filePath)
  } catch (err) {
    throw new ContentError(code, `Cannot read "${filePath}": ${err.message}`)
  }
  if (!stat.isFile()) {
    throw new ContentError(code, `Expected a regular file at "${filePath}"`)
  }
  return fs.readFileSync(filePath)
}

export function loadContent({
  artDir = DEFAULT_ART_DIR,
  packsDir = DEFAULT_PACKS_DIR,
  avatars = DEFAULT_AVATARS,
  kidsPackId = KIDS_PACK_ID,
  maxSvgBytes = MAX_SVG_BYTES,
  maxTotalSvgBytes = MAX_TOTAL_SVG_BYTES,
} = {}) {
  const avatarCheck = validateAvatars(avatars)
  if (!avatarCheck.ok) {
    throw new ContentError('invalid-avatars', avatarCheck.message)
  }
  const avatarList = avatarCheck.avatars
  const avatarSet = new Set(avatarList)

  // 1. Load and strictly validate every SVG in artDir.
  let artNames
  try {
    artNames = fs.readdirSync(artDir).sort()
  } catch (err) {
    throw new ContentError('art-dir-unreadable', `Cannot read art directory "${artDir}": ${err.message}`)
  }

  const art = new Map()
  const artBytes = new Map()
  let totalArtBytes = 0

  for (const name of artNames) {
    if (!name.endsWith('.svg')) continue
    const key = name.slice(0, -4)
    if (!KEY_RE.test(key)) {
      throw new ContentError('invalid-art-key', `Invalid art filename "${name}"`)
    }
    const filePath = path.join(artDir, name)
    const raw = readRegularFileOrThrow(filePath, 'invalid-art-file')
    const svgCheck = validateSvg(raw, { maxBytes: maxSvgBytes })
    if (!svgCheck.ok) {
      throw new ContentError(
        svgCheck.code,
        `Invalid SVG "${name}": ${svgCheck.reason}`,
        { file: name, key, reason: svgCheck.reason },
      )
    }
    totalArtBytes += svgCheck.bytes
    if (totalArtBytes > maxTotalSvgBytes) {
      throw new ContentError(
        'art-total-too-large',
        `Total SVG size exceeds ${maxTotalSvgBytes} bytes (${totalArtBytes} bytes)`,
        { totalArtBytes, maxTotalSvgBytes },
      )
    }
    art.set(key, raw.toString('utf8'))
    artBytes.set(key, svgCheck.bytes)
  }

  // Every required player avatar must have a valid SVG.
  for (const avatarKey of avatarList) {
    if (!art.has(avatarKey)) {
      throw new ContentError(
        'missing-avatar-art',
        `Missing required avatar picture "${avatarKey}.svg"`,
        { avatarKey },
      )
    }
  }

  // 2. Load and validate each pack independently.
  let packNames
  try {
    packNames = fs.readdirSync(packsDir).sort()
  } catch (err) {
    throw new ContentError('packs-dir-unreadable', `Cannot read packs directory "${packsDir}": ${err.message}`)
  }

  const packsById = new Map()
  const rejectedPacks = []

  for (const name of packNames) {
    if (!name.endsWith('.json')) continue
    const expectedId = name.slice(0, -5)
    const filePath = path.join(packsDir, name)

    let stat
    try {
      stat = fs.lstatSync(filePath)
    } catch (err) {
      rejectedPacks.push(Object.freeze({ file: name, id: expectedId, code: 'unreadable-pack', reason: err.message }))
      continue
    }
    if (!stat.isFile()) {
      rejectedPacks.push(Object.freeze({ file: name, id: expectedId, code: 'invalid-pack-file', reason: 'Pack must be a regular file' }))
      continue
    }

    let rawPack
    try {
      rawPack = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    } catch (err) {
      rejectedPacks.push(Object.freeze({ file: name, id: expectedId, code: 'invalid-json', reason: err.message }))
      continue
    }

    const packCheck = validatePack(rawPack)
    if (!packCheck.ok) {
      const reportedId = typeof rawPack?.id === 'string' && rawPack.id.trim() !== '' ? rawPack.id.trim() : expectedId
      rejectedPacks.push(Object.freeze({
        file: name,
        id: reportedId,
        code: packCheck.code,
        reason: packCheck.message,
      }))
      continue
    }

    const pack = packCheck.pack
    if (pack.id !== expectedId) {
      rejectedPacks.push(Object.freeze({
        file: name,
        id: pack.id,
        code: 'pack-id-mismatch',
        reason: `Pack id "${pack.id}" does not match filename "${name}"`,
      }))
      continue
    }

    if (packsById.has(pack.id)) {
      rejectedPacks.push(Object.freeze({
        file: name,
        id: pack.id,
        code: 'duplicate-pack-id',
        reason: `Duplicate pack id "${pack.id}"`,
      }))
      continue
    }

    let entryError = null
    for (const entry of pack.entries) {
      if (!KEY_RE.test(entry.key)) {
        entryError = { code: 'invalid-entry-key', reason: `Entry key "${entry.key}" is not a valid art key` }
        break
      }
      if (avatarSet.has(entry.key)) {
        entryError = { code: 'avatar-key-in-pack', reason: `Entry key "${entry.key}" is reserved for player avatars` }
        break
      }
      if (!art.has(entry.key)) {
        entryError = { code: 'missing-art', reason: `Entry "${entry.key}" has no art file "${entry.key}.svg"` }
        break
      }
    }
    if (entryError) {
      rejectedPacks.push(Object.freeze({
        file: name,
        id: pack.id,
        code: entryError.code,
        reason: entryError.reason,
      }))
      continue
    }

    if (pack.id === kidsPackId && pack.kind !== 'kids') {
      rejectedPacks.push(Object.freeze({
        file: name,
        id: pack.id,
        code: 'invalid-kids-pack-kind',
        reason: `Kids pack "${pack.id}" must have kind "kids"`,
      }))
      continue
    }

    packsById.set(pack.id, pack)
  }

  const kidsPack = packsById.get(kidsPackId)
  if (!kidsPack) {
    const kidsFailure = rejectedPacks.find(r => r.file === `${kidsPackId}.json` || r.id === kidsPackId)
    if (kidsFailure) {
      throw new ContentError(
        'bad-kids-pack',
        `Kids pack "${kidsPackId}" failed validation (${kidsFailure.code}): ${kidsFailure.reason}`,
        kidsFailure,
      )
    }
    throw new ContentError(
      'missing-kids-pack',
      `Required kids pack "${kidsPackId}.json" was not found in "${packsDir}"`,
    )
  }

  // Keep kids' pack first, followed by any other valid packs in filename order.
  const orderedPacks = [kidsPack]
  for (const [id, pack] of packsById) {
    if (id !== kidsPackId) orderedPacks.push(pack)
  }

  return Object.freeze({
    avatars: avatarList,
    packs: Object.freeze(orderedPacks),
    packsById,
    kidsPack,
    art,
    artBytes,
    totalArtBytes,
    rejectedPacks: Object.freeze(rejectedPacks),
  })
}
