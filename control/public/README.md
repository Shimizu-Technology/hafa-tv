# The control page

Plain files that the browser loads as they are. No build step, no framework, nothing from outside, and no inline
styles or scripts (the server's content security policy refuses them). A new file also needs its line in `../http.mjs`,
in `index.html` if it's a style, and in the lists in `../control.test.mjs` and `../control-page.test.mjs`.

## Which file holds what

| File | What's in it |
| --- | --- |
| `control.js` | The frame: session, rights, the addresses and tabs, talking to the server, the sheet and the toast in use, the guard against double taps |
| `parts.js` | The parts all screens share |
| `home-page.js`, `live.js` | Home, and the picture of the TV that's also in the side column. Home's settings are sheets: `screen-settings.js` (message, theme, speed) and `tv-now.js` (the pause) |
| `photos-page.js` | Photos and To check. With `photo-changes.js` (changing one or many, Undo), `photo-select.js` (choosing many), `upload-page.js` (sending), `review.js` (photos from the library), `game-photos.js` |
| `albums.js` | Albums, the album picker, what the TV plays |
| `tv-page.js` | Remote. With `remote.js` (the keys, and turning the TV on or off from Home), `tv-shared.js` (also for Games), `tap-guard.js` (also for Games) |
| `tv-now.js` | What the TV service says is on, opening an app, going back to the photos with the question before it, and the pause. Home and Remote each have one |
| `games-page.js` | Games |
| `people-page.js`, `people.js` | People and invites, one person's switches, the words for rights |
| `entry.js`, `away.js` | Joining, waiting, "this phone can't do this", no connection; the second address |
| `rights.js` | Who may do what. The server uses the same file |
| `base.css` | Every colour, size and distance, the shared parts, the frame |
| `entry.css`, `home.css`, `photos.css`, `albums.css`, `tv.css`, `games.css`, `people.css` | One area each. They use the names from `base.css` and no values of their own |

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
- `onNews(news)`, `onDialogChange()`, `onVisibilityChange()`, `onOnline()`, `onBack()`, for the few that need them.

What's in the context, besides the parts:

- `awake()`: this screen shows and the phone is on. Ask it before every poll. `isShown()`: this screen shows. After an
  `await`, check it before touching the address, the scroll position or the focus.
- `api(path, data?)`: with data it's a change, which is sent again by itself until it's answered. `read` is for a first
  load. On the error `access-denied` call `onAccessLost()`.
- `toast(…)`, `notify(text)`, `strip(text)`: something happened; the same in short; something stays wrong (`''` ends it).
- `openModal(opener, content, { focus, discard })`, `closeModal(content)`, `setDialogBusy(on, content)`, and
  `showDialog` for a plain question with one button (`danger: true` when it takes something away).
- `visit(address)`: go somewhere the way a link does. A plain `<a href>` works too.
- `photoSections()`: Library, Albums, To check. `addPhotos()`: straight to choosing photos.
- `tell({ list, review, joining })`, `news()`: what screens know for the numbers on the tabs, the live picture and Home.
  `news().toCheck` is the number of photos to check, and `undefined` until it's known whole. Use it, and add up nothing.
- `openThisPhone(opener)`: the sheet with who this is and what they may do. On a laptop the side column opens it.
- `readDraft`, `saveDraft`: text that survives a reload.

## The live picture (`live.js`)

`liveCard()` draws it, on Home and in the side column. `liveNews` at the top says which address it comes from and how to
read the answer. To take it from somewhere else, change only that.

`/api/now` is small, so it can be asked every 2.5 seconds: which photos the TV said it shows and how long ago, what plays,
and the seconds per photo. Album names are in it only for people who may change photos. `liveState()` turns that, and what
Home and Remote hear from the TV service (`tell({ tv })`), into what the page may say. The rules:

- A report older than 15 seconds is never "on now". It's "seen", with how long ago.
- When the TV service is sure that something else is on, that wins over the last photo.
- While nothing is known, the picture says nothing. Its room is there already.
- The old photo stays until the new one has loaded, and the buttons under it are about the photo that's there to see.

## The shared parts (`parts.js`)

`node`, `box`, `panel`, `button` · `icon(name)` · `roundButton` · `segments` · `listRow` in a `listCard` · `switchRow` ·
`emptyState` · `initial` · the toast · the sheet. Each has its options in a comment above it. Status strip: `strip(text)`
from the context.

Two things in `base.css` for anything fixed to the bottom: `--dock` is what the tabs take there (nearly nothing on a
laptop), and a screen with its own bar sets `--raise`, so messages show above it. Every hidden screen is still in the
page, so a rule with `:has()` starts with `.screen:not([hidden])`.

## How they travel

Every file here has its line in `controlRoutes` (`../http.mjs`). The server packs them once at the start (Brotli or
gzip, about a quarter of the size), and the browser keeps them but asks each time whether they changed.

## Tests

`node --test control/control-page.test.mjs`. It joins all the files into one script with a small stand-in for the
browser, so a name at the top of a file has to be the only one of its kind, and an import can't be renamed.
