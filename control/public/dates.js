// How the page writes a day: "December 25, 2026", "October 24, 5:32 AM", as the TV does. What happened here goes by
// Guam's clock. When a photo is from (`taken`) is the wall clock where it was taken, so that has no time zone.

const inGuam = options => new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'Pacific/Guam' })
const dayFormat = { year: 'numeric', month: 'long', day: 'numeric' }

export const guamDate = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Pacific/Guam' }) // 2026-12-25
export const guamTime = inGuam({ hour: 'numeric', minute: '2-digit' }) // 5:32 AM
export const guamWeekday = inGuam({ weekday: 'long', month: 'long', day: 'numeric' }) // Friday, December 25
export const fullDate = inGuam(dayFormat) // December 25, 2026
export const shortDate = inGuam({ month: 'long', day: 'numeric' }) // December 25

// By this phone's own clock, for the few things people read as "here", such as when an invite ends.
export const fullDateHere = new Intl.DateTimeFormat('en-US', dayFormat)
export const timeHere = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })

// The clock where somebody else is ('America/New_York'), or '' for a place this browser doesn't know.
export function timeThere(zone, time) {
  try { return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone }).format(time) } catch { return '' }
}

// Without the year while it's this year's.
export function shortDateSince(time, now) {
  return (guamDate.format(time).slice(0, 4) === guamDate.format(now).slice(0, 4) ? shortDate : fullDate).format(time)
}

const wallClock = options => new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' })
const TAKEN_FORMATS = {
  4: [wallClock({ year: 'numeric' })], 7: [wallClock({ year: 'numeric', month: 'long' })], 10: [wallClock(dayFormat)],
  16: [wallClock(dayFormat), wallClock({ hour: 'numeric', minute: '2-digit' })] // One format for both would put "at" between them.
}
export const monthNames = Array.from({ length: 12 }, (_, month) => wallClock({ month: 'long' }).format(Date.UTC(2000, month)))

// '2019-06-14T15:42', '2019-06-14', '2019-06' or '1994' in words, and '' for anything else.
export function takenWords(taken) {
  const time = new Date(taken?.length === 16 ? taken + 'Z' : taken)
  const formats = time.toJSON()?.startsWith(taken) && TAKEN_FORMATS[taken.length]
  return formats ? formats.map(format => format.format(time)).join(', ') : ''
}

// When a photo is from, or '' when nobody knows. The day it was saved to a phone only says about when.
export function takenText({ taken, takenHow }) {
  const words = takenWords(taken)
  return words && (takenHow === 'saved' ? 'Around ' : '') + words
}
