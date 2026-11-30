---
bump: patch
type: fixed
---

The vigil monitor now lays out correctly at phone width, and no value is cut short on desktop.

- Devices, at 390 px: the name line and its pills wrap, and the buttons go under the device meta. Before,
  the meta column was about 40 px wide and showed one word per line. The scan row wraps, so the radio
  menu stays on screen.
- Settings and the per-device rows: a `.setrow` wraps. A long hint goes under its control and does not
  squeeze to one word per line. This is also what the `flex-basis:100%` of `.rate-why` needed.
- Devices, Clock and Wi-Fi: a `.clk-val` wraps and does not cut with an ellipsis. Before, the zone and the
  Wi-Fi line showed only their first characters at 1440 px.
- Nights: the two tables are wider than the card. Their box now has a height cap and a sticky header, so
  the sideways scrollbar is on the screen and not below the last row.
- Form fields that no other rule styled (Settings, Storage offload, Push alerts, the scan radio, the Muse
  preset) take the look of the clock fields. The rule has zero specificity, so each styled field keeps
  its own look.
- At 860 px and narrower, the sidebar stat cards fill the row.

Only `capture-host/monitor.html` changes. The page shows the change after a deploy to vigil.
