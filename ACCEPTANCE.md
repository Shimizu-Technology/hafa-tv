# Household trial worksheet

This worksheet scores a supervised trial. It cannot grant approval, waive a missing service or authorize a TV session. The signed Hafa TV app opens the eight native favorites only as recorded from this TV. Use a reviewed build and an approved window before collecting physical results.

## Record results privately

Use Node 22. Keep the worksheet outside the checkout and use a fresh file for each trial.

```sh
results=$(mktemp)
node acceptance.mjs template > "$results"
# Fill in the local worksheet before scoring.
node acceptance.mjs score "$results" --text
node acceptance.mjs score "$results"
```

Use only the supplied fields. Never enter addresses, device IDs, codes, certificates, account details or media titles. Keep the original timing samples alongside the score. The text view lists missing and failed checks. JSON includes medians and per-service results.

- Leave unknown values as `null` or `pending`. Enter true or false for checks, numbers for counts and milliseconds, and `pass`, `fail` or `pending` for resilience results.
- Mark each service `available`, `unavailable`, `excluded` or `pending`. Record blockers separately. Only Leon may accept an omission after reviewing the reason for each missing native favorite. Jellyfin remains required.
- Exit 2 means incomplete. Exit 1 means failed or invalid. Exit 0 means the recorded checks meet the worksheet thresholds. Review the evidence before accepting either phase.

## Timing

Use the same awake TV, warm caches and external input. Measure three starts for each launcher from the Home or Mac Start press until visible focus accepts a direction. Include Match time. Every Hafa TV start must take at most ten seconds. Claim faster startup only if its median beats stock.

Make ten separate, fully released directional presses toward existing neighbors on each loaded screen. Record press to visible focus in milliseconds. Leave a null slot for each miss, count misses and extra moves separately and never replace a failed press. Stock is the baseline. Hafa TV needs zero missed or extra moves, a median of at most 200 ms and no network wait for movement.

## Viewer journeys

Use the least technical viewer with the physical remote, without coaching. Cancel pairing once and check that control stays disabled. Pair only the selected set. From a fresh page reach each favorite in at most four directions. Jellyfin must start focused with zero directional presses. Return to stock Home after each attempt.

1. Confirm the fixed Jellyfin sign-in screen or library on the Mac before the ten-second cutoff. Verify Quick Connect availability, reach it within six directions, cancel and check focus returns. Approve privately on a signed-in device only during an authorized sign-in trial.
2. Play a familiar H.264/AAC title with sound for two minutes. Pause, seek and resume. Check subtitles and a second title. Record Back behavior in menus, playback and the launcher. Sign out with the remote. Reopen and verify fresh authorization is required.
3. Complete three consecutive Jellyfin openings with timely confirmation, Home and manual Relaunch. A recovery acknowledgment breaks the sequence.
4. For YouTube, Disney+, Netflix, Hulu, Spotify, Peacock, Paramount+ and Starz, first open each from stock Home and press Record on the Mac. Then press Stop and disconnect and check the TV again so the recorded apps take effect. Start from a different known destination. Require a visible opening and matching changed readback before ten seconds. Any intervening change invalidates the run.
5. Check a disabled tile explains why and keeps focus. Move to an enabled tile, Stop on the Mac, then press OK. Nothing should launch or queue. Require disconnect guidance within ten seconds. Start fresh with Jellyfin focused and open only the next selection.
6. For `missedPressesHandled`, verify that a missed input never triggers a delayed or duplicate action. A miss during the timed Hafa TV run still fails timing. Check rapid movement and double OK produce one launch. Verify Home works after expiry and host loss. Use synthetic fixtures for interruption during dispatch. A saved warning must survive restart, Stop and Forget.

## Recovery and rollback

Press Home on the remote to leave a stuck screen. Check the original TV before acknowledging an unresolved launch. The request may still arrive. Acknowledgment sends nothing. Use a separate Start only when authorized. If Quick Connect is disabled or the client review fails, stop and report it. Leave the server unchanged.

Sign out on the TV before shutting down. Stop and Quit cannot sign out for you. Choose Forget on the Mac while the TV remains selected, then verify the same TV shows “Not paired yet.” Forget removes the local pairing. A pending warning retains a TV digest until acknowledged. A TV-side entry may remain. Never reset the TV or clear unrelated pairings.

Quit the operator. Check its child and listeners on 8753 and 8754 have closed. Remove only the temporary DNS record used for the trial and verify removal. Cached answers may persist. Verify stock Home works without automatic relaunch and release owned resources. Leave other controllers and the household server running.
