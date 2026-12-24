// What a person may do on Hafa TV. The server decides with this on every request,
// and the page uses the same file to show only what's allowed.

// The switches an owner can turn on and off for a member, in the order they're shown.
export const switches = ['photos', 'uploads', 'tv', 'games']

// What members could do on the TV before there were switches: open apps, go back to Hafa TV
// and write a message, but not pause or change the speed. Whoever has it keeps it until an
// owner changes it. Nobody new gets it.
export const earlierTv = 'tv-apps'

export const rightNames = [...switches, earlierTv]

export function can(person, need) {
  if (person?.role === 'owner') return true
  if (person?.role !== 'member') return false
  if (need === 'member') return true
  if (!rightNames.includes(need)) return false // "owner", or a word nobody knows.
  const rights = person.rights ?? []
  return rights.includes(need) || (need === earlierTv && rights.includes('tv'))
}

// A member's rights after one switch is turned on or off.
export function withRight(rights, right, on) {
  const next = new Set(rights)
  if (right === 'tv' || right === earlierTv) { // The older one is a part of the whole.
    next.delete('tv')
    next.delete(earlierTv)
  }
  if (on) next.add(right)
  else next.delete(right)
  return rightNames.filter(name => next.has(name))
}

// Every answer carries this line, so an open page notices a change at its next request.
export const accessLine = ({ role, rights = [] }) => [role, ...(role === 'member' ? rights : [])].join(' ')

export function readAccessLine(line) {
  const [role, ...rights] = line.split(' ')
  return { role, rights }
}
