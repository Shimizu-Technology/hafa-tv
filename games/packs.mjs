// Pure pack validation, avatar catalog, room code and player name helpers.
//
// Interface for callers:
// - CODE_ALPHABET, CODE_LENGTH, DEFAULT_AVATARS, MAX_NAME_LENGTH, MIN_PACK_ENTRIES
// - generateRoomCode(random): 4-letter code from CODE_ALPHABET (no vowels/Y)
// - normalizeRoomCode(value): uppercase 4-letter code or null
// - validateName(value): { ok: true, name: string | null } | { ok: false, code: 'invalid-name' }
// - cleanText(value, letters): what a player typed, tidied, or null when it isn't allowed
// - validatePack(rawPack): { ok: true, pack } | { ok: false, code, message }
//   Validated pack has { id, title, kind: 'kids' | 'words', entries, byKey, avoidMap }
//   where avoidMap is symmetric (A avoids B <=> B avoids A) and every entry has >= 3 fair wrong choices.
// - validatePacks(rawPacks): { ok: true, packs: Map<id, pack> } | { ok: false, code, message }
// - shuffle(items, random): returns a new Fisher-Yates shuffled array
// - pickQuestionChoices(pack, answerKey, random): returns { choices, answerIndex } with 4 fair choices

export const CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ'
export const CODE_LENGTH = 4
export const AVATAR_COUNT = 12
export const MIN_PACK_ENTRIES = 12
export const MIN_WRONG_CHOICES = 3
export const CHOICE_COUNT = 4
export const MAX_NAME_LENGTH = 12
const MAX_RAW_NAME_UNITS = 256

export const DEFAULT_AVATARS = Object.freeze([
  'avatar-01', 'avatar-02', 'avatar-03', 'avatar-04',
  'avatar-05', 'avatar-06', 'avatar-07', 'avatar-08',
  'avatar-09', 'avatar-10', 'avatar-11', 'avatar-12',
])

const CODE_RE = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`)
// Letters, combining marks, ASCII/Unicode decimal digits, ASCII space, ', -, .
const ALLOWED_NAME_RE = /^[\p{L}\p{M}\p{Nd} '\-.]+$/u
const HAS_LETTER_OR_DIGIT_RE = /[\p{L}\p{Nd}]/u
const STARTS_WITH_MARK_RE = /^\p{M}/u
const TOO_MANY_MARKS_RE = /\p{M}{3,}/u
const FORBIDDEN_NAME_RE = /[\p{C}\p{Bidi_Control}\p{Default_Ignorable_Code_Point}\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/u

export function randomIndex(max, random) {
  if (!Number.isInteger(max) || max <= 0) throw new RangeError('max must be a positive integer')
  if (typeof random !== 'function') throw new TypeError('random source must be a function')
  const r = random()
  if (typeof r !== 'number' || !Number.isFinite(r) || r < 0 || r >= 1) {
    throw new RangeError('random source must return a number in [0, 1)')
  }
  return Math.floor(r * max)
}

export function shuffle(items, random) {
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1, random)
    const tmp = copy[i]
    copy[i] = copy[j]
    copy[j] = tmp
  }
  return copy
}

export function generateRoomCode(random) {
  let code = ''
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_ALPHABET[randomIndex(CODE_ALPHABET.length, random)]
  }
  return code
}

export function normalizeRoomCode(value) {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toUpperCase()
  return CODE_RE.test(normalized) ? normalized : null
}

export function validateName(value) {
  if (value === null || value === '') return { ok: true, name: null }
  if (typeof value !== 'string' || value.length > MAX_RAW_NAME_UNITS) {
    return { ok: false, code: 'invalid-name' }
  }
  if (FORBIDDEN_NAME_RE.test(value)) {
    return { ok: false, code: 'invalid-name' }
  }
  const nfc = value.normalize('NFC')
  // Trim only ASCII spaces; reject tabs, newlines, NBSP, etc.
  const trimmed = nfc.replace(/^ +| +$/g, '')
  if (trimmed.length === 0) return { ok: false, code: 'invalid-name' }
  if ([...trimmed].length > MAX_NAME_LENGTH) return { ok: false, code: 'invalid-name' }
  if (STARTS_WITH_MARK_RE.test(trimmed)) return { ok: false, code: 'invalid-name' }
  if (TOO_MANY_MARKS_RE.test(trimmed) || TOO_MANY_MARKS_RE.test(trimmed.normalize('NFD'))) {
    return { ok: false, code: 'invalid-name' }
  }
  if (!ALLOWED_NAME_RE.test(trimmed) || !HAS_LETTER_OR_DIGIT_RE.test(trimmed)) {
    return { ok: false, code: 'invalid-name' }
  }
  return { ok: true, name: trimmed }
}

// Counted in code points, so 30 letters are never more than 120 bytes.
export function cleanText(value, letters) {
  if (typeof value !== 'string' || value.length > letters * 8 || FORBIDDEN_NAME_RE.test(value) || /[\p{Zl}\p{Zp}]/u.test(value)) {
    return null
  }
  const text = value.normalize('NFC').replace(/\p{Zs}+/gu, ' ').trim()
  if ([...text].length > letters || !HAS_LETTER_OR_DIGIT_RE.test(text)) return null
  if (STARTS_WITH_MARK_RE.test(text) || TOO_MANY_MARKS_RE.test(text) || TOO_MANY_MARKS_RE.test(text.normalize('NFD'))) return null
  return text
}

export function validateAvatars(avatars) {
  if (!Array.isArray(avatars) || avatars.length !== AVATAR_COUNT) {
    return { ok: false, code: 'invalid-avatars', message: `Expected exactly ${AVATAR_COUNT} avatars` }
  }
  const seen = new Set()
  for (const id of avatars) {
    if (typeof id !== 'string' || id.trim() === '' || seen.has(id)) {
      return { ok: false, code: 'invalid-avatars', message: 'Avatar ids must be unique non-empty strings' }
    }
    seen.add(id)
  }
  return { ok: true, avatars: Object.freeze([...avatars]) }
}

export function validatePack(rawPack) {
  if (!rawPack || typeof rawPack !== 'object' || Array.isArray(rawPack)) {
    return { ok: false, code: 'invalid-pack', message: 'Pack must be an object' }
  }
  const { id, title, kind, entries } = rawPack
  if (typeof id !== 'string' || id.trim() === '') {
    return { ok: false, code: 'invalid-pack-id', message: 'Pack id must be a non-empty string' }
  }
  if (kind !== 'kids' && kind !== 'words') {
    return { ok: false, code: 'invalid-pack-kind', message: 'Pack kind must be "kids" or "words"' }
  }
  if (!Array.isArray(entries) || entries.length < MIN_PACK_ENTRIES) {
    return {
      ok: false,
      code: 'too-few-entries',
      message: `Pack "${id}" needs at least ${MIN_PACK_ENTRIES} entries`,
    }
  }

  const normalizedEntries = []
  const byKey = new Map()
  const seenWords = new Set()

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, code: 'invalid-entry', message: 'Pack entry must be an object' }
    }
    const { key, word, avoid = [] } = entry
    if (typeof key !== 'string' || key.trim() === '') {
      return { ok: false, code: 'invalid-entry-key', message: 'Entry key must be a non-empty string' }
    }
    if (byKey.has(key)) {
      return { ok: false, code: 'duplicate-key', message: `Duplicate entry key "${key}"` }
    }
    if (kind === 'words') {
      if (typeof word !== 'string' || word.trim() === '') {
        return { ok: false, code: 'missing-word', message: `Word pack entry "${key}" needs a word` }
      }
      const lowerWord = word.trim().toLowerCase()
      if (seenWords.has(lowerWord)) {
        return { ok: false, code: 'duplicate-word', message: `Duplicate word "${word}" in pack "${id}"` }
      }
      seenWords.add(lowerWord)
    } else if (word !== undefined && typeof word !== 'string') {
      return { ok: false, code: 'invalid-word', message: `Entry "${key}" word must be a string` }
    }
    if (!Array.isArray(avoid) || avoid.some(other => typeof other !== 'string' || other.trim() === '')) {
      return { ok: false, code: 'invalid-avoid', message: `Entry "${key}" avoid must be an array of keys` }
    }
    const clean = Object.freeze({
      key,
      ...(word !== undefined ? { word: word.trim() } : {}),
      avoid: Object.freeze([...new Set(avoid)]),
    })
    normalizedEntries.push(clean)
    byKey.set(key, clean)
  }

  // Build symmetric avoid map: if A avoids B, then B also avoids A.
  const avoidMap = new Map()
  for (const entry of normalizedEntries) {
    avoidMap.set(entry.key, new Set())
  }
  for (const entry of normalizedEntries) {
    for (const otherKey of entry.avoid) {
      if (!byKey.has(otherKey)) {
        return {
          ok: false,
          code: 'unknown-avoid-key',
          message: `Entry "${entry.key}" avoids unknown key "${otherKey}"`,
        }
      }
      if (otherKey === entry.key) {
        return {
          ok: false,
          code: 'self-avoid',
          message: `Entry "${entry.key}" cannot avoid itself`,
        }
      }
      avoidMap.get(entry.key).add(otherKey)
      avoidMap.get(otherKey).add(entry.key)
    }
  }

  // Check that every entry still has at least 3 fair wrong choices.
  const total = normalizedEntries.length
  for (const entry of normalizedEntries) {
    const blocked = avoidMap.get(entry.key).size
    const fairWrongCount = total - 1 - blocked
    if (fairWrongCount < MIN_WRONG_CHOICES) {
      return {
        ok: false,
        code: 'too-few-wrong-choices',
        message: `Entry "${entry.key}" has only ${fairWrongCount} fair wrong choices (needs ${MIN_WRONG_CHOICES})`,
      }
    }
  }

  const frozenAvoid = new Map()
  for (const [k, set] of avoidMap) {
    frozenAvoid.set(k, Object.freeze([...set]))
  }

  return {
    ok: true,
    pack: Object.freeze({
      id: id.trim(),
      title: typeof title === 'string' && title.trim() !== '' ? title.trim() : id.trim(),
      kind,
      entries: Object.freeze(normalizedEntries),
      byKey,
      avoidMap: frozenAvoid,
    }),
  }
}

export function validatePacks(rawPacks) {
  if (!Array.isArray(rawPacks) || rawPacks.length === 0) {
    return { ok: false, code: 'no-packs', message: 'At least one pack is required' }
  }
  const packs = new Map()
  for (const raw of rawPacks) {
    const result = validatePack(raw)
    if (!result.ok) return result
    if (packs.has(result.pack.id)) {
      return { ok: false, code: 'duplicate-pack-id', message: `Duplicate pack id "${result.pack.id}"` }
    }
    packs.set(result.pack.id, result.pack)
  }
  return { ok: true, packs }
}

export function pickQuestionChoices(pack, answerKey, random) {
  const answer = pack.byKey.get(answerKey)
  if (!answer) throw new Error(`Unknown answer key "${answerKey}"`)
  const blocked = new Set(pack.avoidMap.get(answerKey) ?? [])
  blocked.add(answerKey)
  const candidates = pack.entries.filter(entry => !blocked.has(entry.key))
  if (candidates.length < MIN_WRONG_CHOICES) {
    throw new Error(`Not enough fair wrong choices for "${answerKey}"`)
  }
  const distractors = shuffle(candidates, random).slice(0, MIN_WRONG_CHOICES)
  const choices = shuffle([answer, ...distractors], random)
  const answerIndex = choices.findIndex(entry => entry.key === answerKey)
  return { choices, answerIndex }
}

export function formatChoicesForPhone(choices, packKind) {
  if (packKind === 'kids') {
    return choices.map((entry, index) => ({ index, key: entry.key }))
  }
  return choices.map((entry, index) => ({ index, word: entry.word }))
}

export function formatChoicesForReveal(choices, packKind) {
  if (packKind === 'kids') {
    return choices.map((entry, index) => ({ index, key: entry.key }))
  }
  return choices.map((entry, index) => ({ index, key: entry.key, word: entry.word }))
}
