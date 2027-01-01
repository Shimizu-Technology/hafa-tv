# The control page

Plain files that the browser loads as they are. No build step, no framework, nothing from outside, and no inline
styles or scripts (the server's content security policy refuses them). A new file also needs its line in `../http.mjs`,
in `index.html` if it's a style, and in the lists in `../control.test.mjs` and `../control-page.test.mjs`.

## Which file holds what

| File | What's in it |
| --- | --- |
| `control.js` | The frame: session, rights, the addresses and tabs, talking to the server, the sheet and the toast in use, the guard against double taps |
| `parts.js` | The parts all screens share |
| `dates.js` | How a day and a time are written, on every screen: "December 25, 2026", "October 24, 5:32 AM". No other file has a date format of its own |
| `tv-page.js`, `live.js` | TV, the first screen: what's on, what just played and what comes next, four doors (Add photos, Message, Apps, Remote), and the volume with TV off. A phone shows all of it without scrolling, and only the tabs are fixed: a second bar over the page jumps when the browser's own bars come and go. What there is to know for a moment (a tap that failed, somebody who wants in) stands where the small photos are, so nothing moves. With large text the parts stand under each other and the page scrolls (`text-size.test.mjs` looks at it in a real browser). No size of a word depends on the width of the screen. `live.js` is the picture. On a laptop this screen also stands on the left of every other one. **Remote** is a sheet that borrows the row with the volume |
| `settings-page.js`, `screen-settings.js` | Settings, behind the initial, for people who can manage: theme, speed, photo dates, what plays, and staying in the TV's own menu. `screen-settings.js` has their sheets, and the message, which TV opens |
| `photos-page.js` | The library, with Just added on top. With `photo-changes.js` (changing one or many, Undo, albums), `photo-date.js` (the sheet that says when a photo is from), `upload-page.js` (sending, and its strip) with its page of small pictures (`upload-pictures.js`), which opens over any screen, `dropped-photos.js` (what was dropped, folders too), `game-photos.js` |
| `check-page.js`, `review.js` | To check. `review.js` is the one line of photos, one at a time: the picture in front, the buttons and swipes, Undo, and what became of a choice. It also keeps the library's group of skipped photos. `check-page.js` is the page around it, and choosing many (`/check#many`) |
| `photo-grid.js`, `photo-select.js`, `photo-viewer.js` | A grid of photos, the bar while choosing, one photo over the whole screen. Below is how to use them |
| `show-now.js` | The open photo of Photos and of an album, with **Show on TV**: sending it, following it, and what to do when something else is on |
| `played-page.js` | Just played: the row on TV, and the page with all of them (`/played`), which also opens one photo (`/played#photo=<id>`) |
| `photo-list.js`, `photo-icons.js` | `/api/photos` kept up to date, the messages of a screen of photos, and the icons only photos need |
| `albums-look.js` | Albums for whoever doesn't edit photos: looking at them, and Show on TV. Nothing in it changes anything |
| `albums.js` | Every album and what the TV plays, one album (`/albums#album=<id>`), and adding photos to it (`&pick=1`) |
| `remote.js`, `tv-shared.js`, `tap-guard.js` | The TV's keys; what TV and Games share; the wait before a button counts, for TV and Games. The wait is for buttons that do something at the TV or can come up under a finger. A choice in a sheet has none, and what somebody changes there themselves goes through `guard.own`. A button in a sheet with a text field needs `withKeyboard`: a phone's keyboard moves the sheet. No tap is swallowed: a button that was only off for a moment counts at once, one that has to wait looks pale (always in a sheet and when it has just come up, with `showWaits` also when it changed on the page), one that came up through somebody's own tap on a tab is ready (`ownScreen`; the frame shows screens through `screenByTap`, so there `resetAll` does the same), and `onEarly` answers a tap that came just after the photo under it changed. The frame's guard against double taps (`control.js`) flashes a button whose tap it doesn't take |
| `tv-now.js` | What the TV service says is on, opening an app, going back to the photos with the question before it, and how long the TV may stay in its own menu (the pause). TV and Settings each have one |
| `games-page.js` | Play. The same list as on the TV and the phones in a game, with the same four filters: what this house plays ("Again?"), then camera, then phones. Before the first game there's only who plays and the filters. `.games-camera`, under the camera games' title, is the place for the row about the house's camera (`camera-row.js`). While the games are open on the TV, one panel says what's on, with the same three ways on as there (Pause, Another game, Back to photos) and who plays. A game that misses photos or words says so in a sheet, with the way to `/photos#games` for whoever edits photos. How far a player's thumb goes isn't here: everybody sets it on the phone they play with (`games/README.md`) |
| `house-people.js` | The people of the house: who's in tonight, over the games on Play or in the panel of the open games, and the sheets where somebody is written down, changed or taken off the list |
| `camera-row.js` | The house's camera: the row above the games on Play, and the sheet where it's added, changed or removed. On a phone that is the camera itself and came from its page, it leads back there when a camera game waits |
| `far-evening.js` | Family off island: what's known about the evening, for the row on Play, the line on TV and the number on Play, and its sheet (open, share the link, let in, take out, close). The frame has one and any screen opens it with `openEvening(opener)`. After a gap (a phone that slept, no connection) it gives up what it knew until the next answer, by the clock on the wall. It's asked about every second while it's on, seldom while it's closed, and hardly in a house without it. A guest's name and place are a stranger's words: text only, and between marks that keep their direction to themselves (`farName`) |
| `people-page.js`, `people.js` | People and invites, one person's special rights, the words for rights |
| `updates.js` | A page from before an update loads itself again when nobody loses anything by it, once for each version, and offers it in one line until then. A screen says with `wouldLose()`, in a sentence for whoever taps Reload, what would be gone |
| `sign-back.js` | A phone whose browser has stopped sending the sign-in cookie comes back by itself, with a key kept beside it (`control/README.md`, "Signed in") |
| `entry.js`, `away.js` | Joining, waiting, "this phone can't do this", no connection; the second address |
| `screen-height.js` | The height of the screen, held still while somebody scrolls. Sizes use `--screen`, never `svh` or `dvh` |
| `rights.js` | Who may do what. The server uses the same file |
| `base.css` | Every colour, size and distance, the shared parts, the frame |
| `entry.css`, `photos.css`, `albums.css`, `check.css`, `tv.css`, `games.css`, `people.css` | One area each. They use the names from `base.css` and no values of their own |

## A screen

`places` in `control.js` has every address with its screen, its tab and the right it needs. A screen is a function that
gets a context and gives back what the frame may call:

```js
export function exampleScreen({ main, node, api, awake, enterScreen }) {
  const heading = node('h1', 'Example')
  main.replaceChildren(heading)
  enterScreen(heading) // sets the title and the focus, now and each time somebody comes back
  const poll = setInterval(() => { if (awake()) void look() }, 3000)
  return { refresh: look, stop() { clearInterval(poll) } }
}
```

It's made the first time somebody opens it. **Going to another tab only hides it**, so its place, its text and what it
was sending stay. `main` is the screen's own element, not the page's.

What the frame calls (only `stop` is a must):

- `stop()`: the right is gone, or somebody else is signed in. Stop everything and keep nothing.
- `onShow(path)`, `onHide()`: it comes up, or another tab does. On hiding, drop questions that were only asked.
- `refresh({ changed })`: look again: on coming back to the tab or the phone, and after a change in `showDialog`.
- `onHashChange()`: another place on the same screen, such as one photo.
- `accessChanged()`: `viewer` has other rights now, and the screen is still allowed.
- `returnFocus(key)` or `fallbackFocus(key)`: where the focus goes when the button that opened a sheet is gone.
- `onNews(news)`, `onDialogChange()`, `onVisibilityChange()`, `onOnline()`, `onBack()`, `wouldLose()`, for the few that need them.

What's in the context, besides the parts:

- `awake()`: this screen shows and the phone is on. Ask it before every poll. `isShown()`: this screen shows, also when
  it's the TV on the left of another one on a laptop (`isBeside()`). After an
  `await`, check it before touching the address, the scroll position or the focus.
- `api(path, data?)`: with data it's a change, which is sent again by itself until it's answered. `read` is for a first
  load. On the error `access-denied` call `onAccessLost()`.
- `toast(…)`, `notify(text)`, `strip(text)`: something happened; the same in short; something stays wrong (`''` ends it).
- `openModal(opener, content, { focus, discard, needs })`, `closeModal(content)`, `setDialogBusy(on, content)`, and
  `showDialog` for a plain question with one button (`danger: true` when it takes something away).
  `needs` is the right a sheet is about, such as `'photos'`. It closes when that right goes and stays when another one
  does. A sheet without `needs` closes as soon as anything was taken away.
- `visit(address)`: go somewhere the way a link does. A plain `<a href>` works too.
- `photoSections()`: Library, Albums, To check. `addPhotos()`: straight to choosing photos. `addPhotos({ album: { id, name } })`
  sends them straight into that album, and nobody leaves the page.
- `openEvening(opener)`: the sheet for family off island. `news().far` is what's known about it, and `undefined` until that's asked.
- `tell({ list, review, joining })`, `news()`: what screens know for the numbers on the tabs, the live picture and TV.
  What takes a right to know is in `newsNeeds` in `control.js`: it's never kept for anybody without that right.
  `news().toCheck` is the number of photos to check, and `undefined` until it's known whole. Use it, and add up nothing.
- `openThisPhone(opener)`: the sheet with who this is and what they may do. On a laptop the bar at the top opens it.
- `readDraft`, `saveDraft`: text that survives a reload.

## The live picture (`live.js`)

`liveCard()` draws it, on TV. `liveNews` at the top says which address it comes from and how to
read the answer. To take it from somewhere else, change only that.

`/api/now` is small, so it can be asked every 2 seconds: which photo is in front on the TV and how long ago it said so, which one comes `next`, the last few that played (`played`), whether
the TV itself says the photos are on (`showing`: `null` while nobody can tell), what plays, and the seconds per photo. Album names are in it only for people who may change photos. `liveState()` turns that, and what
TV hears from the TV service (`tell({ tv })`), into what the page may say. The rules:

- Both photos are there whole, in a place that never changes its size, and what's said about them stands over them.
- The next photo has its place while photos play. It stays empty for the moment the TV hasn't said which one it is.
- A report older than 15 seconds is never "on now". It's "seen", with how long ago.
- "On the TV now" takes both: a new report, and a TV that says the photos are on. A TV that was just turned off leaves a
  new report behind.
- What the TV itself says wins over the last photo. When it's off, can't be reached or its controls don't answer, TV
  says that. TV asks for itself, and until it has heard, it uses what comes along in `/api/now` (`tv`, only for people
  who may use the TV).
- After 8 seconds without a look, such as while a laptop slept, nothing is "on now" until the next answer.
- Without a connection every screen says so at once, in the strip, and nothing is "on now". The next answer ends it.
- While nothing is known, the picture says nothing. Its room is there already.
- The old photo stays until the new one has loaded, and the buttons under it are about the photo that's there to see.
- A tap on **Hide this photo** right after the picture changed was for the photo before. A sheet shows that one and asks.

## Just played (`played-page.js`)

`playedRow()` is the row on TV and `playedScreen` the page. The server says how long ago each photo was up; no clock
of the phone is compared with one of the server.

- Nothing moves under a finger. A touched row stays as it is for 8 seconds, 30 when somebody scrolled it, and the page
  until nobody has touched it for a minute. What's hidden or deleted meanwhile goes at once and leaves its place empty.
- A tap right after the row moved opens the photo that stood under the finger before, also while the row still slides. A key opens the one in focus.
- `/api/now` has only the last few photos, so after a gap in its answers the page asks for the whole list again, once.
- Back from a photo leads to where somebody was, with the row as it was. The row remembers the tapped photo itself, because
  WebKit gives a tapped button no focus.
- The row's room is there before the first answer.
- With nothing in it yet, such as right after a restart, the row says so in one line and has no See all. With an older
  server, which says nothing about it, there's no row.

## The shared parts (`parts.js`)

`node`, `box`, `panel`, `button` · `icon(name)` · `roundButton` · `segments` · `listRow` in a `listCard` · `switchRow` ·
`emptyState` · `initial` · the toast · the sheet. Each has its options in a comment above it. Status strip: `strip(text)`
from the context. A button in a screen's title row has the class `pill`.

A switch says neither on nor off until that's known: `update(null, true)` while it's on its way, `update(null)` when it
didn't come, and then a tap calls `onSwitch(null)`, to ask again. Its place is there from the start.

On a laptop the tabs are a bar at the top (`--top`), and the TV takes the left of every screen but its own (`--side`, set
by `placeTv()` in `control.js`). It's the same TV screen, moved by its class `is-beside`, so what it asks and what it says are
never written twice. Its question before switching has no address there, because the address is the other screen's. A
window less than 60em wide or 32em high has no room for it.

Three things in `base.css` for anything fixed to the bottom: `--dock` is what the tabs take there (nearly nothing on a
laptop), a screen with its own bar sets `--raise`, so messages show above it, and `--sending` is the strip while photos are
being sent. Every hidden screen is still in the
page, so a rule with `:has()` starts with `.screen:not([hidden])`.

## A grid of photos (`photo-grid.js`)

```js
const grid = photoGrid({
  node, button,
  look: (photo, { number, moved }) => ({ src: photoImagePath(photo, 'thumb'), label: 'Photo ' + number, tag: photo.onTV ? 'On the TV' : null }),
  onOpen: id => viewer.open(id), onChoosing: () => bar.render(), mayChoose: () => true
})
main.append(grid.element)
grid.update([{ key: 'today', title: 'Today', photos }], { find: id => list.find(id) })
```

- `photoGroups(photos, Date.now())` in `photos-page.js` makes the groups by day. One group with an empty title has no line.
- Call `update` as often as you like: it only touches what changed, and finds its own way for 1,500 photos. A photo that has
  left the list keeps its place, so nothing moves under a finger. `look` hears `moved: true` for it and can dim it. The
  list closes up with `update(groups, { settle: true })`: after something somebody did, and when the screen opens.
- `look` gives `src` (nothing when the file is missing), `label` for a screen reader, `tag` for words in the corner,
  `icon` (from `photo-icons.js`) for the middle, and `dim`.
- Choosing: `begin()`, `stop()`, `chosen()` (ids, in the order of the list), `choose(ids, on)`. A long press begins it if
  `mayChoose()` agrees. A photo for which `mayPick(id)` says no can't be chosen. For a page where choosing is all there is, `begin({ stays: true, chosen: [ids] })`.
  `photoSelectBar({ node, button, grid, chosen, actions, start })` is the bar that takes the place of the tabs. Append its
  `bar` to the screen.
- `focus(id)` brings a photo into view and gives it the focus. Call `remove()` in the screen's `stop()`.

## One photo over the whole screen (`photo-viewer.js`)

```js
const viewer = photoViewer({
  node, button, order: () => grid.ids(), find: id => list.find(id),
  picture: (photo, size) => photo.fileMissing ? null : photoImagePath(photo, size),
  words: photo => ({ state: photoState(photo), details: photoOrigin(photo), label: 'Photo' }),
  actions: photo => [{ key: 'hide', icon: 'hide', text: 'Hide', onTap: (photo, control) => many.start('hide', [photo], control) }],
  onClose(id) { grid.focus(id) }
})
```

- It's its own address (`#photo=<id>`), so Back closes it. A screen with something else after the `#` gives its own
  `address(id)` and `addressed()`, such as `#album=<id>&photo=<id>`.
- The screen calls `follow()` from `onHashChange` and `onShow` once there's a list, `update()` whenever the list changed,
  and `hide()` from `onHide` and `stop()`.
- `leave(id)` goes on to the next photo, after hiding one or taking it out of an album. A photo that `find` no longer gives
  is left by itself. `goTo(id)` is for Undo. `reorder()` is for a screen whose `order()` changed while a photo is open.
- `leaveSheet` closes the sheet over the photo (`leaveDialog` from the context). Every sheet opened from the photo goes with
  it when Back, Forward or a link closes or changes the photo, so no sheet has to do anything for that. Something half
  typed stays only if the sheet keeps a draft. The question about the TV has an address of its own, and its own rules.
- While `borrowed()` says that something over the photo has the address, such as a question, the viewer leaves it alone.
  `follow()` puts it right afterwards.
- An action with `room` keeps the place of that text, so nothing moves when its own text changes. `lit` is for something
  that's on now. `wide` leaves it out on a phone: with **Show on TV** there, **Turn** is in More.
- The buttons are made anew for every photo and have its id in `data-control`, so a double tap never changes two photos.
  For the same photo they stay the same ones, so a new list never takes one away from under a finger.

`photoChanges()` in `photo-changes.js` does the changes themselves for both: `start(action, photos, control)`,
`pickAlbum(photos, removing, control, { stay })` (`stay` keeps the sheet open, for one photo and several albums), `turn(photo, 'right')`, `menu(photo, control)`, with the questions, the Undo and the
answer that got lost. `file(album, photos, removing, control)` puts photos in one album, or takes them out, without the sheet.
One change at a time goes to the server. What's tapped meanwhile waits for its turn: `doing(id)` says what's on its way for
a photo, for its button, and `inTurn({ text, photos, action, went }, ask, take)` lets a screen's own change wait too.
`went(photo)` tells from a newer list whether the change went through, for when its answer got lost and others wait.

When a photo is from is `taken` and `takenHow` in the list, and `takenText(photo)` in `dates.js` puts it in words. Only a
date from when it was saved to a phone gets "Around". The open photo says it (`photoOrigin`), and who added it is in More
then. A date somebody typed and hasn't saved is kept under the `draftKey` the screen gives to `photoChanges()`. Undo has
the server put the date back (`{ undo: true }`), because only the server knows what was there.

## Show on TV (`show-now.js`)

`photoViewerWithTv({ …, path, isOnTV, tv })` is the viewer above with this button first in its row, for Photos and for an album.
The screen gives the other buttons and calls `update()`, `onHashChange()`, `onVisibilityChange()`, `onShow()`, `onHide()` and `stop()`.
`onHashChange()` says whether the address is the question's (`#confirm`). For that moment the screen keeps the photo, and the
album, it had. Forward to a question that's closed goes straight back.

`about(photo)` gives other words for the top, such as when it played on `/played`.

`isOnTV(photo)` comes from the list. When the phone sleeps, call the list's `growOld()`: until a list that was asked for
afterwards is here, `isOld()` is true and nothing is said to be on the TV.

`showNow({ …, photo, onChange, hear })` inside it gives the button of the open photo (`action(photo)`) to whoever has the right `tv-remote`.
What the server does is in `../README.md`, "Show on the TV now". The rules here:

- "On the TV now" is only said after `/api/tv/showing` said `on`, and for 8 seconds at most without a new answer. The
  answer to the tap itself isn't enough.
- It asks every second while the photo is on its way and every three while it's on. It stops when it's over, when another
  photo, tab or app is in front, and when the right goes. `update()` sees to that. Coming back asks at once, and until that
  answer nothing from before counts as "on".
- Photos go one after the other. A tap on another photo waits for the answer to the one before, so an answer that got lost
  never puts the earlier photo back.
- When something else is on, it says what, with **Back to photos**: `tvNow` from TV, for as long as that takes. A TV
  that's off gets **Turn on** when the TV service lists that key. The photo never goes by itself afterwards.

## How they travel

An address nobody knows opens a page all the same: the server sends an old one, such as `/review`, to the page that does its
work now (`movedPages` in `../http.mjs`), and any other one to TV. Only for pages, so a file or the API still gets its 404.

Every file here has its line in `controlRoutes` (`../http.mjs`). The server packs them once at the start (Brotli or
gzip, about a quarter of the size), and the browser keeps them but asks each time whether they changed.

Of the answers about the family only `/api/photos` is packed, because it's large and asked for every few seconds. It also
has a mark (`ETag`) for this person with these rights. `api('/api/photos')` sends the mark along, and an unchanged list
costs a few hundred bytes. A screen notices nothing: it gets a list of its own each time, to change as it likes. What's
on the TV isn't in the mark. It comes with every answer (`Hafa-On-TV`), and `api` puts it in the list as `onTV`.
No photo has it while the TV itself doesn't say the photos are on, and a screen takes it off when nobody answers.

## Tests

`node --test control/control-page.test.mjs`. It joins all the files into one script with a small stand-in for the
browser, so a name at the top of a file has to be the only one of its kind, and an import can't be renamed.
