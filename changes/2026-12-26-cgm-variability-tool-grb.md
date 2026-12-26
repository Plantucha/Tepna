---
bump: patch
type: fixed
nodes: [GlucoDex]
brief: none
---
The CGM variability tool counts `LOW` cells, names the side of a tail, reads the unit and prints a verdict.

- A `LOW` cell is a reading under both limits. It has a rank and no value, so the ratio is then a lower bound.
- A tail of high readings gets its own text. It gives no reason to change the scale for compression lows.
- A file in mmol/L uses the limits 3.9 and 3.0 mmol/L. The tool reads each file through the parser of GlucoDex.
- The daytime share pools the daytime readings.
- The last line is one `tepna.verdict/1` object. A heavy tail exits 1, and a file that does not decide exits 2.
- No page and no gate reads this tool. No value of an app changes.
