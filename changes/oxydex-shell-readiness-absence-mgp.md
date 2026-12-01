---
bump: patch
type: fixed
---

Two surfaces in `OxyDex.src.html`'s inline `renderAll` override read an absent measurement as a
number (CLAUDE.md §∅; shapes F1/F5 of `briefs/ABSENCE-SURVEY-2026-09-22-BRIEF.md`).

`computeKarvonenZones` nulls `readiness`, `readinessTier` and `readinessColor` together when no
component gave a measurement (`_rdWeight === 0`, tier `null`, colour `'neutral'`). The sidebar
readiness badge ran `parseInt(last.karv.readiness, 10) || 0`, so it painted an unscored night as a
measured **0** in `--status-concern` with the `rb-bad` class, and the note read the literal
`null · <date>`. The mobile sticky header mapped every colour that was not `good` or `warn` to
concern, so `'neutral'` landed on the same red. `durationMin` is `null` on a negative or inflated
span (`_durBad`), and `last.stats.durationMin || 0` printed that as **`0h00m`** in the Sleep pill
beside a measured SpO₂ and rMSSD.

Both now refuse: the score and the pill print `—`, the badge carries no severity class, the note
reads `Not scored`, and `'neutral'` maps to `var(--text3)`. `oxydex-render.js` already refuses this
way for the readiness hero; these are the two surfaces the hero does not own. A **measured** 0
readiness and a **measured** zero-length span do not change; each keeps its own control
assertion.

Nothing executed that inline block before: `readSrcHtml()` reads the shell as text for the CSP and
co-load gates, `tests/csp-harness.mjs` boots the bundle but asserts only CSP violations, and a grep
for `srbScore`, `srbNote`, `mshScore` and `mshSleep` across `tests/` found 0 matches. The new group
in `tests/dex-tests.js` slices the two helpers out of the shell and executes them, so a re-indented
copy whose behaviour has drifted cannot pass.

Found by the Shrike ABSENCE read of the `*.src.html` inline scripts (`ABS-OX-1` HIGH, `ABS-OX-2`
MEDIUM), verified against `origin/main` at `3c4691e57` before the fix.
