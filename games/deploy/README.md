# Install the game service

`install-games.sh` installs the phone game server beside the TV service and the control service. This is the runbook. Read the script before you run it as root.

The control service has to be installed first (see `control/deploy/README.md`), because its installer makes the shared folder.

## Rules

- Host names, addresses and account IDs go in the private settings file, never in Git.
- Run each step with `--dry-run` first. It prints every command that would change something and runs none. A few lines name a function in the script instead of a command.
- Every step can be run again after a failure, a power cut included. It ends in the same place.
- No step stops, restarts or changes the TV service or the control service. The only thing that touches the TV service is the last section of the setup, which you do by hand.
- `start` and `rollback` restart the game server, which ends any game in progress.

## Check by hand first

| Check | How |
| --- | --- |
| A free user ID and a free group ID between 200 and 499 | `dscl . -list /Users UniqueID`, `dscl . -list /Users PrimaryGroupID` and `dscl . -list /Groups PrimaryGroupID` don't show them |
| Parent folders belong to root, and nobody else can write to them | `ls -lde /usr/local /usr/local/lib /Library /Library/LaunchDaemons "/Library/Application Support" /private/var/db /private/var/log` |
| The shared folder is as the control installer left it | `ls -lde "/Library/Application Support/HafaTVShared"` says `drwxr-xr-x`, `root`, `wheel`, with no numbered lines |
| Nothing else uses the ports. The party version does while it runs | `sudo lsof -nP -iTCP:8756 -iTCP:8757 -sTCP:LISTEN` prints nothing |

## Who can see what

The shared folder is open for anyone to pass through (`root:wheel`, 0755). Each folder inside it is closed by its own group. The game account isn't in the photo group, so it can enter only the two folders below, and the control account can enter neither of them.

| Folder in `HafaTVShared` | Owner, group, mode | Holds |
| --- | --- | --- |
| `games-tls` | `agent:_hafagameshare`, 0750 | the game server's certificate copy |
| `games-tv` | `agent:_hafagameshare`, 0750 | the socket to the TV service |

Every account on the Mac can see the names, owners, modes and dates of the folders in `HafaTVShared`, as it could before, but nothing inside them. Two names are added.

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
| `account` | Creates the hidden `_hafagames` account, with no shell or password, and the `_hafagameshare` group holding it and `agent` | It refuses a taken ID, and an existing account with other settings. Fix those by hand |
| `folders` | Creates the two folders above and the log file | It names the link, owner or mode that's wrong |
| The certificate | See below. The server can't start without it | |
| `code` | Finds what the server imports, copies that and nothing else, and loads all of it as `_hafagames` before putting it in place | It names the missing file. The installed version stays |
| `start` | Checks the certificate copy, starts the server and waits until it holds port 8756 | `sudo tail -20 /private/var/log/hafa-games.log` says why |
| `verify` | Checks accounts, owners and modes, and that the game, photo, pairing and phone action files are closed to the wrong accounts | It names what's wrong. `account` and `folders` repair their own part |

`verify` lists the sockets that aren't there yet. Run it again when the TV service has made `games.sock`.

### The certificate

The keeper gets the games' own host name a DNS record and a certificate, and puts a copy in `games-tls`. Do this after `folders`. The keeper may be running, so replace it by rename:

```sh
bin=/Users/agent/.local/share/hafa-tv-home/bin
sudo -u agent install -m 700 "$release/MacPairing/deploy/dns-cert-keeper.sh" "$bin/dns-cert-keeper.sh.new"
sudo -u agent cp -p "$bin/dns-cert-keeper.sh" "$bin/dns-cert-keeper.sh.before-games"
sudo -u agent mv "$bin/dns-cert-keeper.sh.new" "$bin/dns-cert-keeper.sh"
sudo -u agent nano /Users/agent/.local/share/hafa-tv-home/secrets/cloudflare.env
```

Add one line, `HAFA_GAMES_HOST=` and the same name as `GAMES_HOST`, with no spaces. The shell reads that file, so a stray space there stops all three renewals. Within 15 minutes the keeper's log says `games: installed combined certificate`. A renewed copy is picked up by the running server within a second or two.

The same script renews the TV's and the control page's certificates, so look at the first run's other lines in that log too. If they show a new error, move `dns-cert-keeper.sh.before-games` back over the script as `agent`.

### Check it from a phone

The server refuses this Mac's own address, before it even shows its certificate. So `start` can't ask it for a page. It checks the certificate copy with the server's own rules, and then that the new server holds the port, which it only opens after accepting that certificate. The rest needs another device on the home Wi-Fi:

1. `https://games.example.test:8756/` (with the real name) opens with no warning.
2. `https://games.example.test:8757/` shows an error, because the connection is closed. That's the game screen, and it only answers the TV, while the TV service is opening a game.
3. Away from the home Wi-Fi, neither opens.

## Last: tell the TV service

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

## Update and go back

Prepare the new release, then run `code` and, straight after it, `start` from it. Between the two, a restart of the Mac would already run the new version. The version before it is kept only if it has worked, so a second broken release can't push out the good one. Running `code` twice with the same release changes nothing.

`rollback` puts back the last version that worked and starts it. If there's no earlier version, it starts the one that's installed. To go forward again, run `code` and `start` from the newer release.

To stop the games for now: `sudo launchctl bootout system/com.shimizu.hafa-games`. They come back when the Mac restarts, or with `start`.

## Remove it all

There's no script for this. In order:

1. Take the four settings out of the TV service, as described above, when nobody is using the TV.
2. Take `HAFA_GAMES_HOST` out of the certificate keeper's settings, or it will keep renewing the certificate and reporting a missing folder. Delete the games' DNS record.
3. `sudo launchctl bootout system/com.shimizu.hafa-games`, then delete `/Library/LaunchDaemons/com.shimizu.hafa-games.plist`.
4. Delete `/usr/local/lib/hafa-games` and anything beside it that starts with that name, `games-tls` and `games-tv` in `/Library/Application Support/HafaTVShared`, `/private/var/db/hafa-games-install` and `/private/var/log/hafa-games.log`. Leave the rest of `HafaTVShared` alone. The photos on the TV come from it.
   Delete the releases in `/usr/local/src/hafa-games-*`, and the games' certificate and key in the keeper's own folder, the ones named after `GAMES_HOST`.
5. `sudo dscl . -delete /Users/_hafagames` and `sudo dscl . -delete /Groups/_hafagameshare`.
