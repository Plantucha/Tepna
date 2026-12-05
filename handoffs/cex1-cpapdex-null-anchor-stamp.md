# CEX-1: a CPAP event with no anchor takes no stamp

**Unit.** Tern batch 238 F1 (board #13257). Kestrel moved the unit to Lark on board #13311.

**Branch and worktree.** `claude/cex1-lrk` in `/srv/data/wt/wt-cex1-lrk`. Claim `cex1-cpapdex-fusion-null-anchor`.

## What changed

- `cpapdex-fusion.js` has a helper `_stampAt(t0Ms, offsetSec)`. It returns the stamp, or `null` with a reason.
- The reasons are `no-session-anchor` and `no-event-offset`.
- An event with no stamp carries `t: null`, `tMs: null` and `tMsReason`. A placed event has no `tMsReason` key.
- The four impulses use the helper: the scored event, the periodic-breathing span, the desat and the leak excursion.
- Each session row of `recording.sessions` carries `nEventsUnplaced`. The writer counts the events of that session that it emitted with `tMs: null`.

## The field name

The count field is `nEventsUnplaced`. The session metrics of `cpapdex-dsp.js` already use that name. EVC-1 and OT-1 publish a count of withheld events, which is a different fact: this writer withholds nothing.

## Next step

Read the gate log `/srv/data/wt/logs-lrk/cex1-chain.log`. Then run `node tools/verify-fixtures.mjs`, restore the build outputs, commit and open the PR.

## Doc-search query

`CEX-1 cpapdex-fusion 1970 stamp null anchor Tern batch 238`
