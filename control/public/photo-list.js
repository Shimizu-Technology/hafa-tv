// What the server says about the photos, kept up to date, and how a screen of photos says what happened.
// For Library and To check. The numbers and the picture of the TV in the frame come from the same answers (`tell`).

export function formatAlbumNameList(names) {
  if (!names.length) return ''
  if (names.length === 1) return names[0]
  if (names.length === 2) return names[0] + ' and ' + names[1]
  if (names.length === 3) return names[0] + ', ' + names[1] + ' and ' + names[2]
  return names[0] + ', ' + names[1] + ' and ' + (names.length - 2) + ' more albums'
}

export function showingAlbumsText(data) {
  if (data?.choice?.mode !== 'albums') return null
  const names = (data.albums ?? []).filter(album => album.onTv).map(album => album.name)
  return names.length ? formatAlbumNameList(names) : null
}

const photoStates = ['shown', 'hidden', 'waiting', 'skipped', 'deleted']

// refresh('after') is for when something has just changed: a list that's on its way doesn't have it yet, so one more follows.
//   isCurrent()         whether the screen is still there
//   onData(mode)        a new list is in `data`. `mode` is what refresh() was asked for.
//   onFailed(error)     it couldn't be read. `data` is what it was.
export function photoList({ read, isCurrent, tell, onData, onFailed, onAccessLost }) {
  let data = null
  let index = new Map()
  let sequence = 0
  let answered = 0 // Which request the list in `data` is the answer to.
  let refreshing = false
  let again = false
  let oldUntil = 0 // Answers that were asked for up to this one don't say what's on the TV now.
  let old = false

  const all = () => data ? photoStates.flatMap(state => data[state] ?? []) : []
  function reindex() { index = new Map(all().map(photo => [photo.id, photo])) }

  async function refresh(mode = 'background') {
    if (!isCurrent()) return
    if (refreshing && sequence > oldUntil && (mode === 'background' || mode === 'after')) {
      if (mode === 'after') again = true
      return
    }
    again = false
    const turn = ++sequence
    const latest = () => isCurrent() && sequence === turn
    refreshing = true
    try {
      const answer = await read('/api/photos', latest)
      if (!latest()) return
      data = answer
      answered = turn
      if (turn > oldUntil) old = false
      reindex()
      tell({ list: data, failed: null })
      onData(mode)
      return data
    } catch (error) {
      if (!latest()) return
      if (error.message === 'access-denied') await onAccessLost()
      else onFailed(error)
    } finally {
      if (latest()) {
        refreshing = false
        if (again) void refresh()
      }
    }
  }

  // Puts the server's answer about these photos in the list. A state without a list takes the photo off it.
  function update(results) {
    const leaving = new Set()
    const arriving = new Map()
    for (const result of results) {
      const current = index.get(result.id)
      if (!current || result.version < current.version) continue
      if (current.state === result.state) {
        Object.assign(current, result)
        if (!result.sentAgain) delete current.sentAgain
        continue
      }
      leaving.add(current)
      if (!data[result.state]) continue
      const updated = { ...current, ...result, inRotation: result.state === 'shown' && !current.fileMissing, onTV: false }
      if (!result.sentAgain) delete updated.sentAgain
      if (result.state === 'deleted') {
        updated.daysLeft ??= 30
        delete updated.game // Deleting ends its place in the games, also if it's restored.
      } else delete updated.daysLeft
      arriving.set(result.state, [...(arriving.get(result.state) ?? []), updated])
    }
    if (!leaving.size) return
    for (const state of photoStates) {
      if (!data[state]) continue
      const kept = data[state].filter(photo => !leaving.has(photo))
      const added = arriving.get(state) ?? []
      const direction = ['waiting', 'skipped'].includes(state) ? 1 : -1
      data[state] = [...added, ...kept]
      // Recently deleted has the latest deletion first.
      if (added.length && state !== 'deleted') data[state].sort((a, b) => direction * (a.added - b.added || a.id.localeCompare(b.id)))
    }
    reindex()
  }

  // The answer to photos going into an album or out of it.
  function updateAlbums({ choice, albums, album, removing, changed }) {
    data.choice = choice
    data.albums = albums
    for (const id of changed) {
      const photo = index.get(id)
      if (!photo) continue
      const others = (photo.albums ?? []).filter(other => other !== album)
      photo.albums = removing ? others : [...others, album]
    }
  }

  return {
    refresh, update, updateAlbums, all,
    get data() { return data },
    // The last request that went out, and the one the list came with. A list is newer than something that was heard when
    // it was asked for after that.
    get asked() { return sequence },
    get answered() { return answered },
    find: id => index.get(id),
    // The screen went off. What's on the TV counts again with an answer that was asked for afterwards.
    growOld() {
      oldUntil = sequence
      old = true
    },
    isOld: () => old,
    // Takes what only an editor may see off the page, before the next list arrives.
    forgetPrivate() {
      sequence++
      refreshing = false
      if (!data) return
      data = { shown: data.shown.map(({ albums, plays, addedBy, fromLibrary, sentAgain, game, takenYear, ...photo }) => photo) }
      reindex()
    }
  }
}

// What happened goes in the toast, and what stays wrong in the strip. A line goes when it's no longer true (`valid`).
//   paused()   whether a line with a button waits, because its button would be in the way of what somebody does now
//   trouble()  what stays wrong, or ''
export function photoMessages({ toast, strip, isCurrent, paused = () => false, trouble }) {
  let message = null
  let said = null
  let shown = null

  function render() {
    const next = message?.action && paused() ? null : message
    if (said !== next) {
      said = next
      shown?.close()
      shown = next ? toast({
        text: next.text, action: next.action, tone: next.tone, stays: true, // It goes when the message does.
        onClose() { if (message === next && said === next) message = said = null }
      }) : null
    }
    strip(trouble())
  }

  function say(text, { valid = () => true, action = null, checking = false, tone } = {}) {
    const next = message = text ? { text, valid, action, checking, tone } : null
    render()
    if (next) setTimeout(() => {
      if (isCurrent() && message === next && !checking) say('')
    }, action ? 10_000 : 6000)
  }

  return {
    say, render,
    current: () => message,
    // A new list is here: whatever was only being checked is known now.
    settle() {
      if (message?.checking) return say('The change couldn’t be confirmed. The list is up to date.')
      if (message && !message.valid()) message = null
      render()
    },
    stop() { shown?.close() }
  }
}

export const slowText = (problem, sending) => navigator.onLine === false ? problem.offline
  : sending ? 'Your connection is slow. Still sending…' : 'Can’t reach Hafa TV. Trying again…'
