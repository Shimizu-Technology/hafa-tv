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
//   [s, c]   s is in front, and c waits until its time is over.
//
// So the first one named is in front, or was until a moment ago, and the second one never counts yet. One thing goes wrong:
// when b can't be drawn, the page asks for c a second later, and the report says [b, c] although a is still up. A photo that
// waited has to wait nearly as long as a photo stays, so one that moved up at once never came up.
const NEVER_CAME_UP_MS = 4_000

export function playedPhotos({ ran }) {
  const last = new Map() // Photo to when it was last in front, by the clock nobody can set.
  const asked = new Set() // The last few that somebody asked for. These come and go early.
  let front = null
  let failed = null // The one that's named first and never came up.
  let ahead = null // { id, since }

  // `photos` are the ids in the report, `age` how old it is, `stays` how long a photo stays and `wanted` the photo somebody
  // asked for last. No report: nothing is in front.
  function hear({ photos = [], age = 0, stays = 0, wanted = null } = {}) {
    const time = ran()
    if (wanted && !asked.has(wanted)) {
      asked.add(wanted)
      if (asked.size > 4) asked.delete(asked.values().next().value)
    }
    const [first, second = null] = photos
    if (!first) {
      front = failed = ahead = null
      return
    }
    if (first !== front && first !== failed) {
      const early = second && front && ahead?.id === first && time - ahead.since < Math.min(NEVER_CAME_UP_MS, stays / 2)
      if (early && !asked.has(first) && !asked.has(front)) failed = first
      else {
        front = first
        failed = null
      }
    } else if (first === front) failed = null
    if (ahead?.id !== second) ahead = second && { id: second, since: time }
    const at = time - age
    if (!(last.get(front) >= at)) last.set(front, at)
  }

  return {
    hear,
    front: () => front,
    // Newest first: { id, ago } with the one in front among them.
    list() {
      const time = ran()
      return [...last].sort((a, b) => b[1] - a[1]).map(([id, at]) => ({ id, ago: Math.max(0, Math.round(time - at)) }))
    },
    // It isn't in the library any more.
    forget(id) { last.delete(id) }
  }
}
