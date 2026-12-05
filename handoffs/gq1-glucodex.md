# GQ-1 handoff: GlucoDex day order, declared wear and counts

State: PR-OPEN. Owner: Rook. Branch `claude/gq1-rok`, worktree `/srv/data/wt/wt-gq1-rok`.

## Scope

Six items from Tern batches 201 and 218 (board #12952, #13023). Kestrel assigned them in #12960, #13027 and #13058.

1. F1: a file that proves both day orders refuses its slash stamps. `rowsDropped.dayOrder` counts them.
2. F3: a sensor-change row with an unreadable stamp adds one to `rowsDropped.change`.
3. S4: the adapter comment in `adapters/libre-cgm.js` describes the real parser call.
4. M1: `_wearStarts` opens a wear at each declared sensor change.
5. N1: the TIR bar prints `nTir` and the bridged count.
6. 240 F2: the daypart card, the table and `byDaypart` in the summary export carry `n`.

## Decisions

- F1 refuses each slash stamp of a contradictory file, as `clock.js` `parseTimestamp` does. An ISO stamp in the same file still parses.
- The reason token is `day-order-contradictory`. `parseCSV` throws it when fewer than 10 readings remain.
- The nutrition parser has the same change. It returns `rowsDropped.dayOrder` and `dayOrderReason`.
- A declared change that falls in a gap opens the wear at the first cell after the gap.

## Evidence

- Test group `gq1` in `tests/dex-tests.js`: 41 assertions pass.
- A hand plant removed the three flag hand-offs. The same group then failed 12 of 41.

## Gate

- The full gate ran on the built tree: 75 of 77 steps green. The two red steps were `test:par` and `verify:fixture-currency`.
- Both came from the two new keys of `rowsDropped`. Four exact-shape expectations changed, and `tools/regen-glucodex-goldens.mjs` moved 5 fixtures.
- `tools/verify-fixtures.mjs` stamped the one corpus-backed fixture. The two red steps then passed alone: 31 905 assertions, 0 failed.
- The fixture diffs add the two keys and move no other value.

## Next step

The walker lands the draft PR. After the merge: remove the worktree with `tools/wt-done.mjs`, and release claim GQ-1.
