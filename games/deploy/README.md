# Install the game service

`install-games.sh` installs the phone game server beside the TV service and the control service. This is the runbook. Read the script before you run it as root.

The control service has to be installed first (see `control/deploy/README.md`), because its installer makes the shared folder.

## Rules

- Host names, addresses and account IDs go in the private settings file, never in Git.
- Run each step with `--dry-run` first. It prints every command that would change something and runs none. A few lines name a function in the script instead of a command.
- Every step can be run again after a failure, a power cut included. It ends in the same place.
- No step of this installer stops, restarts or changes the TV service or the control service. They're told about the games at the end: the TV service by hand, the control service by its own installer.
- `start` and `rollback` restart the game server, which ends any game in progress.
- Players far away stay off without the three `GAMES_FAR` settings: no account, no folder, no job, and the server gets no `HAFA_GAMES_FAR`. The files of the relay are copied either way, and nothing starts them.

## Check by hand first

| Check | How |
| --- | --- |
| A free user ID and two free group IDs between 200 and 499 | `dscl . -list /Users UniqueID`, `dscl . -list /Users PrimaryGroupID` and `dscl . -list /Groups PrimaryGroupID` don't show them |
| Parent folders belong to root, and nobody else can write to them | `ls -lde /usr/local /usr/local/lib /Library /Library/LaunchDaemons "/Library/Application Support" /private/var/db /private/var/log` |
| The shared folder is as the control installer left it | `ls -lde "/Library/Application Support/HafaTVShared"` says `drwxr-xr-x`, `root`, `wheel`, with no numbered lines |
| Nothing else uses the ports. The party version does while it runs | `sudo lsof -nP -iTCP:8756 -iTCP:8757 -sTCP:LISTEN` prints nothing |

## Who can see what

The shared folder is open for anyone to pass through (`root:wheel`, 0755). Each folder inside it is closed by its own group. The game account isn't in the photo group, so it can enter only the folders below. The control account can enter `games-control` and, if it's there, `games-photos`, and neither of the other two; the TV account can't enter `games-control` or `games-photos`; every other account is refused from all of them.

| Folder in `HafaTVShared` | Owner, group, mode | Holds |
| --- | --- | --- |
| `games-tls` | `agent:_hafagameshare`, 0750 | the game server's certificate copy |
| `games-tv` | `agent:_hafagameshare`, 0750 | the socket to the TV service |
| `games-control` | `_hafagames:_hafagamectl`, 0750 | the socket to the control service, and the file `tv-open` while the games are open on the TV |
| `games-far`, only with the `GAMES_FAR` settings | `_hafagames:_hafafar`, 0750 | the socket to the relay, and the file `open` while an evening is open |
| `games-photos`, only with `GAMES_PHOTOS=on` | `_hafacontrol:_hafagamectl`, 0750 | small copies of the photos chosen for the games, with their names and years. The control service writes them and the game server only reads them |

Every account on the Mac can see the names, owners, modes and dates of the folders in `HafaTVShared`, as it could before, but nothing inside them. Three names are added, one more with the photos and one more with players far away.

With the camera page there's one folder of the game account alone, `/private/var/db/hafa-games-state` (`_hafagames:wheel`, 0700). It holds one small file: a digest of the key of the phone or iPad that is the house camera, and a plain name for it, such as "iPad". `start` makes the folder. `gamesStateFolderWrong` in the log says that the server can't use it, and `gamesCameraFileFailed` that the file can't be read or written.

## Prepare a release

Root installs only from a folder that root alone can change. In a clean checkout of the reviewed commit:

```sh
release=/usr/local/src/hafa-games-$(git rev-parse --short HEAD)
sudo install -d -o root -g wheel -m 755 /usr/local/src "$release"
git -c tar.umask=022 archive HEAD | sudo tar -x --no-same-owner -C "$release"
installer="$release/games/deploy/install-games.sh"
```

The first time only, write the private settings. For an update, leave them as they are: this would replace them with the example.

```sh
sudo install -d -o root -g wheel -m 700 /private/var/db/hafa-games-install
sudo install -o root -g wheel -m 600 "$release/games/deploy/config.example" /private/var/db/hafa-games-install/config
sudo nano /private/var/db/hafa-games-install/config
```

## Steps, in order

Run each one as `sudo "$installer" STEP --dry-run`, then `sudo "$installer" STEP`. A step that worked ends with `OK: STEP`.

| Step | What it does | If it doesn't work |
| --- | --- | --- |
| `account` | Creates the hidden `_hafagames` account, with no shell or password, the `_hafagameshare` group holding it and `agent`, and the `_hafagamectl` group holding it and `_hafacontrol` | It refuses a missing `_hafacontrol` account, a taken ID, an existing account with other settings, or a group with anyone else in it, by name or by ID. Fix those by hand |
| `folders` | Creates the folders above and the log file | It names the link, owner or mode that's wrong |
| The certificate | See below. The server can't start without it | |
| `code` | Loads the game server from the release and copies the files it reads, and no others (see "Which files" below). Loads the copy too before putting it in place | It names the file that's missing or that it doesn't know. The installed version stays |
| `start` | Checks the certificate copy, passes `HAFA_GAMES_CONTROL` when the installed server reads it (and prints a line leaving it out if it doesn't yet), starts the server and waits until it holds port 8756 | `sudo tail -20 /private/var/log/hafa-games.log` says why |
| `verify` | Checks accounts, groups, owners and modes, that `_hafacontrol` can open `games-control` and not `games-tls` or `games-tv`, that `_hafagames` can't open the photo, control or pairing folders, and that other accounts are refused. Also that every installed file and folder is as `code` put it there: its content, owner and mode, with none lost or added | It names what's wrong. `account` and `folders` repair their own part, and `code` then `start` the files |
| `radio` and `radio-off` | Only if you want it: see "The AirDrop and AirPlay radio" | They say what's wrong. Run the same one again |
| `quiet` and `quiet-off` | Only if you want it: see "Other programs on this Mac" | They say what's wrong. Run the same one again |

`verify` lists the sockets that aren't there yet. Run it again when the TV service has made `games.sock` and the game server has made `control.sock`.

### Which files

The server reads all its files when it starts: pages, pictures, words, and what each game's `game.json` names. So `code` loads it once from the release, before changing anything, and installs exactly the files it read and the modules it imports. A new game needs no change here.

`code` stops, with the file's name, when:

- the server looks for a file that isn't there, even if the server would go on without it
- `games/` holds a file that the server didn't read and that isn't in `left_out` in `install-games.sh`, the list of tests, samples, tools and notes. Either the server should read it when it starts, or it belongs on that list
- a module names a folder beside itself (`MODULE_DIR`) and nothing in it was read
- a file's name isn't plain: letters, digits, `_`, `-` and `.`, and no `-` or `.` at its start

Looking at a release runs its code, in a dry run too. What keeps bad code out is that only root can change the release folder, which `code` checks first. To limit what a mistake can do, the code runs as `_www`, which owns nothing here and is in none of the groups, and Node's `--permission` lets it read that one folder and no other file, write no file and start no program. It can still use the network. Loading gets a minute at most. `--permission` needs Node 22.13 or later; with an older one `code` and `start` stop before they change anything. Checking the certificate is the one thing that still runs as `_hafagames`, because only that account can read the key. It has the same limits, plus reading `games-tls`.

`games/look/` is on the list because it's shared source: each game has its own copy of the drawings and styles it needs, and the control page's installer takes the icons. A file in it that the server does read when it starts is installed. `code` prints how many were left out because nothing reads them. A game's own `look/` folder (`games/modules/<game>/look/`) is on it too: the files of its painter are read and installed, and the studio and tools beside them stay behind.

Installed files belong to `root:wheel` with mode 0644, and folders 0755, whatever Git says. The list of them, with owner, mode and checksum, is `files.sha256` beside them. `verify`, `start` and `rollback` compare what's there with it, and `code` installs a damaged version again. A version from an installer that kept no list is used as it is, with a line that says so.

### The certificate

The keeper gets the games' own host name a DNS record and a certificate, and puts a copy in `games-tls`. Do this after `folders`. The keeper may be running, so replace it by rename:

```sh
bin=/Users/agent/.local/share/hafa-tv-home/bin
sudo -u agent install -m 700 "$release/MacPairing/deploy/dns-cert-keeper.sh" "$bin/dns-cert-keeper.sh.new"
sudo -u agent cp -p "$bin/dns-cert-keeper.sh" "$bin/dns-cert-keeper.sh.before-games"
sudo -u agent mv "$bin/dns-cert-keeper.sh.new" "$bin/dns-cert-keeper.sh"
sudo -u agent nano /Users/agent/.local/share/hafa-tv-home/secrets/cloudflare.env
```

Add one line, `HAFA_GAMES_HOST=` and the same name as `GAMES_HOST`, with no spaces. The shell reads that file, so a stray space there stops all three renewals. If `GAMES_INTERFACE` isn't the interface the TV service uses, also add `HAFA_GAMES_IFACE=` and that interface, or the name will point at the wrong address. Within 15 minutes the keeper's log says `games: installed combined certificate`. A renewed copy is picked up by the running server within a second or two.

The same script renews the TV's and the control page's certificates, so look at the first run's other lines in that log too. If they show a new error, move `dns-cert-keeper.sh.before-games` back over the script as `agent`.

### Check it from a phone

`start` checks the certificate copy with the server's own rules, and then that the new server holds the port, which it only opens after accepting that certificate. The rest needs another device on the home Wi-Fi:

1. `https://games.example.test:8756/` (with the real name) opens with no warning.
2. `https://games.example.test:8757/` shows an error, because the connection is closed. That's the game screen, and it only answers the TV, while the TV service is opening a game.
3. Away from the home Wi-Fi, neither opens, unless this Mac's home address is a route in your Tailscale network. Then the first one opens on phones with Tailscale on.

Phones that come over such a route all arrive with this Mac's own address, so the play page lets that address in. Together they have 64 connections and 50 tries a minute at the room code or an invitation, and each phone has 10 of those tries. The home Wi-Fi's phones keep their own. It also means that a program on this Mac can ask for the play page. It needs the room's code like anybody else. The game screen's port still refuses this Mac's own address.

## Last: tell the TV service and the control service

### Tell the TV service

Do this only when the installed TV service is a version that knows the game settings, and only when nobody is using the TV. It restarts the TV service.

1. `sudo -u agent /Users/agent/.local/lib/hafa-tv-home/hafa-tv-home status` says `app=launcher` or `app=off`.
2. Save the settings, then add the four lines below to `config.json`, before its last `}`. The line above them needs a comma at its end:

   ```sh
   cd / && lib=/Users/agent/.local/lib/hafa-tv-home
   sudo -u agent cp -p "$lib/config.json" "$lib/config.json.before-games"
   sudo -u agent nano "$lib/config.json"
   ```

   ```json
   "gamesHost": "games.example.test",
   "gamesDir": "/Library/Application Support/HafaTVShared/games-tv",
   "gamesOwner": "_hafagames",
   "gamesGroup": "_hafagameshare"
   ```

3. `sudo -u agent "$lib/hafa-tv-home" validate` prints `Configuration valid.` If it prints anything else, put the saved file back.
4. `sudo launchctl kickstart -k system/com.shimizu.hafa-tv-home`. After a minute `status` says `host=listening`. Press Home on the remote and check that Hafa TV opens with its photos and tiles.
5. The game server's log says `tvLinkConnected`. Run `sudo "$installer" verify` again. It now checks the socket too.

To undo it, move `config.json.before-games` back over `config.json` as `agent` and repeat step 4. The games then stop being offered, and everything else stays as it was.

### Tell the control service

Do this after `account`, `folders` and `start`, when the installed control server is a version with the Games page. The control service's own installer does it. It restarts the control page, which is away for a few seconds, and leaves the TV service alone.

1. Add these four lines to the control installer's settings file. The first is `GAMES_HOST`, and the last two are `GAMES_UID` and `GAMES_CONTROL_GID`, all three from the games' settings file:

   ```sh
   sudo nano /private/var/db/hafa-control-install/config
   ```

   ```text
   HAFA_CONTROL_GAMES=games.example.test
   HAFA_CONTROL_GAMES_DIR=/Library/Application Support/HafaTVShared/games-control
   HAFA_CONTROL_GAMES_UID=000
   HAFA_CONTROL_GAMES_GID=000
   ```

2. Run its `network` step from this release. It refuses a missing or wrong line before it stops anything. The restart also gives the service its new group, `_hafagamectl`, which a running service doesn't see:

   ```sh
   control_installer="$release/control/deploy/install-control.sh"
   sudo "$control_installer" network --dry-run
   sudo "$control_installer" network
   ```

3. Check it. This prints `4`:

   ```sh
   sudo grep -c HAFA_CONTROL_GAMES /Library/LaunchDaemons/com.shimizu.hafa-control.plist
   ```

   If it prints `0`, the step also said that this version of the control server doesn't know the games settings yet. Nothing is wrong: the control page works without games. Update both services with `update` first (see `control/deploy/README.md`), which adds the lines by itself.

   Then open the control page and its Games page, and run `sudo "$installer" verify` again. It now checks `control.sock` too.

From then on every step of the control installer keeps the four lines, `update` and `rollback` included. Older control installers stop at them with `unknown setting`, before changing anything, so use only this version or a later one, also for `rollback`.

To undo it, take the four lines out of the settings file and run `sudo "$control_installer" network` again. The check then prints `0`, and the file is exactly what it was before.

## Family photos in the games

Photo Reveal and Guess the Year play with photos that somebody chose for the games on the control page. Without the settings below they say "Needs photos", and the other games don't notice. Do this only when the family agrees to see its photos in the games, and when both services are installed from a release that has this section, or a later one.

What goes where:

- The control service puts five sizes of each chosen photo in `games-photos`, with a list of names and years. The list is good for ten minutes and is renewed about every five.
- The game server reads that folder and can't write in it or open the rest of the photos. Its pictures go only to the TV, one step at a time, under a new address each round.
- A hidden or deleted photo leaves the folder at once and a running game within 10 seconds.
- Names and years aren't in either service's log.

### Update first

On a Mac that has the games without photos, prepare the new release for both installers and run these. Nothing about photos changes yet, and the settings files stay as they are:

1. `sudo "$control_installer" update`, when nobody is watching. It restarts the TV service, so press Home on the TV remote afterwards. `update-page` refuses the first release with this section, because the TV service has a copy of the files that changed. Later releases may work with `update-page`: it says so itself, before it changes anything.
2. `sudo "$installer" code`, then `sudo "$installer" start`. This ends any game in progress. It's the same when an earlier release was installed with `code` and never started.
3. `sudo "$control_installer" verify` and `sudo "$installer" verify`.

`account` and `folders` don't have to run again for this. From then on use only the new release's installers, because the older ones stop at the new settings with `unknown setting`.

If the Swift code is the same as in the control service's installed release, the programs can be copied from it instead of built. "Reuse the installed programs" in `control/deploy/README.md` has the check and the command.

### Switch it on

1. Add this line to the games' settings file, `/private/var/db/hafa-games-install/config`:

   ```text
   GAMES_PHOTOS=on
   ```

2. Make the folder: `sudo "$installer" folders --dry-run`, then `sudo "$installer" folders`.
3. Add these two lines to `/private/var/db/hafa-control-install/config`. The number is `GAMES_CONTROL_GID` from the games' settings file:

   ```text
   HAFA_CONTROL_GAME_PHOTOS=/Library/Application Support/HafaTVShared/games-photos
   HAFA_CONTROL_GAME_PHOTOS_GID=000
   ```

4. `sudo "$control_installer" network --dry-run`, then `sudo "$control_installer" network`. The control page is away for a few seconds and the TV service keeps running. If it says the control server doesn't know the photos for the games yet, that server is too old. Update it first.
5. `sudo "$installer" start`. This ends any game in progress.
6. `sudo "$installer" verify` and `sudo "$control_installer" verify`. The first says `list.json` isn't there yet until somebody has chosen a photo. The second also checks that the folder has no access rules, that `_hafagamectl` holds the two service accounts and nobody else, and that the game account can't open the TV's photos.
7. On the control page, choose photos with **Photos for games**. The Games page and the TV say how many more a game needs. Photo Reveal counts names, and Guess the Year counts photos with a year.
8. With enough photos chosen, start Photo Reveal and hide the photo that's on the TV. The game leaves it within 10 seconds.

### Switch it off

Take the lines out of both settings files, then run `sudo "$control_installer" network` and `sudo "$installer" start`. The first empties the folder between stopping the old control server and starting the new one. The choices, names and years stay in the control service's own database, so switching it on again brings them back.

To take the photos out of the games at once, without a restart of the control page, use **Photos for games** on the page.

### When the control service goes back to an older version

Whenever the control server that's about to start doesn't look after `games-photos`, this release's control installer empties the folder first, `rollback`, `rollback-page` and the automatic way back included. The games then have no family photos. The choices stay in the database, and a later `update` fills the folder again.

Always use the newest release's control installer to go back. An older one doesn't know the folder and leaves the files in it. The games stop using them when the list runs out, within 10 minutes, but a photo hidden in that time stays in the games until then. Empty the folder by hand if you did use an older one:

```sh
sudo find -x "/Library/Application Support/HafaTVShared/games-photos" -mindepth 1 -delete
```

If an installer says it couldn't empty the folder, do the same.

## Players far away

Somebody in another house can play along through a messenger of your own (`games/far/messenger`). At home one small program, the relay, calls that messenger. This section installs the relay. It doesn't put a messenger on the internet, and with these settings alone nothing goes out: that starts when somebody who can manage opens an evening on Play.

- The relay runs only while an evening is open. The game server makes the file `open` in `games-far`, launchd sees it and starts `far-run.sh`, and that ends when the file is gone. At all other times no process of it is there.
- It has an account of its own, `_hafafar`, with no shell, password or home folder. The account can reach the games' socket for it and nothing else in `HafaTVShared`.
- It stands behind two walls. The firewall rule (`far-wall.rules`) lets the account call only the addresses that Cloudflare publishes, on port 443. That keeps it from the play page too, on every address of this Mac. The sandbox (`far-wall.sb`) lets the program use port 443, name lookups and that one socket, start no other program, write no file and read nothing under `/Users`.
- The rule is tried at every start: the account calls itself on this Mac, which has to work before the rule is in and fail after. If it doesn't, or if that can't be told, the relay isn't started. It's tried again every half minute. Every five seconds `far-run.sh` also looks whether the firewall is on, whether its main rules are the two that macOS comes with, whether it covers every interface, whether no other rule comes before ours, and whether our rules and addresses are exactly the ones that were loaded. When something is missing, the relay is killed at once and the evening is over. So a macOS update that changes the firewall ends in no evening, not in an open one.
- The rule goes into Apple's own anchor, so no file of the system changes, and it's taken out again when the evening is over. macOS counts who switched the firewall on. Our number is in `/private/var/run/hafa-far.token` until it's given back, and nobody else's is touched.
- Only one `far-run.sh` works at a time. One that's killed leaves its rule in. The next evening, `start` or `rollback` takes it out first.
- An `open` that's left over, from before a restart or older than an evening can last, is taken away. So nothing runs for longer than one evening, whatever the game server does.

The rule is about addresses, not names: it can't tell your messenger from another site at Cloudflare. That it calls only yours is up to the relay itself.

### Switch it on

1. Choose a free user ID and a free group ID (see "Check by hand first") and add the three lines to `/private/var/db/hafa-games-install/config`. The address is `https://` and the name, with nothing after it:

   ```text
   GAMES_FAR_MESSENGER=https://messenger.example.test
   GAMES_FAR_UID=000
   GAMES_FAR_GID=000
   ```

2. Run `account` and `folders`, each with `--dry-run` first.
3. Make the key. This writes a new one and shows it to nobody. The messenger needs the same one, and without that it doesn't answer:

   ```sh
   sudo sh -c 'umask 077; openssl rand -base64 32 | tr "+/" "-_" | tr -d "=\n" > /private/var/db/hafa-far/key'
   sudo chown root:_hafafar /private/var/db/hafa-far/key
   sudo chmod 440 /private/var/db/hafa-far/key
   ```

4. Tell the control service the same address, so the links the family shares can lead nowhere else, whatever the game server says. It needs a control server from this version or later, and the games lines from "Tell the control service". Add this to `/private/var/db/hafa-control-install/config`, run the control installer's `network` step as described there, and then its `verify`, which compares the line with the running job:

   ```text
   HAFA_CONTROL_MESSENGER=https://messenger.example.test
   ```

   Without this line the page has nothing about playing off island. When it isn't the address in step 1, an evening opens but the page shows no link, and `/private/var/log/hafa-control.log` says `controlWrongMessenger`.
5. Run `code`, `start` and `verify`. `start` ends any game in progress. It also puts the firewall rule in, tries it and takes it out again. If it doesn't hold, the games run, players far away stay off, and it says so.

`start` and `verify` stop when the key is missing, has another owner or mode, or isn't one key. They never print it. A key that's changed counts from the next evening.

`sudo tail -20 /private/var/log/hafa-far.log` says why an evening didn't open or ended by itself. No names, links or addresses are in it.

If a command ends with "what the relay left in the firewall couldn't be taken out", the games run and players far away stay off. The lines before it say what. Run it again. If it says the same, restart the Mac: that clears all of it. `sudo pfctl -s References` shows who has the firewall on.

### Switch it off

Close an open evening on the page first. Take `HAFA_CONTROL_MESSENGER` out of the control installer's settings file and run its `network`. Then take the three lines out of the games' settings file and run `start`. The job is gone and the game server no longer has the socket. The account, the folder and the key stay for the next time. `rollback` to a version from before this section switches it off as well, and `start` from a newer one brings it back.

An installer of either service from before this section stops at the new settings with `unknown setting`.

## The camera page

Pier Run can use a phone or iPad as a camera. By default it offers thumb play. The camera needs a 17 MB body model that stays out of Git. Fetch it once and copy it into each release. Do this between "Prepare a release" and `code`, in the same clean checkout:

```sh
node games/camera/fetch-model.mjs "$HOME/hafa-camera-model"
sudo /usr/bin/perl "$release/games/deploy/place-camera-model.pl" "$HOME/hafa-camera-model"
```

The first, as yourself, asks the npm registry and Google's model storage and keeps only files with the checksums in `games/camera/model.sha256`. Run again, it fetches nothing that's there already. The second, as root, fetches nothing. It takes only the names in the release's own `model.sha256`, follows no link, reads no more than the size given there, and writes the bytes it has checked into the release, `root:wheel` 0644. If one file is wrong it writes none. The installer checks them again and refuses a missing, changed or extra file. The server checks them once more when it starts, and leaves the page out if one is wrong. From then on nothing is fetched from outside, not by the server and not by the page.

1. Add `GAMES_CAMERA=on` to `/private/var/db/hafa-games-install/config`.
2. Run `code`, `start` and `verify`. `start` ends any game in progress.
3. On the family page, open the games and choose **Add a camera** at the top. Scan the code with the phone or iPad that will stay under the TV. The first camera game shows how to place it.

The camera stays through an update, `rollback` and a restart, because the folder `hafa-games-state` isn't part of a version. A version from before the house camera doesn't read the folder, and `start` says so. The camera is back with the next version that does. If the file is lost or damaged, there's simply no camera until somebody adds one.

To switch it off, take the line out and run `start`. The next `code` from a new release then leaves the model out as well. Every later release needs the two commands again for as long as the page is on: without them `code` stops and says so.

An installer from before this section stops at the new setting with `unknown setting`. `rollback` with this one leaves the page out of a version that was installed without it.

## Games drawn on this Mac

A game that can be drawn with more than the TV can do (now Lantern Run) goes to the TV as a video, drawn by a Chrome that nobody sees. It needs Google Chrome in `/Applications` and is off by default.

1. Add `GAMES_STAGE=1080` to `/private/var/db/hafa-games-install/config`. With `720` the Mac has less to do.
2. Run `start` and `verify`. `start` ends any game in progress.
3. Open the game and play. `gamesShow:lantern:ready` and then `gamesShow:lantern:tv:shown` in the log mean that the TV shows the video. `tv:none`, `tv:still` and `tv:gone` say when it didn't ("The picture drawn here" in `games/README.md`). The game goes on without it.

To look at it on the TV with nobody in front of it, also without that line, use the demo: the exact commands are in `evidence/p30.4b/README.md`, and what it does in "A demo on the TV" in `games/README.md`.

To switch it off, take the line out and run `start`. That Chrome runs only while such a game is open. If the game server is killed, it ends by itself, and the next start cleans its temporary folder.

`rollback` to a version from before this section leaves it out and says so, and a newer one brings it back. An installer from before it stops at the new setting with `unknown setting`.

## The AirDrop and AirPlay radio

A Mac has a second radio network for AirDrop and AirPlay, `awdl0`. It shares the antenna with the Wi-Fi, which then has a hole of about 90 ms every two seconds. Photos don't mind, a game drawn on this Mac does. The `radio` step puts in a small program that keeps `awdl0` off while the games are open on the TV, demos included, and only then. Meanwhile AirDrop, AirPlay and Sidecar don't work to or from this Mac.

Only root can turn it off, so this program runs as root, and it can do nothing else. `quiet-radio.sh` looks at one file, `tv-open` in `games-control`: that it's there, that it belongs to `_hafagames`, and that it's less than a minute old. It never reads what's in it. The game server makes the file when the TV has signed in, renews it every 15 seconds and deletes it at the end. There's no sudo rule.

The radio comes back in about two seconds when the games close or their server stops. It also comes back

- within about a minute when the server was killed or hangs, because the file gets too old
- when this program is stopped. When it was killed, launchd starts it again, and it finishes what the one before left
- when the Mac restarts, and with `radio-off`

If `GAMES_INTERFACE` isn't the Wi-Fi, the radio is left alone. So is one that somebody else turned off. macOS sometimes turns it on by itself, and then it's off again after two seconds.

### Switch it on

1. Run `code` and `start` from this version or later. An earlier game server doesn't make the file, and the radio then stays on.
2. Run `radio --dry-run`, `radio` and `verify`. They don't interrupt a game. Later releases need `radio` again only when `verify` says that the program isn't the one in the release.
3. Open the games on the TV. `ifconfig awdl0` no longer says `UP`, and does again after they close.

`sudo tail -20 /private/var/log/hafa-games-radio.log` says when and why, without addresses:

- `radioOff:reason=gamesOpen`
- `radioOn:reason=…:again=…`. The reason is `gamesClosed`, `gamesSilent` (the file got too old), `helperStopped`, `byHand` (`radio-off`), `notWifi` or `notClear` (the file or the settings aren't as they should be). `again` is how often macOS had turned it on in between
- `radioOffFailed` and `radioOnFailed`: it didn't work, and it's tried again every two seconds. If the radio can't be turned off on this Mac, `GAMES_STAGE=720` needs less of the Wi-Fi
- `radioLeftAlone:reason=…`: nothing was touched

`gamesTvOpenFailed` in the game server's log means that it can't make the file.

### Switch it off

`radio-off` turns the radio on, and takes the program and its job away. Only its log stays. If the radio has to come back right now, run that. `sudo ifconfig awdl0 up` alone holds for two seconds while the games are open.

`rollback` leaves the program where it is. With a version from before this section the radio simply stays on.

## Other programs on this Mac

A game drawn on this Mac has 17 ms for each picture. Somebody else's test runs or builds on the same Mac take that away. The `quiet` step puts in a small program that slows the programs of one account, `agent`, while the games are open on the TV, demos included, and only then. They go into macOS's background: they get the small cores and wait for the disk. Nothing is stopped, closed or started again.

**What gets slow takes much longer, often eight times and more.** Tests and builds of that account can run into their own time limits meanwhile. So can any service that runs as `agent` and isn't named below.

Only root can do this to another account's programs, so `quiet-mac.pl` runs as root. It hears the same one yes or no as the radio's program, the file `tv-open`, and never reads what's in it. It never slows

- a program of any other account, root's included. It takes no account but `agent`, whatever the settings say
- a part of macOS, or a simulated phone's own system
- the TV's helper in `hafa-tv-home` with the scripts there, and what they start
- what somebody had put in the background before. It's still there afterwards

It looks every four seconds. Most new programs are slow from the start, because they have it from the one that started them. If `agent` starts something for another account that way, it's fast again at the next look.

Everything is back in two or three seconds when the games close or their server stops. It also comes back

- within about a minute when the server was killed or hangs, because the file gets too old
- when this program is stopped. When it was killed, launchd starts it again, and it finishes what the one before left, from a note only root can read
- when the Mac restarts, and with `quiet-off`

It's a second program beside the radio's, with its own job, note and log. Neither can take the other along, each can be switched off alone, and the radio's stayed as it was.

### Switch it on

1. The game server has to be from the version with the radio's program or later.
2. Add `GAMES_SLOW_ACCOUNT=agent` to `/private/var/db/hafa-games-install/config`.
3. Run `quiet --dry-run`, `quiet` and `verify`. They don't interrupt a game. Later releases need `quiet` again only when `verify` says that the program isn't the one in the release.

### Two levels

`GAMES_SLOW_LEVEL=all` is what happens without that line. With `GAMES_SLOW_LEVEL=busy` a program is slow only after it has used more than a fifth of a core between two looks, and then stays so, with what it starts from then on. Shells, editors and short commands keep their speed, but a build has its first four to eight seconds for itself, and so has each new one that isn't started by a slow one.

A change in the file counts at the next look, also during a game. No step is needed. Everything goes back first, and the log then begins a new `quietOn`.

There's nothing between these two. On an Apple Mac with far too much to do, `renice 20` and the tiers of `taskpolicy` (`-t 5`, `-l 5`) left a program between 90 and 99 percent of its work, and the background about 14.

### The log

`sudo tail -20 /private/var/log/hafa-games-quiet.log` says when and how many, never which:

- `quietOn:reason=gamesOpen:level=…:programs=…:before=…`: how many are slow at the first look, and how many programs on the Mac were in the background before
- `quietOff:reason=…:programs=…:most=…:seconds=…:own=…ms`: how many were put back, the most at one time, how long it was, and the processor time this program took for it. The reason is `gamesClosed`, `gamesSilent` (the file got too old), `helperStopped`, `byHand` (`quiet-off`), `newSetting`, `noAccount`, `notThatAccount`, `unknownAccount` or `notClear` (the file or the settings aren't as they should be)
- `quietFailed` and `quietOffFailed`: it didn't work for all of them, and it's tried again
- `quietLeftAlone:reason=…`: nothing was touched. `notThisMac` means that this macOS lists its programs in another way than the ones before

### Switch it off

`quiet-off` puts everything back at once and takes the program and its job away. Only its log stays. The two settings do nothing without it. Take them out before an installer from before this section is used: it stops at them with `unknown setting`.

To have everything back during a game without taking it out, remove the `GAMES_SLOW_ACCOUNT` line. That counts within two seconds.

## Update and go back

Prepare the new release, then run `code` and, straight after it, `start` from it. Between the two, a restart of the Mac would already run the new version. The version before it is kept only if it has worked and its files are unchanged, so a second broken release can't push out the good one. Running `code` twice with the same release changes nothing.

`rollback` puts back the last version that worked and starts it. If there's no earlier version, it starts the one that's installed. To go forward again, run `code` and `start` from the newer release.

### From the installer before the control socket

A Mac whose games were installed before there was a `games-control` folder goes up like this. The game server keeps running until `start`:

1. Prepare the new release. Choose a free group ID (see "Check by hand first"), and add it to `/private/var/db/hafa-games-install/config` as a new line, `GAMES_CONTROL_GID=` and the number. Without that line every step stops before it changes anything.
2. Run `account`, `folders`, `code` and `start`, in that order, then `verify`. The first two add the new group and folder and leave the rest as it is.
3. Do "Tell the control service" above.

From then on use only the new release's installer, also for `rollback`: `sudo "$installer" rollback` brings the earlier game server back and leaves out the setting that one doesn't know. The old installer stops at the new line in the settings file with `unknown setting`, before changing anything.

To stop the games for now: `sudo launchctl bootout system/com.shimizu.hafa-games`. They come back when the Mac restarts, or with `start`.

## Remove it all

There's no script for this. In order:

1. Take the four settings out of the TV service, as described above, when nobody is using the TV.
2. Take the four `HAFA_CONTROL_GAMES` lines, and the `HAFA_CONTROL_MESSENGER` line and the two `HAFA_CONTROL_GAME_PHOTOS` lines, if they're there, out of `/private/var/db/hafa-control-install/config` and run `sudo "$control_installer" network`, as described above. The check there prints `0`. From then on the control service no longer looks at `games-control` and `games-photos`, which step 5 deletes. The family's choices of photos stay in its database.
3. Take `HAFA_GAMES_HOST` out of the certificate keeper's settings, or it will keep renewing the certificate and reporting a missing folder. Delete the games' DNS record.
4. If they're there, `sudo "$installer" radio-off` and `sudo "$installer" quiet-off`. `sudo launchctl bootout system/com.shimizu.hafa-games`, then delete `/Library/LaunchDaemons/com.shimizu.hafa-games.plist`. If it's there, first the same with `com.shimizu.hafa-games-far`.
5. Delete `/usr/local/lib/hafa-games` and anything beside it that starts with that name, `games-tls`, `games-tv`, `games-control`, `games-photos` and `games-far` in `/Library/Application Support/HafaTVShared`, `/private/var/db/hafa-games-install`, `/private/var/db/hafa-games-state`, `/private/var/db/hafa-far`, `/private/var/log/hafa-games.log`, `/private/var/log/hafa-games-radio.log`, `/private/var/log/hafa-games-quiet.log` and `/private/var/log/hafa-far.log`. Leave the rest of `HafaTVShared` alone. The photos on the TV come from it.
   Delete `dns-cert-keeper.sh.before-games` beside the keeper, the releases in `/usr/local/src/hafa-games-*`, and the games' certificate and key in the keeper's own folder, the ones named after `GAMES_HOST`.
6. `sudo dscl . -delete /Users/_hafagames`, `sudo dscl . -delete /Groups/_hafagameshare` and `sudo dscl . -delete /Groups/_hafagamectl`. With players far away also `/Users/_hafafar` and `/Groups/_hafafar`.
7. Both other services were started while the two groups still existed, and a running service keeps its groups. Restart them when the TV is off or on Hafa TV: `sudo launchctl kickstart -k system/com.shimizu.hafa-control`, then `sudo launchctl kickstart -k system/com.shimizu.hafa-tv-home` and press Home on the TV remote.
