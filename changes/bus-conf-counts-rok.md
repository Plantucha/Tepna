---
bump: patch
type: fixed
---

fix(tools): the bus confidence check counts its sites, and reads a value that the formatter wrapped

`tools/bus-conf-provenance.mjs` held the sites of the base as a set. A second site with the same name
and value was thus not an addition. The check now compares the count of each key.

- A value that goes over the end of a line is read to its comma or closing bracket.
- A DSP file that nobody can read gives SHORTFALL and exit 2. It gave PASS.
