<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

**Status:** IN-PROGRESS — 2026-12-27 · **Created:** 2026-12-27

# Accessibility of the app pages

Muse did an audit of the 12 app pages, by order of the owner (board #29233). The audit read the source
at `074d99c342`. It opened no page and used no screen reader. Kestrel gave the owners and the order in
board #29236.

**The result in one line:** a person who uses a mouse, sees well and uses the dark theme has good pages.
A person without a mouse cannot open a file in some apps, and a chart says nothing to a screen reader.

## 1 · Checked points

Kestrel read these four points on main. Plover read them again at `54064c622f`, in the source only.

| # | point | place |
|---|---|---|
| C1 | EEGDex opens a file through a label with a hidden input. The keyboard has no button for it. | `EEGDex.src.html` |
| C2 | HRVDex has 22 tabs that are plain `div` elements. None takes the keyboard focus. | `HRVDex.src.html` |
| C3 | HRVDex has 65 charts on a canvas and ECGDex has 2. None has a text for a screen reader. | `HRVDex.src.html`, `ECGDex.src.html` |
| C4 | The light theme sets new colors for text and ground. It sets none for green, amber, red and the other status colors, except the color of an unknown status. | `ans-design.css` |

## 2 · The work, one box for each row

A row holds its claims. **A claim is a point of the audit that nobody checked.** Check it on main before
you change code, and write the result in the row. No bird starts a row without a word from Kestrel.

The order is from #29236. R1 and the HRVDex part of R2 come first.

- [x] **R1 · Buttons for the file loads.** Owner: Magpie, after the ECGDex look and the start page.
  - Checked: C1.
  - Claim: MotionDex, Data Unifier and the folder load of OverDex have the same fault.
  - Claim: eight more loads in ECGDex, GlucoDex, OxyDex and PulseDex do not work from the keyboard.
  - Done 2026-12-27: each file load is a button. In Chromium, Tab and Enter opened each file input on the first page of the 12 apps.
  - Limit: the compare load of CPAPDex is a button in the results view. The browser run did not open it.
- [ ] **R2 · Tabs and menus.** Owner of the HRVDex tabs: Magpie, in the same PR as R1.
  - Checked: C2.
  - Done 2026-12-27: the 22 tabs of HRVDex are buttons, and Tab reached each one in Chromium.
  - Claim: the menu, the collapse control and the folds of OxyDex work with a click only.
- [ ] **R3 · A text for each chart.** No owner yet.
  - Checked: C3.
  - Claim: CPAPDex draws 4 more charts with no text. Of 29 SVG templates, 22 have no name.
  - Proposal of the audit: one shared part with a role, a short text and a table of the values.
- [ ] **R4 · Colors of the light theme.** Owner: Magpie. Eight apps are done; four apps remain.
  - Owner, 2026-12-27: "light hues allowed". The dark theme stays.
  - Done 2026-12-30: CPAPDex, ECGDex, EEGDex, HRVDex, MotionDex, OxyDex, PpgDex and PulseDex. With the example night, each text that the page shows has 4.5 or more on its ground.
  - Remainder: GlucoDex and Integrator get the colors with their new look. OverDex and Data Unifier have no owner yet.
  - Not done: some small text of the dark theme of OxyDex is at 4.0 to 4.5.
  - Checked: C4.
  - Claim: seven status colors on white have a contrast from 1.64 to 2.75. The limit for text is 4.5.
  - Claim: some small text is below 4.5 in both themes. One comment in the code says that it is not.
  - `DESIGN-TOKENS-2026-10-11-BRIEF.md` permits no new color. So Kestrel asks the owner first.
- [ ] **R5 · Names for the input fields.** No owner yet.
  - Claim: the fields of the shared profile panel have no linked name, in six apps.
  - Claim: 25 other controls have no name.
- [ ] **R6 · Messages that a screen reader speaks.** No owner yet.
  - Claim: a load, an error and a success give no spoken message in almost all apps.
  - Claim: some messages go away after 6.5 s or 9 s.
- [ ] **R7 · The selected state of a control.** No owner yet.
  - Claim: only the color shows which button is on.
- [ ] **R8 · A sign and a word beside each status color.** No owner yet.
  - Claim: some tiles show the level by color alone.
  - Rule 1 of the design tokens brief asks for the same thing. Do this row with its step 4.
- [ ] **R9 · The source of an evidence badge.** No owner yet.
  - Claim: the source text shows only below a mouse pointer. The keyboard, a touch and a screen reader do not get it.
- [ ] **R10 · Structure of the pages.** No owner yet.
  - Claim: 10 of 12 pages have no main heading when scripts run.
  - Claim: no page has a link to skip the menu, and no table has a caption.
  - Claim: the dialog of OverDex does not take the focus.
  - Claim: the setting for less motion does not reach each scroll.

## 3 · Rules for the work

- A page file (`*-render.js`, `*-app.js`, `*.src.html`) can change with no change of `computeHash`. The PR
  gives the hash. A shared module such as `metric-registry.js` moves many bundles, so it goes alone.
- A new color, and any change of the look, waits for the owner.
- A check of the source is not a proof of use. R1 and R2 each need a run in a browser with the keyboard only.

## 4 · Done when

- Each box has a tick, or a line that says why nobody does the row.
- A person can load a file and reach each panel with the keyboard only, in each app.
- A gate finds a file load with no button and a chart with no text.

## 5 · Limits

- The counts in section 2 are from a search of the source. They can be wrong for the page as drawn.
- The audit did not test with a screen reader, a phone or a person.
