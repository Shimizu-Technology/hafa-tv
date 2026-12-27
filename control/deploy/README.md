# Install the control service

`install-control.sh` installs the control server on the Mac that runs the TV service, moves the TV service onto its published photos, updates both, and goes back when something is wrong. This is the runbook. Read the script before you run it as root.

## Rules

- Host names, addresses and account IDs go in the private settings file, never in Git.
- Run each step with `--dry-run` first. It prints every command that would change something and runs none. A few lines name a function in the script instead of a command.
- Every step can be run again after a failure. It ends in the same place.
- Before stopping the TV service, the installer prints the recovery commands (rerun the step, `rollback`, and the plain start command). If a step fails after stopping the TV service, it prints `rollback` and the start command again.
- Nothing touches the TV service while someone may be watching. Turn the TV off or leave it on Hafa TV.
- Nobody edits the old photo folder by hand between `stage` and the end of `switch`.

## Check by hand first

| Check | How |
| --- | --- |
| Two free IDs between 200 and 499 | `dscl . -list /Users UniqueID` and `dscl . -list /Groups PrimaryGroupID` don't show them |
| Parent folders belong to root, nobody else can write to them, and they pass no access rules on | `ls -lde /usr/local /usr/local/lib /Library /Library/LaunchDaemons "/Library/Application Support" /private/var/db /private/var/log`. Numbered lines under a folder are access rules. Look for `inherit`. Homebrew and other installers sometimes give `/usr/local/lib` to an ordinary account, and the script then refuses |
| Who can replace Node | `ls -l /opt/homebrew/bin/node`. Both services run whatever is there |
| The start command is written down somewhere other than this Mac | `sudo launchctl bootstrap system /Library/LaunchDaemons/com.shimizu.hafa-tv-home.plist` |
| No certificate renewal is due today | `openssl x509 -in CERTIFICATE -noout -enddate` for the TV's certificate shows more than 31 days left |
| How long the TV service takes to stop. The script waits 45 seconds | With the TV off, run `sudo launchctl bootout system/com.shimizu.hafa-tv-home`, count until `sudo launchctl print system/com.shimizu.hafa-tv-home` finds nothing, then run the start command |
| Node runs as the control account. Do this after the `account` step | `cd / && sudo -u _hafacontrol /opt/homebrew/bin/node -e "require('node:sqlite'); console.log('ok')"` |

## Prepare a release

Root installs only from a folder that root alone can change. Build as yourself in a clean checkout of the reviewed commit, then make a root-owned copy:

```sh
swift build --package-path MacPairing -c release --product hafa-tv-home
swift build --package-path MacPairing -c release --product hafa-photo-convert
release=/usr/local/src/hafa-tv-$(git rev-parse --short HEAD)
sudo install -d -o root -g wheel -m 755 /usr/local/src "$release" "$release/bin"
git -c tar.umask=022 archive HEAD | sudo tar -x --no-same-owner -C "$release"
sudo install -o root -g wheel -m 755 MacPairing/.build/release/hafa-tv-home MacPairing/.build/release/hafa-photo-convert "$release/bin/"
installer="$release/control/deploy/install-control.sh"
```

Then write the private settings:

```sh
sudo install -d -o root -g wheel -m 700 /private/var/db/hafa-control-install
sudo install -o root -g wheel -m 600 "$release/control/deploy/config.example" /private/var/db/hafa-control-install/config
sudo nano /private/var/db/hafa-control-install/config
sudo nano /private/var/db/hafa-control-install/expected-hidden
```

`expected-hidden` lists every photo that must stay hidden, one file name per line. Write it from what you know, not from the hidden folder, because its job is to notice when that folder is missing a photo. If a listed photo is gone for good, put its name in `accepted-missing-hidden` in the same place too.

## Steps, in order

Run each one as `sudo "$installer" STEP --dry-run`, then `sudo "$installer" STEP`. A step that worked ends with `OK: STEP`.

| Step | What it does | If it doesn't work |
| --- | --- | --- |
| `account` | Creates the hidden `_hafacontrol` account, with no shell or password, and the `_hafashare` group holding it and `agent` | It refuses a taken ID, and an existing account with other settings. Fix those by hand |
| `folders` | Creates the service's folders and its log file | It names the link, owner or mode that's wrong |
| `code` | Installs the control server and the photo converter | Prepare the release again if a file is missing |
| `private` | Starts the control server with no network listener, and waits for it to answer | `sudo tail -20 /private/var/log/hafa-control.log` says why |
| `verify` | Checks accounts, owners and modes, and that neither service can read the other's private data | It names what's wrong. `account` and `folders` repair their own part |
| `stage` | Copies the shown and hidden photos to a temporary folder, imports them, checks the report and the published set, and removes the copy | The TV hasn't changed. Fix the photo or list it names and run it again |
| `switch` | Stops the TV service, renames its photo folder to `photos-archive`, installs the new version and waits until it's listening | Run the printed start command, or `rollback` |
| `rollback` | Rehearse it now. The TV should show Hafa TV with no photos | See "Go back" |
| `switch` | Again, to go forward. The photos were already handed over, so it doesn't check them again | As above |
| `network` | Opens the control page on the home network and waits for a trusted answer on port 8755 | It needs the control certificate. See below |

`stage`, `switch` and `update` also repeat what `verify` checks.

**The control certificate.** Install the current `MacPairing/deploy/dns-cert-keeper.sh` and add `HAFA_CONTROL_HOST` to the keeper's private settings after `folders`. On its next run its log says `control: installed combined certificate`.

**Another interface for the control page.** The page can use a different interface from the TV service, for example Wi-Fi when the cable is slow. Set `CONTROL_INTERFACE` in this installer's settings and `HAFA_CONTROL_IFACE` in the keeper's settings to the same name, run the keeper once, then run `network`. The TV service isn't touched. Without `HAFA_CONTROL_IFACE` both names follow the TV service's interface.

**One address, at home and away.** Optional: the page without a port in its address, and the same address over Tailscale. See "One address, without a port" below.

**The first owner.** After `network`:

```sh
cd /
control() { sudo -u _hafacontrol env "HAFA_CONTROL_STATE=/Library/Application Support/HafaControl" /opt/homebrew/bin/node /usr/local/lib/hafa-control/control/cli.mjs "$@"; }
control first-owner     # open the link on the owner's device and tap "Ask to join"
control confirm CODE    # after comparing the code on that device
```

**The phone games.** Four optional lines in the settings file put the Games page in touch with the game server. When to add them, and how to take them out, is in `games/deploy/README.md`, under "Tell the control service". One more, `HAFA_CONTROL_MESSENGER`, is for family off island ("Players far away" there). Two more lines let the games use photos that the family chose for them. See "Family photos in the games" there.

## Update both services

Prepare the new release, then run `update` from it. It installs the TV service first, waits until it's listening, then installs the control server in the mode it was in. It keeps the version it replaced for `rollback`. If an update fails, you can fix the release and run `update` again. The version to go back to stays the last one that worked.

## Update only the page

`update-page` installs this release's control server and page and leaves the TV service running, so the photos stay on the TV and nobody has to press Home. It works while someone is watching. The page itself is away for a few seconds.

It refuses, and names what changed, when the release differs in anything the TV service has: its program, any module or page beside it, the settings the installer writes into its `config.json`, or its job file. Then nothing has changed, and the release needs `update`.

**Reuse the installed programs.** Building the same Swift code twice gives two different files, and `update-page` can't tell those from a real change. So for a page-only release, don't build. Follow "Prepare a release" without the two `swift build` lines and the last `sudo install` line, and copy the programs from the release that's installed now. `installed` is the commit it was made from. If the Swift code did change, the first line stops, and this isn't a page-only release:

```sh
git diff --exit-code --stat "$installed" HEAD -- MacPairing/Package.swift MacPairing/Sources &&
sudo install -o root -g wheel -m 755 "/usr/local/src/hafa-tv-$installed/bin/hafa-tv-home" "/usr/local/src/hafa-tv-$installed/bin/hafa-photo-convert" "$release/bin/"
```

Then:

```sh
sudo "$installer" update-page --dry-run
sudo "$installer" update-page
```

- If the new page doesn't start, the page from before is put back by itself, and the script says so. That can take three minutes, because a first start may have photos to prepare.
- `rollback-page` goes back to the page before the last `update-page`, also without touching the TV service. It works once. Read "Go back" about open invites first. `rollback` still goes back to both versions from before the last `update`.
- After a power cut in the middle, run `rollback-page`. The TV service isn't affected.
- If it says the TV service's job file differs, compare `MacPairing/deploy/com.shimizu.hafa-tv-home.plist` with the one in `/Library/LaunchDaemons`. No step installs that file. Put the right one in place by hand. The TV service reads it the next time it's loaded.

## One address, without a port

The page is then `https://CONTROL_HOST`, at home and wherever a phone has Tailscale on. The two parts don't need each other: the first opens port 443, the second lets phones over Tailscale reach the home address. `control/README.md` says what the page does with both, under "One address, at home and away".

### The order, and what the family notices

Everything here is done by hand, by whoever looks after this Mac. The details are in the two parts below.

| | What to do | What the family notices |
| --- | --- | --- |
| 1 | Look that nothing else has port 443 on the home address | Nothing |
| 2 | Install this release with `update-page`, without the new setting | The page is away for a few seconds. The TV keeps running, also while somebody watches |
| 3 | Add `CONTROL_WITHOUT_PORT=yes`, then `network --dry-run`, `network` and `verify` | The page is away for a few seconds again. An open page can say that it can't reach the Mac for up to about 20 seconds, then goes on by itself and moves to the address without a port. Nobody signs in again. Links that were sent before keep working |
| 4 | Open the address without a port on a signed-in phone, at home | Nothing |
| 5 | Announce the home address to Tailscale, with the routes from before | Nothing. It does nothing until it's approved |
| 6 | Turn off key expiry, and look at the access rules | Nothing |
| 7 | Approve the route in Tailscale's admin console. With the phone games installed, only when their release is from #225 on | Phones with Tailscale off: nothing. Phones with Tailscale on: from now on the page opens with the home address away from home too. At home they go through Tailscale from here on, and an open page may take a moment to connect again |
| 8 | Check from a phone on mobile data, then at home with Tailscale on and off | Nothing |
| 9 | Tell the family the one address. Later, when nobody uses the second address any more, take that out | People can replace their icon or bookmark when they like. Those with `:8755` go on working. Those with the second address work until it's taken out |

If the phone games are installed, their release has to be from #225 on before step 7. An older one refuses phones with Tailscale on, even at home. "The route for Tailscale" says how to look.

Steps 1 to 4 and steps 5 to 8 don't depend on each other, so either can come first. When something's wrong after step 3, take out the line and run `network`: a few seconds again. When something's wrong after step 7, untick the route in the admin console. That's immediate, and the page at home isn't touched.

### Port 443

Only root may open a port below 1024, and the control server is never root. So with this setting launchd starts `open-door.pl` as root. It opens port 443 on the home address, becomes `_hafacontrol` for good, and starts the server in its place. After a power cut it waits up to about a minute for the home address. When it can't open the port, the page starts without it and works at `https://CONTROL_HOST:8755`. When it can't give up being root, nothing starts.

1. See that nothing else has port 443 on the home address: `sudo lsof -nP -iTCP:443 -sTCP:LISTEN`. No line may have `HOME_ADDRESS:443` or `*:443`. `HOME_ADDRESS` is what `ipconfig getifaddr` prints for the `CONTROL_INTERFACE` in this installer's settings. Lines with other addresses are fine and stay as they are, for example what `tailscale serve` has open on this Mac's Tailscale addresses. Don't skip this for `*:443`: the page would open over it without an error, and take its visitors on the home address.
2. Install this release with `update-page` or `update`. Without the setting nothing about the job changes.
3. Add `CONTROL_WITHOUT_PORT=yes` to the settings file and run `sudo "$installer" network --dry-run`, then `sudo "$installer" network`. Before it stops the running page it tries whether `open-door.pl` can become `_hafacontrol` on this Mac. The page is away for a few seconds. The TV service isn't touched.
4. `network` ends with `OK` only when the page answered on both ports. `sudo "$installer" verify` checks port 443 again at any time.
5. See that the server isn't root. This prints `_hafacontrol` and nothing else: `ps -axo user=,command= | grep '[c]ontrol/cli.mjs serve' | awk '{ print $1 }'`.
6. Open `https://CONTROL_HOST` on a phone that's signed in. It's still signed in. A tab on the old address moves over by itself.

When port 443 doesn't answer after a start, `network` fails and says so, and `update` and `update-page` print it and go on. The page works on port 8755 all the while. `sudo tail -20 /private/var/log/hafa-control.log` has the reason, after `openDoorUnavailable` or `controlPort443Unavailable`. Once that's put right, run `network` again.

**Take it out.** Remove the line and run `network`. The job is then what it was before. Links and invites sent without a port stop opening, so make new ones. Icons and bookmarks without a port stop too.

**An older installer** stops with `unknown setting: CONTROL_WITHOUT_PORT`, also for `rollback`. Use this release's installer, or take the line out first. When you go back to a version from before this, the page has its port again, and this release's installer says so.

### The route for Tailscale

Tailscale then brings phones to the home address itself, by a route that this Mac announces for that one address. There's no second name, no other DNS record and no port forwarding. The page still asks every device to join. Being on Tailscale alone opens nothing.

The installer never changes Tailscale. Do this by hand, with your own values:

1. **The home address has to stay the same**, because the route names it. Reserve it for this Mac in the router.
2. **Look at the routes this Mac has now, and write them down.** The next command replaces the whole list, so a route you leave out is gone:

   ```sh
   tailscale=$(whence -p tailscale || echo /Applications/Tailscale.app/Contents/MacOS/Tailscale)
   "$tailscale" debug prefs | grep -A 9 AdvertiseRoutes
   ```

3. **Announce the home address**, after the ones that were there. `HOME_ADDRESS` is the one from "Port 443". `/32` means this one address and nothing else of the home network:

   ```sh
   "$tailscale" set --advertise-routes=ROUTES_FROM_BEFORE,HOME_ADDRESS/32
   ```

   Without earlier routes, leave out `ROUTES_FROM_BEFORE,`.
4. **Turn off key expiry** for this Mac, in Tailscale's admin console under Machines. Otherwise the route stops one day until somebody signs this Mac in again.
5. **The access rules.** When yours name machines or ports, the family's phones need the home address as a destination, with port 443, port 8755 while old links are around, and port 8756 for the games. A rule for this Mac's own Tailscale address doesn't cover the home address.
6. **The phone games**, if they're installed, have to be from #225 on. With the route, phones that have Tailscale on arrive with this Mac's own address, also at home, and an older release refuses that one: nobody with Tailscale on could join a game. This prints a number above `0` when it's new enough: `grep -c sharedPeer /usr/local/lib/hafa-games/games/http.mjs`. If it prints `0`, update the games first (`games/deploy/README.md`, "Update and go back").
7. **Approve it.** In the same menu of this Mac, choose "Edit route settings" and tick the new route. Until then it does nothing.
8. **Check it from outside.** Turn Wi-Fi off on a phone, turn Tailscale on and open the page. Then turn Tailscale off and reload: now it must not open. Do it again at home on Wi-Fi, with Tailscale on and with it off. Both must work.

If a phone doesn't get there with Tailscale on, "Use Tailscale subnets" in its Tailscale app has to be on. On Linux it's `tailscale set --accept-routes`. If it can't find the name, its network may drop DNS answers with private addresses. Set a public DNS server in Tailscale's DNS settings, or allow the zone in the router.

A phone with Tailscale on takes the route at home too. If Tailscale on this Mac stops, that phone reaches the page at home once its own Tailscale is off. Phones without Tailscale never notice.

If this Mac's home address changes, the page and its DNS record follow by themselves, but the route doesn't. Do steps 2, 3 and 7 again with the new address.

**Take it out.** Run step 3 with only the routes from before, or with `--advertise-routes=` when there were none. The page at home isn't touched.

## The second address, with Tailscale

This is the way from before the route above. With the route a new installation doesn't need it. Where it's in use, keep it until everybody has the one address: its page then shows a button that leads there. "Take it out" below is the way to end it.

The page can have a second name that works wherever a phone has Tailscale on. It needs no route, port forwarding or Funnel: the page listens on this Mac's own Tailscale address, and Tailscale brings the phone there. Phones on the home Wi-Fi keep using the first name with Tailscale off. The TV service isn't involved, whichever interface it listens on.

Before you start: Tailscale is installed and connected on this Mac, the installed control server knows the setting (`update-page` from this version or a later one), and your Tailscale access rules let the family's phones reach port 8755 on this Mac. The second name sits in the same DNS zone as the first, and isn't the TV's or the first page's name. The page still asks every device to join. Being on Tailscale alone opens nothing.

1. **The certificate and the DNS name.** The keeper runs as `agent`, by itself every 15 minutes. Put the current one in place, with `release` as in "Prepare a release":

   ```sh
   state=/Users/agent/.local/share/hafa-tv-home
   sudo -u agent test -e "$state/bin/dns-cert-keeper.sh.previous" ||
     sudo -u agent cp -p "$state/bin/dns-cert-keeper.sh" "$state/bin/dns-cert-keeper.sh.previous"
   sudo -u agent install -m 700 "$release/MacPairing/deploy/dns-cert-keeper.sh" "$state/bin/dns-cert-keeper.sh"
   ```

   Its settings are in `$state/secrets/cloudflare.env`. Add one line with your second name. The file must stay `agent`'s own, with mode 0600, or the keeper refuses it:

   ```sh
   sudo -u agent nano "$state/secrets/cloudflare.env"
   ```

   ```sh
   HAFA_CONTROL_AWAY_HOST=control-away.example.test
   ```

   Run it once and read its log. Don't start the script by hand: from another account it stops without a word. The certificate can take a few minutes, so repeat the second line until the log says how it went:

   ```sh
   sudo launchctl kickstart system/com.shimizu.hafa-tv-dns-cert
   sudo tail -20 "$state/logs/dns-cert.log"
   ```

   It should say `control: adding the away host to the certificate`, `control: installed combined certificate` and `away: created A record`. The home name works all the while. If the certificate for both names is refused, the page has no second address until a later run gets it. The home name never waits for it: when its own certificate is due, the keeper gets one for the home name alone.

   The way back: take the `HAFA_CONTROL_AWAY_HOST` line out of `cloudflare.env` again, then put the keeper from before in place. It's used from the next run on:

   ```sh
   state=/Users/agent/.local/share/hafa-tv-home
   sudo -u agent install -m 700 "$state/bin/dns-cert-keeper.sh.previous" "$state/bin/dns-cert-keeper.sh"
   ```

2. **The page.** Add `CONTROL_AWAY_HOST`, with the same name, to this installer's settings, and run `sudo "$installer" network`. The page is away for a few seconds and the TV service isn't touched. While that line is there, the installer of an older release stops with `unknown setting`, also for `rollback`. Use this release's installer, or take the line out first.
3. **Does it listen?** `sudo tail -20 /private/var/log/hafa-control.log` shows `controlAwayOpened`. The other words are explained in `control/README.md`.
4. **Does each address answer only for its own name?** Check from this Mac. Set the first three lines to your names and to the `CONTROL_INTERFACE` in this installer's settings, then paste the whole block. Each line prints what came back and what it should be. If a value is missing, it says which one and stops:

   ```sh
   (
     home=control.example.test
     away=control-away.example.test
     interface=en0
     tailscale=$(whence -p tailscale || echo /Applications/Tailscale.app/Contents/MacOS/Tailscale)
     tailnet=$("$tailscale" ip -4)
     lan=$(ipconfig getifaddr "$interface")
     : "${home:?is empty}" "${away:?is empty}" "${tailnet:?is empty, so Tailscale is not connected}" "${lan:?is empty, so this is the wrong interface}"
     ask() { curl -sS -o /dev/null -w "got %{http_code}, should be $1\n" --resolve "$2:8755:$3" "https://$2:8755/"; }
     ask 200 "$away" "$tailnet"
     ask 421 "$home" "$tailnet"
     ask 421 "$away" "$lan"
     ask 200 "$home" "$lan"
   )
   ```

5. Check it from a phone that's already signed in at home. Turn Tailscale on, open Devices, tap "Open the away page", and say yes to the question with this device's name. Then turn Wi-Fi off and reload. Turn Tailscale off and reload: now it must not open.

If a phone can't find the second name but step 4 works, its network may drop DNS answers with private addresses. Set a public DNS server in Tailscale's DNS settings, or allow the zone in the router.

If Tailscale stops on this Mac, only the second address goes. It comes back by itself, also with another address. If Tailscale is off and another VPN on this Mac uses the same address range (`100.64.0.0/10`), the page and the keeper can take that VPN for Tailscale. The keeper then corrects the DNS record on its next run, within 15 minutes.

**Take it out.** First make sure every owner can still get in at home. Run `control devices`, with the `control` line from "The first owner". Each owner's `signedInAt` must include `home`. An owner who only has `away` opens the second address and taps "Open the home page", at home. Ask the owners to open the home page once before you go on. Then remove `CONTROL_AWAY_HOST` and run `network`, remove `HAFA_CONTROL_AWAY_HOST` from the keeper's settings, and delete the second name's DNS record. The certificate keeps the second name until it's renewed, which does no harm. Sign-ins made there stop working, and the ones at home stay.

## Go back

**Cancel the open invites first**, on the page under Devices, Open invites. This goes for `rollback` and `rollback-page` when the version you go back to is from before the switches for each member (#125). That version doesn't know the switches. If it approves an invite, the next update gives that person part of Control the TV (opening apps, going back to Hafa TV and messages), even if the invite had it off. If the page can't be reached, don't approve anybody until you've updated again, or check each new person under Devices after the update.

The people already there keep their switches for the next update. Until then every member can do what members could before, so somebody with Control the TV off can open apps again.

`rollback` undoes the last `switch` or `update`. With `CONTROL_AWAY_HOST` or `CONTROL_WITHOUT_PORT` in the settings, run it with this release's installer, or take those lines out first. It works when the new version crashes, is stopped or can't be reached. It only refuses when the service's own recent status says someone may be watching. Turn the TV off and run it again.

- After `switch`, the TV service from before the control page comes back. Its photo folder is empty, so it shows no photos.
- After `update`, both services return to the version before it. The TV shows the published photos, without anything hidden since.
- If the step was stopped before it replaced anything, the version in place starts again.

Going back to a version from before the Family rights: Family has no TV there, neither its buttons nor the message, until somebody turns on Control the TV for them under People. After the next update they have what they had before.

Rolling back to a version from before albums ignores any album choice and publishes every shown photo. Before rolling back past albums, hide anything that mustn't play.

Photos for the games: when the version you go back to doesn't look after them, their folder is emptied before it starts. The choices stay in the database for the next update. Use this release's installer, because an older one doesn't do this (`games/deploy/README.md`, "Family photos in the games").

The old photo folder is always left empty. Anything found in it is set aside in a dated `photos-archive-…` folder beside it.

After a power cut in the middle of a step, run `rollback`. It first repairs a version that was only half replaced and brings the service back.

### Get the old version back with its old photos

Use this only for the first `switch`, and only if nobody has hidden or deleted a photo since (otherwise a hidden photo could appear on the TV again). It brings back exactly what the old version showed, including a photo that `stage` kept hidden because it was in both folders. Each line runs only if the one before it worked:

```sh
sudo "$installer" rollback &&
photos=$(sudo sed -n 's/^SHOWN_DIR=//p' /private/var/db/hafa-control-install/config) &&
sudo -u agent rmdir "$photos" &&
sudo -u agent mv "$photos-archive" "$photos" &&
sudo launchctl kickstart -k system/com.shimizu.hafa-tv-home
```

After a minute, check that `sudo -u agent /Users/agent/.local/lib/hafa-tv-home/hafa-tv-home status` prints `host=listening`, then press Home on the TV remote and check that Hafa TV opens with the old photos. If `rmdir` or `mv` failed, the TV service is running without photos. Look at both folders before trying again. A later `stage` and `switch` still work from this state.

## When the photos don't match

**Photos changed after stage.** `switch` checks that the photos still match `stage` before it stops the TV service, and again before and after it moves them to the archive. If it stopped at the first check, the TV hasn't changed. If it stopped later, run `rollback`. Either way, if photos were taken out or moved to the hidden folder, start the library over as described below, because `stage` only adds photos and would leave the removed ones in it. Then run `stage` and `switch`. `stage` reads from the archive when the photos are already there.

**The library no longer matches.** `stage` stops when the control server already shows a photo that's now in the hidden folder (`already-shown`), or has photos you've since removed. Before the first `switch` nobody has used the library, so start it over:

```sh
sudo launchctl bootout system/com.shimizu.hafa-control
sudo mv "/Library/Application Support/HafaControl" "/Library/Application Support/HafaControl-$(date +%Y%m%d-%H%M%S)"
sudo -u _hafacontrol find "/Library/Application Support/HafaTVShared/published" -mindepth 1 -delete
```

Then run `folders`, `private` and `stage`. Never do this after the first `switch`. From then on that folder holds the only record of what's hidden and who may use the page.

## Before calling it done

1. The control page opens over trusted HTTPS at its own address on the home network, and not from outside it.
2. Both services come back after a restart of the Mac. With the control server stopped, the TV keeps its last photos and its tiles work.
3. An invited phone joins. Hiding the photo marked On TV now removes it within 10 seconds, also during a fade, and it doesn't return. Restoring works. Three uploads reach the TV.
4. With the published photos unavailable, the TV clears its backdrop and every tile still works.
5. **Sleep and wake.** While a photo is on the TV, turn the TV off, hide that photo, turn the TV on and film the first seconds. If the hidden photo appears, stop here. The TV service must send a fresh page at power-on before photos are allowed.
6. Only after all of that, delete `photos-archive` and `hafa-tv-home.previous`.

## Uninstall

There's no script for this. If the phone games are installed, remove them first (`games/deploy/README.md`), because their folders are in `HafaTVShared`. In order:

1. Get the TV service off the published photos. If the last change was `switch`, run `rollback`. Otherwise stop the TV service, remove `publishedDir`, `publishedOwner`, `sharedGroup` and `statusDir` from its `config.json`, and start it. Its status should say `host=listening`.
2. Take `HAFA_CONTROL_HOST` out of the certificate keeper's settings, or it will keep renewing the certificate and reporting a missing folder. Delete the control page's DNS record, and the second name's if there is one. Take the route for the home address out of Tailscale ("The route for Tailscale").
3. `sudo launchctl bootout system/com.shimizu.hafa-control`, then delete `/Library/LaunchDaemons/com.shimizu.hafa-control.plist`.
4. Delete `/usr/local/lib/hafa-control` and anything beside it that starts with that name, `/Library/Application Support/HafaTVShared`, `/private/var/db/hafa-control-install` and `/private/var/log/hafa-control.log`.
5. `sudo dscl . -delete /Users/_hafacontrol` and `sudo dscl . -delete /Groups/_hafashare`.
6. `/Library/Application Support/HafaControl` holds the photo database and the prepared photos, and there's no other copy. Leave it unless you've decided to delete them.
