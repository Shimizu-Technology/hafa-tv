# Hafa TV games

Run the Hafa TV game server on Node 22 or later in either **party mode** (Mac browser on `127.0.0.1:8757`) or **TV mode** (signed HTTPS screen on `:8757` paired with the TV service over a private Unix socket).

## Party mode

1. Place your TLS certificate chain and key in `<tls-dir>/identity.pem` (`chmod 0750 <tls-dir>`, `chmod 0640 <tls-dir>/identity.pem`).
2. Set `HAFA_GAMES_SCREEN=party`, `HAFA_GAMES_NAME=<host>` (43 chars max), `HAFA_GAMES_INTERFACE=<iface>` (for example `en0`), `HAFA_GAMES_TLS=<tls-dir>`, `HAFA_GAMES_TLS_UID=$(id -u)`, and `HAFA_GAMES_TLS_GID=$(id -g)`.
3. To test the server directly, run `node games/server.mjs` (prints `gamesReady` on stderr; stops cleanly on `SIGINT` or `SIGTERM`).
4. For party mode across two Macs:
   - On the server Mac, start the server so it restarts automatically and stays up after you close the terminal:
     `nohup games/party/serve.sh >/tmp/hafa-games.log 2>&1 &`
     (Press Ctrl-C when running in the foreground, or send `SIGTERM` to stop both the script and the server.)
   - On the TV Mac, open the tunnel, keep the screen awake, and launch full-screen Chrome:
     `games/party/show.sh <ssh-server>`
     (Press Ctrl-C to close the Chrome window, tunnel, and `caffeinate` it started. Set `HAFA_GAMES_PORT` to use a port other than `8757`.)
5. Players on the home Wi-Fi scan the QR code or visit `https://<host>:8756/` and enter the 4-letter code.

## TV mode

1. Set `HAFA_GAMES_SCREEN=tv`, `HAFA_GAMES_SOCKET=<absolute-path-to-games.sock>`, and the same `HAFA_GAMES_NAME`, `HAFA_GAMES_INTERFACE`, `HAFA_GAMES_TLS`, `HAFA_GAMES_TLS_UID`, and `HAFA_GAMES_TLS_GID` variables.
2. Both the TLS folder (`0750`) / `identity.pem` (`0640`) and the game socket folder (`0750`) / `games.sock` (`0660`) are checked against `HAFA_GAMES_TLS_UID` and `HAFA_GAMES_TLS_GID` (same owner and group).
3. Optional control socket: set `HAFA_GAMES_CONTROL=<absolute-path-to-folder>` (TV mode only; refused in party mode). The folder must be owned by this service account, mode `0750`, have no ACL entries, and not be a symlink. The server removes only its own stale `control.sock` and creates the socket with mode `0660` before accepting connections.
4. Both ports (`8756` for guests, `8757` for the TV screen) bind the named interface's LAN IPv4 address. Port `8757` answers only while a daemon attempt is open and only to the TV address named in `open`; the room is created at `matched`.
5. The game server reconnects to `HAFA_GAMES_SOCKET` every 2 s if the TV service is starting or restarting.
6. The chosen game and the last options of every game live in server memory across rooms and reset to defaults on restart. Each game has its own options, its pack included.

### When the TV loads its page again

- **The page that signed in last has the game.** It signs `Take over` and gets a new address for the stream, and the earlier one is refused from then on. Any page before it stops for good at its next beat.
- **The same TV picks up the same room**, as it is now, when its page signs again within 9 s of its last beat. After that the server and the TV service both give the page up, and the room closes (`tv-silent`).
- **What proves it's the same TV** is the key its page made when it signed in. The browser keeps it in IndexedDB, and nobody can read it out. A second `/begin` gives whoever asks from the TV's address the session and its newest challenge, with `again: true`, and changes nothing. Only a packet signed with that key counts, so an address, being first or an old packet are worth nothing.
- **A page that is refused**, or whose browser has lost the key, says "This page can’t go on. Press Home on the remote." It says that the games are over only when it was told so. The room closes when the TV service sees Home, or by itself after the 9 s.
- **Meanwhile** a game of turns goes on. A live round waits for the TV, up to 10 s in all (`live/world.mjs`).

### The control socket, version 2

`GET /state` and every write give the same answer: `{ v: 2, room, chosen, options, games }`. `room` is `null` or `{ id, status, game, stage, needed, canSkip, turnPlayerId, players }`, each player is `{ id, avatar, name, score, place, isHost, connected, away }`, `options` are the chosen game's rows (`{ key, label, value, values: [{ value, label }] }`), and `games` lists every game with `ok` and `why` (`players`, `photos` or `words`). A game that has some family photos but too few also has `short: { more, what }`, such as `{ more: 2, what: 'photos of 2 more people' }`: say `what` as it is. In the results `players` come in the order of their places, and `place` is the number the TV and phones show. It's `null` at any other time, for someone who joined after the game, and for someone the game ranks nowhere.

| Write | Exactly these fields |
|---|---|
| `POST /choose` | `game` |
| `POST /set` | `game`, `key`, `value` |
| `POST /start` | `game`, `room`, `stage` |
| `POST /skip` | `room`, `stage` |
| `POST /remove` | `room`, `playerId` |
| `POST /end` | `room` |
| `POST /play`: what's on stops, and this one begins | `game`, `room`, `stage` |
| `POST /stop` | `game`, `room`, `stage` |
| `POST /pause`, `/go-on` | `game`, `room` |

More, apart from the state, so a control server from before them never meets a field it doesn't know. The shelf and the pictures come one at a time over a fifth connection, beside the four for the state and commands:

| | |
|---|---|
| `POST /pass`: `room`, `holder`, `home`, `runs` | `{ pass }`: a way into this room for one phone, once and not for long (`passes.mjs`). `holder` is the control server's word for that phone, or `null` for a guest. `home` is where its way back goes. `runs`: it may run games, so it's the one that chooses |
| `GET /shelf` | `{ games: [{ id, uses, count, plays, alone, goal, picture, again? }] }`: what the shelf says about each game, in the order of the shelf (`factsOf()` in `shelf.mjs`). `again` is true for what this house plays. `picture` is a mark of its `icon.svg` that changes when the picture does, `null` for the two older games. At most 16 KiB, enough for 64 games |
| `GET /picture/<game id>` | `{ svg }`: that `icon.svg`, at most 128 KiB. 400 for a game without one |
| `GET /far` | How an evening with players far away stands, without its link: `phase`, `msLeft`, `names`, `hasLink`, `linkNo`, `noLinkMs`, `doorIsFull`, `knocks`, `guests`, `ended`. Only `{ phase: 'off' }` without `HAFA_GAMES_FAR` |
| `POST /far/open`: `names`, `/far/close`, `/far/new-link`, `/far/names`: `show`, `/far/let-in`: `id`, `/far/remove`: `id` | The same, afterwards. 409 with `not-set-up`, `already`, `no-line`, `unknown`, `full` or `not-now`. Only the control server knows who may do it |
| `POST /far/link` | `{ link }`, for whoever shares it. No other answer holds it |
| `GET /camera` | The house's camera: `{ off: false, rev, name, doing, wanted }`. `rev` says which one it is, and all three are `null` without one, and `wanted` says that a camera game waits. `{ off: true }` on a server without the camera's page |
| `POST /camera/code`, `/camera/remove`: `of` | `of` is the `rev` the page shows, or `null` for none: 409 `changed` when it's another one by now, and `not-saved` when the file can't be changed. `{ code }`, for one device and good for five minutes. No other answer holds it. And the same as `/camera`, afterwards |
| `GET /now` | `{ room, camera, asleep, paused, rest }`: is there a house camera, is it asleep, why the game stands still (`asked`, `choosing`, `away` or `null`), and is it between two rounds |
| `GET /seats` | `{ room, seats: { holder: playerId } }`: who the phones with a pass are in the room |

A phone sends its pass to `/api/join` as `{ pass, avatar?, name?, little? }` in place of the letters, under the same limits. It gets the animal it had last time if that's free, or another one.

`room` is the id from the answer: stage numbers start again in the next room. A write that can't happen changes nothing and gives 409 with `no-room`, `stage-changed` (also for another room), `game-changed`, `needs-players`, `needs-photos`, `needs-words`, `needs-far`, `game-problem`, `not-now`, `unknown-setting` or `unknown-player`. Anything else that's wrong gives 400.

### Family photos

Optional, in TV mode only: `HAFA_GAMES_PHOTOS=<absolute-path-to-folder>`, with `HAFA_GAMES_PHOTOS_UID` and `HAFA_GAMES_PHOTOS_GID`, the owner and group of that folder. The control server fills it (`control/README.md`, "Photos in games"), and `games-photos.mjs` in the repository root reads and checks it. A list that's missing, broken or over ten minutes old means there are no photos, and nothing else stops.

- The server looks at the list every few seconds and gives a changed one to the running game, so a hidden photo is gone from it within 10 seconds.
- Only the TV gets pictures, over the signed screen, for the one photo and step on the screen now. Each address is random, new for every round and step, and says nothing about the photo. A phone gets no picture, address or ID.
- Names, years and IDs of photos aren't logged.

### Players far away

The control page opens an evening (`/far` on the control socket). Without `HAFA_GAMES_FAR` nothing of it runs, and the page shows nothing of it. "Players far away" in `games/deploy/README.md` installs the other program. With `HAFA_GAMES_FAR=<absolute-path-to-folder>` (TV mode only, a folder like the control socket's) the server makes `far.sock` for one other program on this computer. The game server itself never talks to anybody outside. `startGames()` gives back `far`, with what an owner can do: `state()`, `open()`, `close()`, `letIn()`, `remove()`, `newLink()` and `showNames()`.

- `games/far/evening.mjs` holds an evening: closed until it's opened, who knocked, who's in. The lines both sides say are at the top of it.
- `games/far/list.mjs` is the one list of what may leave, and `pictures.mjs` copies by it. People at home are animals there unless their names are shown for that evening.
- `games/far/seat.mjs` is what the room knows about such a player: `far: true` on the seat, the commands they have, and that they never get the crown.
- `games/far/pauses.mjs` says when a hello or a wave may be on the TV, by the step each game is in. The TV hears of guests with the events `guests` and `wave`, and `screen/far.js`, which draws them, is only asked for with the first guest. The phones at home get `waves` when there's room for one, and send it as `wave` over `/api/do`. The pictures of the four are in `games/waves/`, and not in `games/art/`, because every phone loads all of that. Without a guest none of it is sent.
- While an evening is open, a game that can't be played from far away has `ok: false` with `why: 'far'` in the list of games, and Start answers `needs-far`.

### The camera page

In Pier Run and in every body game ("Body games" in `games/modules/README.md`), a phone or iPad can stand under the TV and turn body moves into game controls. Set `HAFA_GAMES_CAMERA=<absolute-path-to-folder>` to the checked body model. Without it, there's thumb play in the games that have it, and the others say kindly that they need a camera. [How the camera works and how to test it](camera/README.md).

### The house camera

One phone or iPad under the TV is the house's camera, added once. `house-camera.mjs` is the only owner of its state, and the hub asks it before it takes anything from the camera's page. Set `HAFA_GAMES_STATE=<absolute-path-to-folder>`, a private folder of the server's own account, and the camera is still there after a restart: one small file holds a digest of the device's key and a plain name. Without the folder it's remembered until the server stops. [The states, who may do what, and what happens on each loss](camera/README.md#the-house-camera).

The camera's page has requests of its own under `/api/camera/`, with a cookie of its own (`__Host-hafacamera`), and all of them are for devices at home only:

| | |
|---|---|
| `session`, `add`: `code`, `name` | Whose camera is it, and make this device the camera |
| `stream` | What the page needs of the game that's on. `removed` and `replaced` end it |
| `here`: `connection`, `doing` | Every 3 s, and with every change: `ready`, `tap`, `stuck`, `on` or `asleep` |
| `do`, `input`, `mirror` | Only `camera` and `again`, and then as a player's camera does it with `/api/do`, `/api/input` and `/api/mirror` |
| `stop` | It doesn't want to be the camera any more |
| `code`, `remove`: `of` | From a player's phone, with its seat: whoever chooses the games. While a camera game waits and there's no camera, everybody at home may ask for a code |

In the rules of a game the camera is `house`, no player: see `module-game.mjs`. The older way, a player's seat that is the camera for one game, still works as long as there's no house camera, for pages from before it.

### The people of the house, and the screen before a game

Who plays is a person and not a phone (`who.mjs`). The house keeps up to 12 of them (`people.mjs`): a name, an animal, a colour, and little or not. They're in `people.json` beside the camera's file, and only screens in the house get them. Nobody far away gets a name or is told that there are any, and no name is ever in a log. A `people.json` that this version can't read isn't thrown away: it's kept beside as `people.kept-1.json` (up to 9), and the log says `gamesPeopleFileKept`.

- **In or out tonight** is one press on the TV, on the phone that chooses, or on the family's page. After four hours without a change nobody is in, and whoever played last is offered first. A guest is one press and has no name.
- **A phone** is somebody's, or nobody's. Nobody's phone is a remote: it chooses, starts and can be the camera, and doesn't play. A phone asks whose it is when it comes in.
- **The screen before a game** is the same on the TV (`screen/before.js`) and the phones (`public/who.js`): what it is, who plays and in which order, at most two choices, the camera, and Start. A game on the phones asks there for the phones that are missing, and Start leaves out whoever has none, and says so: "Start without Tano". A game with fewer places than there are people says there who watches. When a game is started from the family's page, the how-to is shown instead.
- **Around a game the TV looks like the evening by the sea:** before it, the wall, the join screen and the results have `data-warm` on the stage (`dress()` in `screen/screen.js`). Their looks are in `screen/wall.css` and the sheets beside it, and never in a game's own.
- **Tonight's medals** (`won` in `people.json`): who came first and how often this evening, under the results on the TV. None for playing alone or when everybody did the same. They go with the evening, never leave the house, and can be turned off in the list on the family's page.
- **How far somebody is** (`progress` in `people.json`) in a game with levels, Lantern Run and Shape Up (`levels.mjs`): the level they've reached, how often they lost it, and in Lantern Run their best of each, as numbers alone. It's kept by their place, goes with them when they're taken off the list, and is in no view, answer or log. Gentle counts apart from Regular. A guest begins at level 1, and nothing of them is kept. Where nobody said who plays, all of them share one (`house`). Two side by side play the level of the one who's less far.
- **What this house plays** (`played` in `people.json`) is which games were started and how often, and nothing about who or when.
- **The TV signs a place and never a name**: `In h3`, `Out h3`, `Guest`, `Open <game>`, `Close game`.

| Control socket | |
|---|---|
| `GET /people` | The list, who's in and who played last, also without a room |
| `POST /people/in`, `/out` | `{ person }` |
| `POST /people/guest` | `{}` |
| `POST /people/add`, `/change`, `/remove` | `{ name, little }`, `{ person, … }`, `{ person }` |
| `POST /people/medals` | `{ on }` |

How a game uses them: "Who plays, and taking turns" in [modules/README.md](modules/README.md).

### The camera's picture on the TV

The camera phone can send small pictures so that whoever plays sees themselves on the TV. They show a family at home, so `mirror-picture.mjs` holds only the newest one, in memory, in TV mode, and never puts it in a file, a log, a report, the room's state or a view.

**The phone** sends `POST /api/mirror?connection=<its connection>&round=<stageNumber>&n=<1, 2, 3…>` with `Content-Type: image/jpeg` and the JPEG as the body: baseline, 240 x 320 or 320 x 240, at most 32 KB, 12 a second. `n` goes up with every request on a connection, also after one that failed. The same request without a body takes the picture away at once ("Outline only"). The page also begins with one on every connection and sends a picture only after a 200, so a phone that isn't at home never lets one go, and asks again after a 409.

| Answer | |
|---|---|
| 200 `{ ok: true }` | |
| 400 `invalid-picture`, 411 `length-required`, 413 `body-too-large`, 415 `jpeg-required` | Not such a picture |
| 401 `cookie-required`, 409 `not-joined`, `not-connected`, `replaced`, 403 `player-removed`, 410 `room-closed` | No seat, or not on its live connection |
| 403 `home-only` | It came over Tailscale. Only phones on the home Wi-Fi may send |
| 408 `request-timeout` | It took over a second |
| 409 `not-camera`, `old-round`, `old-number`, `no-tv` | This seat isn't the game's camera now, the round is over, a newer one was here first, or the TV's page isn't there |
| 429 `slow-down` | Too many |

**The TV's page** hears `event: mirror` on its stream: `{ "n": 7, "src": "/mirror/<random>/7" }`, or `{ "n": 0 }` when there's none any more. In a live round that comes right behind a frame. `src` is good for an `Image`, only on this TV, and gives the newest picture there is, or 404. The random part is a new one each time there was none.

The picture is gone when the camera is off, the round, the game or the room is over, the seat's connection or the TV's page is another one or gone, or nothing new came for 2 s. The server reads the parts of the JPEG, leaves out whatever a phone writes beside the picture, and never decodes it.

Silly Mirror declares `"body": { "sit": true, "mirror": "large" }` in its manifest. Its camera may send baseline JPEGs at 640 × 480 or 480 × 640, up to 96 KiB and 12 a second, during play. The camera worker takes the JPEG and the two small outlines from the same capture. The request carries the outlines, aspect and age in `X-Hafa-Pose`. The signed TV stream gets those numbers only in the separate picture event. A large-picture address returns its exact JPEG or 404, so a newer picture can never inherit the old one's joints. The camera sends an empty readiness check before capturing each large JPEG. The server waits for the signed TV to fetch the previous picture, with a 400 ms limit if it misses the event. On a slower connection the camera encodes to a smaller byte budget so pose input has room. Other games keep their small pictures and existing event shape.

The TV holds one large picture at a time, with up to two seconds of images during the echo trick. Changing tricks or leaving the round clears that history and cancels the pending image. Turning the camera off or choosing Outline only clears the current picture and the echoes. The rest and results use drawn figures.

**A game that shows people as they are** has `"mirror": "live"` and a painter on this Mac. Its picture is 960 lines at up to 30 a second and never comes to the server. The camera's own encoder makes H.264 of it and sends it straight to the page that draws (`camera/live-picture.mjs`, `stage/camera-picture.js`), with the moment each picture was taken. The joints follow on the same line with the same moment, so what's drawn on somebody fits the picture they're in.

`POST /api/live?connection=<its connection>`, or `/api/camera/live` for the house's camera, only lets the two find each other: `{ sdp }` gets `{ sdp }` back. `{ off: true }` ends the line, and so do "Outline only", another camera, another connection and the end of the game. It answers 403 `home-only`, 409 `not-camera` or `no-stage`, and 400 `invalid-offer`. Without a line the small pictures go on as above. The numbers are in `evidence/p31-shape-up/README.md`.

### The picture drawn here

With `HAFA_GAMES_STAGE=1080` (or `720`) in TV mode, a game with a painter is also drawn on this Mac, by a Chrome nobody sees (`show.mjs`; "A painter for the TV's video" in `modules/README.md`). Without it nothing of this starts. It's only on 127.0.0.1, under a name that changes each time, and its page knows no names and no room code.

The picture goes to the TV as video, straight from that Chrome to the TV's page (`stage/show-video.js`, `stage/show-tv.js`). Only the signed-in TV can ask for it, at `/video/<its key>/`. It begins when the game is opened. A game with stills shows one of them until the video comes evenly, so the title and the hello are already the Mac's picture. Otherwise the video takes the place of the game's own canvas at the first step of a count-in. In the middle of a run it only comes when it had been coming evenly for a while.

- **Everything waits for the picture.** Each one carries its round and its step. The TV's page shows frames, sounds, quick signs, the next round and the words for OK when their picture is on the screen, and doesn't draw its own scene meanwhile. OK itself waits too.
- **The rules know the delay.** The TV says once a second how far behind its picture is, at most 400 ms. What somebody does is judged by what they saw when they did it.
- **It may go away.** No video a second before the count-in: that run begins on the canvas. A standstill of more than 1.8 s in a run, for whatever reason, also when new pictures keep showing the same moment while the game goes on: the canvas is back at once, without a pause, and the video comes back once it has been coming evenly for 0.6 s. When it's lost again within 10 s of that, it takes twice as long each time, up to 8 s. Nobody can be hit from 0.3 s into a standstill until a second after the canvas is back, and not while the Mac hears nothing from the TV either (from 0.25 s on, until a second after the first answer): in a hole of the Wi-Fi the TV can't say that it stands, and its canvas hears of nothing.

**The Wi-Fi has holes.** Every picture is made from the one before it, so what was encoded has to arrive, however late: the line sends it until it's there. After a hole it takes the browser longer and longer to try again, so there's a second line with nothing on it but a short question now and then: once the TV answers there and not on the first one, the pictures go on over that one, from a whole one. The TV's player needs a second of video before it goes on after it ran dry, so it's told to wait when it has 50 ms left, and then it goes on with the next picture. What comes too late is shown for half its time, and nothing is jumped over, because that costs the same second. `evidence/p30.10` has all of it, with the numbers. When the oldest bytes have waited for more than 200 ms, new pictures aren't encoded, and the next one that is stands for them too. Where the line has too little room for a good part of a second, the pictures get smaller (down to 4 Mbit/s at 1080p), and bigger again after 8 good seconds. `node games/test-show.mjs --out folder --line holes` plays a run over such a line, without a TV, and `--holes 6:300,11:1500` takes it away for 300 ms, 6 s into the run, and so on. The TV's page has a player there that needs its second too. `evidence/p30.6` has how it was before and after.

The Mac makes holes of its own: its AirDrop and AirPlay radio, `awdl0`, uses the same antenna. While the games are open on the TV, the server keeps a file beside the control socket (`tv-open.mjs`), and a small program of root's keeps that radio off as long as the file is fresh (`deploy/quiet-radio.sh`, "The AirDrop and AirPlay radio" in `deploy/README.md`). The server doesn't know whether that worked, and the height of the picture doesn't depend on it.

The same file makes the programs of one other account slow meanwhile, if that's switched on (`deploy/quiet-mac.pl`, "Other programs on this Mac" in `deploy/README.md`).

**It warms up.** The first Chrome in hours takes the Mac about ten seconds, and that would be the first game of an evening. So when the games open on the TV, one is started while they still choose, draws the title once, and is gone. A game with a painter that's opened before that takes this Chrome over. There are never two, it's over after 30 s at the latest or when the games close, and what goes wrong with it is nothing to the next game. It only happens when a game with a painter is on the shelf: a hidden one starts nothing. Its lines are `gamesShow:warm:start`, `ready:…` and `end:…`. When a game took it over, the game's own `start` comes in between.

It's kept 150 ms behind (`BEHIND_MS` in `stage/show-tv.js`, measured on the TV), and at most 200 after it ran dry. The lines of a game:

- `gamesShow:lantern:start`, and `ready:painter=…:ms=…` when the first picture is there: ms of its page, and since the start
- `run:…` after each run, in ms unless it says otherwise: `pictures` drawn, `fps10` (600 is 60 a second), the usual and longest `gap` between two, `late` (how many came after more than 25 ms), `draw` (work for one picture: half, 95 of 100, most), `feed` (from a frame leaving the server until it's in a picture, the same three), `cues` and `cue` (the same for a jump's quick sign: half, most), `behind` (the most the picture was behind the newest frame), `encode` (from a picture to its video: half, 95 of 100, most), `filled` (moments without a new picture, because the encoder wasn't done: the one before it stays longer), `left` (pictures that were drawn but not encoded, for the same reason) `full` (drawn but not encoded, because the line to the TV was full; `fullMost` of them in a row), `refused` (encoded, and the line didn't take it after all) and `keyWaits` (encoded and thrown away, because a whole picture had to come first): both should be 0, `asked` (how often the TV wanted a whole picture), `keys` (whole pictures sent), `rate` (the smallest rate in this run, in kbit/s), and `queue95` and `queueMost` (how long the oldest bytes had waited for the line, in ms), and `turns` (how often the pictures went on over the other line)
- `tv:run:…`, the same run on the TV, counted only while the video was on the screen: `from` (its first picture, in steps of a thirtieth of a second from the start of the count-in; 0 is from the beginning), `pictures` and `fps10` that its page noticed, `gap` between two (half, 95 of 100, most), `delay` from the server to the screen (the same three), `dry` (how often it ran dry), `drops`, `jumps`, `faster` (how often it played faster to catch up), `turn` (ms between two turns of the page itself: 17 is every one), and what people really saw: `played10` (600 is 60 pictures a second that the TV's player has counted as shown, whether the page noticed them or not), `stops` (how often the video's own clock lost more than 100 ms) and `stopMost` (the longest of those, in ms). Then `asked` (whole pictures it asked for), `givenUp` (pieces that never came) and `missingMost` (the longest wait for one that was missing while later ones were there, in ms), `brakes` (how often the player was told to wait before it ran dry) and `short` (pictures that were shown for half their time)
- `camera:…` after each run of a game that shows people as they are: how the camera's picture came to this page. `drawn` pictures, `without` one of the camera, `pictures10` and `looks10` (new ones and looks of the body model, ten times as many as in a second, in the first ten seconds, and with `End` in the last), `age` (ms from the camera to the drawing: half, 95 of 100, most, and half at the start and the end), `exact`, `mixed` and `alone` (joints of that very moment, between two looks, or the last there were), `lost` and `lines`
- `gamesCamera:shapes:round:…` is the same from the phone: `ROUND_NUMBERS` in `camera-line.mjs` says what each of them is. `line=` is `open`, or why it wasn't
- `gamesShapesRound:[…]` after each round of Shape Up: how late the video was in ms, the level, the pace (0 Gentle, 1 Regular, 2 Fast), then for each player every wall as `[shape, outcome, missing, ms, lead]`. Outcome: 1 nobody was seen, 2 a miss, 3 through, 4 Perfect. Missing: 1 the left arm, 2 the right one, 4 the lean or the legs. ms: when they had it, before (-) or after the wall was there, or `null`. lead: how long before the wall the shape came, 0 if it was there from the beginning
- `tv:start:offer=…:line=…:picture=…:shown=…:afterPainter=…` when the video first comes: ms since the TV's page began to ask, until it had the Mac's offer, the line, the first picture, and the video on the screen. `afterPainter` is from the Mac's first picture to the last of these
- `tv:shown`, `tv:none` (no even video at the count-in, so that run begins on the canvas), and when it was lost in a run, `tv:still` or `tv:gone` (its line ended) with the usual and the longest `delay` in ms. `tv:shown` after that: it's back
- `tv:stood:…` each time there was nothing new for more than 0.3 s in a run: for how many `ms`, how much of that the line was `silent`, and ms from `after` that to the next picture (without a silence, all of it). Whether the player ran `dry`, whether it was `braked`, and whether the video was `shown` or the canvas. A big `after` is the player's fault, a big `silent` the line's
- `tv:lost:rule=…` comes before `tv:still` and `tv:gone`. The rule is `picture` (no new one for 1.8 s), `moment` (new ones, always with the same moment of the game) or `line` (it ended). Then ms without a new `picture` and a new `moment`, the `reserve` the player still had, ms since any `packet` and a `whole` piece came, for how long one had been `missing`, whether the player was `paused` to fill up, and `asked` and `givenUp` since the line began. With `packet` near 0 the line was there and the player is to blame. With `packet` as big as `picture` nothing came
- `end:ms=…` when its Chrome is gone
- `gamesTvSound:lantern:…` after each run, also without a video, from the TV's page: whether the sound was `on`, how many of its `files` were opened and in how many ms (`open`), the samples a second (`rate`). Then how many ms the browser says its sound needs to the speaker, in three ways: `base`, `output` and `stamp`, or `none`. `coarse` is how unevenly the clock of its sound goes, `early` the setting, `begins` how often the music had to begin (1 is a run without a jump), and `off` and `off95` how many ms it was off the picture, half and 95 of 100 times
- `left-over=…`: how many profiles of a server that was killed were cleaned away at the start
- `chrome-unavailable`, `chrome-gone`, `painter-error`, `behind` (the page didn't read, and starts again from a whole scene) and `profile-cleanup` when something went wrong

### A demo on the TV

Shows a game with a painter on the real TV with nobody in front of it, also one that's hidden. It's armed with the same private marker as the measuring of the Stage, `tv-stage.once` in the state folder, for one time: the next time Games is opened on the TV, the demo is what comes, and then the photos are back. It asks for them about 80 s after the video was there, and 105 s after the TV was known at the latest. The TV service does it at once if it can, and stops trying 9 s later, so 114 s after the TV was known. That's no promise that the photos are there by then: if the TV doesn't hear it, press Home.

    [{"show":"lantern","seconds":60,"people":1,"pace":"standard"}]

Shape Up has one too: `[{"show":"shapes","people":2}]`. Its round is always the whole one of ten walls, and it shows Pip, since there's no camera and so no picture of anybody. It's the only part in its plan, and of what follows here everything but `seconds` is for it too. In Lantern Run `seconds` (10 to 60) is how long they play well. After that they run into things on purpose, so that a short demo has its fall and its result too. Also possible: `"level": 9` (1 to 12, where the game has levels. Without it, it's the course for measuring, always the same), `"people": 2`, `"pace": "easy"` or `"fast"`, `"height": 720`, `"kill": 18` (the Mac's Chrome is killed in that second of the run), `"holes": [300, 1500]` (up to seven made-up holes in the line, in ms, at 8 s of the run, 16 s and so on), `"player": "wait"` or `"hold"` (the TV's player isn't told to wait before it runs dry, and with `hold` one picture stands for the second it then needs: `evidence/p30.10`) and `"sound": true`. Without that one there's no sound. With it, `"early": 120` plays everything 120 ms (0 to 300) before its picture, to find by ear how late the TV's speaker is. What fits goes into `EARLY_MS` in `live/sound.js`. It doesn't need `HAFA_GAMES_STAGE`.

`demo.mjs` gives it a room of its own, which no phone and no page can find. Somebody made up plays it: their numbers come in where a camera's do, and everything after that is the real thing. Nothing is kept.

**The family always comes first.** The demo doesn't begin while the games are open, also when nobody is in them yet. Whatever somebody does about the games on the family's page ends it, from the moment it's armed, and so does any key on the TV's remote while it runs: the games are there, with what was asked for. In each of these cases its marker is used up, so it doesn't come some other time. To go back to the photos early, press Back in the demo and once more in the games.

The run begins once the TV has said that it shows the video. If anything goes wrong before that, or there's no video within 20 s, the demo ends, leaves nothing open and asks for the photos. When the video is lost later, the canvas takes over, as in any game. Nobody gets the title picture of a hidden game before the TV has signed in. The scripts of its page are there from when the TV opens it, as for every game.

Its lines:

- `gamesDemo:start`
- instead of it `busy` (the games were open), `cancelled` (somebody used the family's page first), or `no-such-game` (it isn't there, or has no painter or no `demo`)
- the lines above, for its one run
- `gamesDemo:lantern:done:ms=…:people=…:height=…:painter=…:video=…:told=…:toldMost=…:lost=…:score=…` at the end. `done` is after the result, `late` when the time was up before it, `left` when somebody ended it, `broken` after an error in it. ms since it began until the painter's first picture and until the video was on the screen, the usual and the longest delay that the rules were told, and `lost=still`, `gone` or `none` with `lostAt`, when the canvas took over, or `no`

After each run `gamesLanternRound:[[byMove, late, endedAt, distance, delivered], …]:level,kind,pace` says how it went, without who it was. `kind` is how much kinder the level was after lost runs (0 to 2), and `0,0` is the course for measuring. A demo's `gamesLanternRound` or `gamesShapesRound` line is somebody made up, so leave it out when you look at how people do. `node games/test-show.mjs --out folder --demo '<the plan>'` is the same on your own computer.

### Choosing and starting a game

Three screens can choose a game, change its settings and start it. They follow the same rules, the last one wins, and every page is sent the result.

All three show the same list: "Again?", the up to four games this house plays, the last one first and then the most played (`againOf()`), then "Move: uses the camera" and "Phones: no camera", each by who it's for and then by `order`. No game is there twice. On every card is what one does (`goal`), and how many really play, both from `game.json` (`factsOf()` in `shelf.mjs`). One row of filters shows less of it: All, Camera, Phones, Kids. A filter is each screen's own, stays while the page is open, and isn't there without a game. On the TV, Up leads to them, OK shows those games, and Down goes to the first one. It also stays when somebody chooses a game it hides, and after a game: Play names the chosen one, and the ring stays where it was, or goes to the first game shown. A card always says how many play. Photos or words that are missing stand below that; for too few players the card is only grey.

Until somebody chooses, a house with the camera's files has the first game of the shelf chosen, Party Mix. One without has Picture Match-Up.

| | The crown player's phone (`/api/do`, always with `stage`) | The TV (signed signals) | The control socket |
|---|---|---|---|
| Choose | `choose-game`: `game` | `Choose <game>` | `/choose` |
| Change a setting | `set-option`: `game`, `key`, `value` | `Set <game> <key> <value>` | `/set` |
| Start | `start-game`: `game` | `Start <game>` | `/start` |
| Go on from the how-to | `continue` | `Continue <game>` | |
| After a game: show the games on the TV too | `another-game` | | |
| Skip the round | `skip` | `Skip <game> <stage>` | `/skip` |
| Stop the game, back to choosing with no points | `stop-game`: `game`, and any `stage` since that game began | `Stop <game> <stage>` | |
| Another game while one is on: that one stops, everybody comes along, and the screen before the new game opens | `list-games` for the list, then `play-game`: `game` | `Pause <game>` (the list is open, the game waits), then `Play <game> <stage>` or `Go on <game>` | `/play` |
| Pause, and go on | `pause-game` and `go-on`: `game`, without `stage` | `Go on <game>` | `/pause`, `/go-on` |
| Somebody is still here | `stay`, without `stage` | any key | |
| Close the games, back to the photos | `end-games`, without `stage` | End game | `/end` |

One phone chooses: the first one in, or a family phone that may run games as soon as it comes in. When it's away too long somebody else does, and it gets the choice back when it returns. That changes nothing in a game. With `let-choose` (`targetPlayerId`) it hands the choice on for good.

The play page remembers who a phone was (`localStorage`, `hafa-me`: animal, name, Little player), so with the letters or the TV's code it's one tap to be back in. Everybody can set `set-little` for themselves, and whoever chooses for everybody.

Choosing a game that can't be played now is refused with `needs-players`, `needs-photos` or `needs-words`, and the chosen one stays. Only phones that are here count. `/choose` may choose one that needs more people, because the family's page chooses before the phone it's on is in.

In `Skip` and `Stop`, `<stage>` is the stage somebody pressed them in, modulo `STAGE_MARKS` (`screen.mjs`), because the list of what the TV may sign is fixed. Skip is refused once that stage is over and while the game stands still, and Stop once that game is over. A game that has only gone on to its next round still stops.

Start names the game that was on the screen when somebody pressed it. From the TV and the control page it's refused if another one has been chosen since. From the phone it starts the game it names, which everybody then sees as the chosen one.

In a live game everybody sets for themselves how far their thumb goes, in five steps from Calm to Quick, before the game and in "…" during it. It stays on that phone (`localStorage`: `hafa-thumb-steer` and `hafa-thumb-slide`) and never reaches the server. Top speed is the same in every step. The steps are `FEELS` in `games/live/phone.js`.

On the TV, Back closes the settings, and in "Another game" it goes one step back, to the results. Otherwise it leads to the photos: at once while no game is on, and after "Stop playing?" during one. OK in a round opens a small bar with the sound, Skip and the way back. Between two rounds in front of the camera OK goes on to the next one, and while a game is paused it goes on with it. While a game waits for a phone OK offers to keep waiting, another game or the photos. What lies on top gets the keys, and nothing under it does: `topLayer` in `screen/tv.js` is the one order.

**Another game.** From every place it's the list, then the game, and while one is on one question: "Stop Pier Run and play Splat?" Looking at the list stops nothing. On the TV the game waits under it, and Back goes on with it. The seats, the camera and the crown stay.

**A player isn't a phone** (`standstill.mjs`, the one place for it). In front of the camera nobody needs one: a seat counts until somebody gives it up, and whoever stands in front of the house's camera counts too, so the remote alone is enough to choose and play a camera game. A game on the phones goes on without the ones that went dark as long as enough are here. With too few it stands still and says so, goes on when they're back, and after 5 minutes (`WAIT_MS`: a phone call, the door, a battery) ends with the points so far.

**While somebody paused, or is choosing another game,** the room takes no play from anybody: no phone, no hands, no camera, no guest from far away. Only what ends the pause counts: going on, another game or stopping. A tap that was on its way is dropped and the phone says nothing. A game that waits for a phone has no "Go on", because it has fewer phones than it needs.

**When the evening is over.** Never while a round goes by itself: every one of those ends by itself. Otherwise 10 minutes after the last tap, key or round (`NOBODY_MS` in `room.mjs`, TV mode only): a drink, or a quarrel about the next game. In the last minute (`LEAVING_MS`: the way from the kitchen) every screen asks "Still here?". Any key or a tap stays. The house's camera has no part in it: outside a game it never turns on by itself.

The how-to comes before every game but the live ones, `status: 'playing', stage: 'how-to'` on every page, for at most 15 s. A live game explains itself on its own first screen, where everybody is in their colour. That one stays at least 10 s (`READ_MS`) where another game would have its how-to, and the TV's view of it has `ready: true`. OK sends `Continue <game>` there too. Its goal and moving drawing, and the order of the games on every screen, come from each game's `game.json` (`shelf.mjs`). Playing the game that just ended again goes past it, and so does a phone that sends `known: true` with `start-game` because somebody has tapped "Got it" for that game on it before. The game's own rules only start after it, so a game has nothing to do for it.

## Games

Picture Match-Up and Draw and Guess are in this folder. Every other game is a folder in `games/modules/`: [how to write one](modules/README.md).

## Tests

Run the suite with `node --test choice.test.mjs lan-tls.test.mjs games/*.test.mjs games/samples/*/*.test.mjs` (uses ephemeral port 0 and temporary certificates/sockets).
