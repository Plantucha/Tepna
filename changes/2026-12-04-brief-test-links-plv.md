---
bump: minor
type: added
brief: BRIEF-TEST-LINKS-2026-12-04-BRIEF.md
---

# A DONE brief names the test that proves it, and a gate reds when that test is gone

A brief can now link its proof on a line of its own: `VERIFIED-BY <path>#<needle>`. A brief with no
executable claim writes `VERIFIED-BY none` and a reason instead.

`tools/verified-by-core.mjs` holds the one parser and the one resolver. The needle must name exactly
one test: one `group()` title in `tests/dex-tests.js`, one `def test_` name in a Python file, or one
literal occurrence in any other file. A path alone is no link, because the test file always exists.
A line inside a code fence is an example and the parser skips it.

The CLAIM group in `tests/run-tests.mjs` now resolves every link in `briefs/`. It reds on an absent
file, a test that is gone, or a needle that names two tests.

`tools/brief-verified-by.mjs` is the ratchet, wired into `npm run check` and CI. It refuses a new
DONE stamp without a link. It binds a brief whose DONE date is on or after 2026-12-04, or one that
reads DONE now and did not at the base ref. The 494 DONE briefs that existed before stay
grandfathered and need no back-fill. Both halves emit one `tepna.verdict/1` object.

The brief itself moves to DONE and carries the first live link. `CPAP-CLOCK-CONSUMER` gains two links too, because #7067 stamped it DONE on the same day and the date rule binds it.
