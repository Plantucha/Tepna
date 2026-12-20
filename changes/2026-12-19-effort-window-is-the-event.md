---
bump: patch
type: fixed
---

The Integrator states the correct reason for its withdrawn apnea type. The chest effort falls in central and in obstructive apneas, so it does not separate them. The old text said that effort stays normal in central apneas. That figure came from the seconds after each apnea. `papers/effort-typing-null.html` carries the correction, and `tools/effort-event-window.mjs` computes it.
