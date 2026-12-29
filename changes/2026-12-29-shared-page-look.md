---
bump: patch
type: changed
apps: [ECGDex]
brief: none
---

The look of ECGDex is now in shared files. The other apps can take the same frame, menu, number cards, charts and time line from them. No number, grade, limit or export changed. ECGDex looks the same as before, with three exceptions:

- The unit beside a card value and the date in the header are easier to read.
- A peak above the scale of a lane now has an amber mark.
- The tip of the motion hatching now says "No motion data".

`dex-ui.css` holds the colors, the frame, the menu, the cards, the tables and the evidence words. It also has the rules for a phone and for print. `ecgdex-workstation.css` keeps the rules that only ECGDex needs.

`dex-parts-render.js` draws the number card and the line chart. `dex-timeline-render.js` draws the night on one time axis. `dex-ui-render.js` names no app: the page gives each word and each page name.

Each lane of the time line has a name for a screen reader. A line chart can take one. Hatching marks each stretch with no value, and its reason stands beside it.

A value outside the scale of a lane stays at the edge, and a mark there tells how far it went. A stretch whose cause the page does not know says "no reason given".
