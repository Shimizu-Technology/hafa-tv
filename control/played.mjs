// "Just played": which photos were in front on the TV, and when each last was. It's worked out from the TV's own report
// (status/now.json) and kept in memory only, so after a restart it starts empty.
//
// A newer TV service says itself which photo is in front. That is believed at once, and nothing below applies.
//
// An older one names one photo or two, and doesn't say which is which. proof.mjs writes it as it sends each photo, and the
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
//
// That is only said when it's certain. "Hide this photo" is about the one in front, so in any doubt the order in the report
// is believed: the first one named is in front. After a start, after a gap in the reports and with a new list of photos
// everything starts over, and the report is taken as it is.
const NEVER_CAME_UP_MS = 4_000
const STILL_NAMED_MS = 5_000 // How long the report may name one that's gone, after the one that was asked for is over.
const GAP_MS = 5_000 // The TV reports every two seconds. After a longer silence nobody knows what happened in it.
const SAYS_SO_MS = 3_000 // The TV speaks every two seconds.
const NEARLY_MS = 1_000 // A photo that has been up this close to its whole time may go any moment.

export function playedPhotos({ ran }) {
  const last = new Map() // Photo to when it was last in front, by the clock nobody can set.
  let front = null
  let upSince = null // When it was seen coming up. Null: it was there already.
  let latest = null // The same as `front`, and it stays when nothing is in front any more.
  let rose = null // The last request that came up,
  let over = null // and the last one after which something else was loaded.
  let showing = null // The photo that's in front because somebody asked for it, and only while it is.
  let gone = null // { id, at } of the one that made way for a photo somebody asked for.
  let failed = null // The one that's named first and never came up.
  let ahead = null // { id, since }. `since` is null when it was loaded already at the first look.
  let after = null // { front, list, id, since }: what comes after the one in front. `since` is when the report began to name another.
  let reported = null // { at, list, told } of the last report: when it was written, about which list, and whether it said what's in front.

  // `photos` are the ids in the report, `list` names the list of photos it's about, `age` how old it is, `stays` how long
  // a photo stays and `asked` the photo somebody asked for last: { id, request, heard }, with `heard` while the request
  // stands and the TV has read it. `told` is the one in front when the TV says it itself. No report: nothing is in front.
  function hear({ photos = [], list = null, age = 0, stays = 0, asked = null, told = null } = {}) {
    const time = ran()
    const at = time - age
    const [first, second = null] = photos
    if (!first) {
      front = failed = ahead = gone = showing = reported = after = null
      return
    }
    if (told) {
      reported = { told: true }
      // The TV loads the one after that as soon as the next one comes in, and only a moment later says that it's in front.
      // Until then the report names the old one and the one after the next, so the answer from before stands for that long.
      // When the old one is still in front after that, the TV has really chosen another, such as for one it can't draw.
      const at = photos.indexOf(told)
      const id = at < 0 ? null : photos[at + 1] ?? null
      if (!after?.id || after.front !== told || after.list !== list || after.id === id) after = { front: told, list, id, since: null }
      else if (after.since === null) after.since = time
      else if (time - after.since >= SAYS_SO_MS) after = { front: told, list, id, since: null }
      return isInFront(told, at)
    }
    after = null // Without the TV's own word the order doesn't say it for certain.
    const startsOver = !reported || reported.told || at - reported.at > GAP_MS || list !== reported.list
    reported = { at, list }
    if (startsOver) {
      failed = ahead = gone = showing = upSince = rose = null
      if (asked?.heard) over = asked.request // It may have been up meanwhile, and only wait for its ordinary turn now.
    }
    const before = front
    if (asked?.heard) {
      if (photos.includes(asked.id) && rose !== asked.request && over !== asked.request) {
        rose = asked.request
        if (asked.id === front) showing = front // It was up already, and stays longer now.
      } else if (rose === asked.request && second !== asked.id) over = asked.request
    }
    // Once it has been up, the same photo named second is only waiting for its ordinary turn.
    const comesUp = asked?.heard && asked.id === second && over !== asked.request
    if (comesUp || (gone?.id === first && (second === front || time - gone.at < STILL_NAMED_MS))) {
      if (comesUp) front = showing = second
      if (second === front) gone = { id: first, at: time }
      failed = null
    } else if (first !== front && first !== failed) {
      gone = null
      if (neverCameUp()) failed = first
      else {
        front = first
        failed = null
        // Taken back already, it's here because it was asked for only if it didn't wait for its turn.
        if (asked?.id === first && rose !== asked.request && (asked.heard || movedUpAtOnce())) {
          rose = asked.request
          showing = first
        }
      }
    } else if (first === front) failed = null
    if (front !== before) upSince = startsOver ? null : time
    if (front !== showing) showing = null
    if (ahead?.id !== second) ahead = second && { id: second, since: startsOver ? null : time }
    isInFront(front, at)

    function neverCameUp() {
      if (!second || !front) return false
      if (asked?.id === first && rose !== asked.request) return false // It comes up as soon as it's there.
      const stands = asked?.heard && asked.id === front
      if (front === showing && !stands) return false // Taken back, so the next one comes early.
      if (front !== showing && (upSince === null || time - upSince >= stays - NEARLY_MS)) return false
      return movedUpAtOnce()
    }
    function movedUpAtOnce() {
      return ahead?.id === first && ahead.since !== null && time - ahead.since < Math.min(NEVER_CAME_UP_MS, stays / 2)
    }
  }

  function isInFront(id, at) {
    front = latest = id
    if (!(last.get(id) >= at)) last.set(id, at)
  }

  return {
    hear,
    front: () => front,
    // The one that comes after it, or null while nobody can tell.
    next: () => after?.front === front ? after?.id ?? null : null,
    // The one in a report that may be old: what it says itself, or what was in front last, or else the first one named.
    lastOf: (photos, told) => front ?? told ?? (photos.includes(latest) ? latest : photos[0] ?? null),
    // Newest first: { id, ago } with the one in front among them.
    list() {
      const time = ran()
      return [...last].sort((a, b) => b[1] - a[1]).map(([id, at]) => ({ id, ago: Math.max(0, Math.round(time - at)) }))
    },
    // It isn't in the library any more.
    forget(id) { last.delete(id) }
  }
}
