---
bump: patch
type: changed
apps: [ECGDex]
brief: none
---

The look of ECGDex is now in shared files. The other apps can take the same frame, menu, number cards, charts and time line from them. No number, grade, limit or export changed. ECGDex looks the same as before, with these exceptions:

- The unit beside a card value and the date in the header are easier to read.
- A peak above the scale of a lane now has an amber mark.
- The tip of the motion hatching now says "No motion data".
- Faint vertical lines mark the times that the ruler of the time line names. They stand behind each trace.
- The lane names stand in one wider column on a wide screen. A long note stands below the plot.
- The number cards of a page have one height and one padding.
- The title line also shows the analysed time.
- The panel that follows the blue line has a thin blue border.
- The text of each chart has one size: 11 px, and 12 px on a phone. The lowest value stands clear of the first time.
- The phone menu has a solid background and a line on top.
- The light theme has clearer card borders, a pale plot surface, and darker traces and cursor.
- The header buttons have one height and stand in three groups.
- The evidence word on the key metrics and in the table of all numbers has its full ink. The axis text of the ECG plot is darker.
- A print keeps the sizes of the chart text that the chart itself gives.
- The marks of a legend have one width. The spaces between cards and sections are even.

`dex-ui.css` holds the colors, the frame, the menu, the cards, the tables and the evidence words. It also has the rules for a phone and for print. `ecgdex-workstation.css` keeps the rules that only ECGDex needs.

`dex-parts-render.js` draws the number card and the line chart. `dex-timeline-render.js` draws the night on one time axis. `dex-ui-render.js` names no app: the page gives each word and each page name.

Each lane of the time line has a name for a screen reader. A line chart can take one. Hatching marks each stretch with no value, and its reason stands beside it.

A value outside the scale of a lane stays at the edge, and a mark there tells how far it went. A stretch whose cause the page does not know says "no reason given".
