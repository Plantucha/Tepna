---
bump: patch
type: fixed
brief: none
---

The browser lane of the test suite now executes MotionDex's render layer, so
four legs that skipped there run in a real DOM.

`Dex-Test-Suite.html` evals `motiondex-dsp.js` into its realm and never evaled
`motiondex-render.js`. So the one lane that owns a real `document` was the one
lane that never ran the code which writes into one. Five `MOTIONUI` legs skipped
there and carried a pin each, RL-2's own review builders among them. The Node
lane has executed the file since 2026-11-08, when a throw planted at the top of
`renderSummary` left 104 render groups green.

The render file is a dual-mode IIFE that attaches only `window.MOTIONUI` and
reads `MotionRegistry` plus `MetricRegistry`, both `<script>`-loaded in that
realm already. So the wiring is one eval beside the DSP and one `env` key, the
same shape `eegdex-render.js` carries two lines below.

This diff deletes three pins, because their legs run now. One leg cannot: it plants an
element map on the realm's `document`, and a browser `Window` exposes that
property through a getter with no setter, so the assignment threw and took the
group with it. It now plants the stub and asks whether the stub took, rather than
testing the realm by name — a `typeof window` test reads the vm context as a
browser. That leg keeps one pin under its new key.

Browser skips fall from 256 to 253, and pins from 241 to 238.
