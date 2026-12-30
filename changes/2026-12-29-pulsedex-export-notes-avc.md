---
bump: minor
type: fixed
apps: [PulseDex]
brief: none
---

The text about the recording now gives the hour and the minute of its first beat, on the page and in the exports. Before, the exports gave the hour with ":00". The limit at 11:00 for a morning spot stays.

The green line after an analysis names its file. It now follows the recording in view, so a page with two files no longer shows the line of the other file.

The daily line for HRVDex has one new last column, "HRV basis". It says "5-min windows" or "whole record", and it adds the reason when PulseDex refuses the whole record. Five columns of a long recording always read the whole record, and the text names them: Tri Index, TINN, Decel Cap, Accel Cap and PIP %. A long recording with fewer than three windows says "whole record", because its line holds those figures. In the result CSV of a long recording, the notes of eleven values say "whole record".

The count of windows is absent when no window calculation ran. A calculation that finds no window still gives 0.

No HRV value, threshold or grade changed.
