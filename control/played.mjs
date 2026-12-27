// "Just played": which photos were in front on the TV, and when each last was. It's worked out from the TV's own report
// (status/now.json) and kept in memory only, so after a restart it starts empty.
//
// The report names one photo or two, and doesn't say which is which. proof.mjs writes it as it sends each photo, and the
// page (home.cjs) loads one photo ahead. So the order of events is this, and played.test.mjs plays it with both of them:
//
//   [a]      a is the first one, or the only one there is. It comes up at once.
//   [a, b]   a is in front, b is loaded and waits for its turn.
//   [b, c]   b has come up and a is gone, and the page asked for c. For the second it takes to fade, b is up already
//            while the report still says [a, b].
//   [a, s]   s was asked for with "Show on TV". It comes up as soon as it's there, and b, which waited, was dropped.
//   [s, c]   s is in front, and c waits until its time is over. Once that's over, the report no longer names s.
//
// So the first one named is in front, or was until a moment ago, and the second one never counts yet, unless it was asked
// for and the TV has read the request (`asked.heard`): then a is gone, however long the report still names it first. One
// more thing goes wrong:
// when b can't be drawn, the page asks for c a second later, and the report says [b, c] although a is still up. A photo that
// waited has to wait nearly as long as a photo stays, so one that moved up at once never came up.
const NEVER_CAME_UP_MS = 4_000
const STILL_NAMED_MS = 5_000 // How long the report may name one that's gone, after the one that was asked for is over.

export function playedPhotos({ ran }) {
  const last = new Map() // Photo to when it was last in front, by the clock nobody can set.
  const wanted = new Set() // The last few that somebody asked for. These come and go early.
  let front = null
  let latest = null // The same, and it stays when nothing is in front any more.
  let rose = null // The last request that came up,
  let over = null // and the last one after which something else was loaded.
  let gone = null // { id, at } of the one that made way for a photo somebody asked for.
  let failed = null // The one that's named first and never came up.
  let ahead = null // { id, since }

  // `photos` are the ids in the report, `age` how old it is, `stays` how long a photo stays and `asked` the photo somebody
  // asked for last: { id, request, heard }, with `heard` while the request stands and the TV has read it. No report: nothing is in front.
  function hear({ photos = [], age = 0, stays = 0, asked = null } = {}) {
    const time = ran()
    if (asked && !wanted.has(asked.id)) {
      wanted.add(asked.id)
      if (wanted.size > 4) wanted.delete(wanted.values().next().value)
    }
    const [first, second = null] = photos
    if (!first) {
      front = failed = ahead = gone = null
      return
    }
    if (asked?.heard) {
      if (photos.includes(asked.id) && rose !== asked.request && over !== asked.request) rose = asked.request
      else if (rose === asked.request && second !== asked.id) over = asked.request
    }
    // Once it has been up, the same photo named second is only waiting for its ordinary turn.
    const comesUp = asked?.heard && asked.id === second && over !== asked.request
    if (comesUp || (gone?.id === first && (second === front || time - gone.at < STILL_NAMED_MS))) {
      if (comesUp) front = second
      if (second === front) gone = { id: first, at: time }
      failed = null
    } else if (first !== front && first !== failed) {
      gone = null
      const early = second && front && ahead?.id === first && time - ahead.since < Math.min(NEVER_CAME_UP_MS, stays / 2)
      if (early && !wanted.has(first) && !wanted.has(front)) failed = first
      else {
        front = first
        failed = null
      }
    } else if (first === front) failed = null
    if (ahead?.id !== second) ahead = second && { id: second, since: time }
    latest = front
    const at = time - age
    if (!(last.get(front) >= at)) last.set(front, at)
  }

  return {
    hear,
    front: () => front,
    // The one in a report that may be old: what was in front last, or else the first one named.
    lastOf: photos => front ?? (photos.includes(latest) ? latest : photos[0] ?? null),
    // Newest first: { id, ago } with the one in front among them.
    list() {
      const time = ran()
      return [...last].sort((a, b) => b[1] - a[1]).map(([id, at]) => ({ id, ago: Math.max(0, Math.round(time - at)) }))
    },
    // It isn't in the library any more.
    forget(id) { last.delete(id) }
  }
}
