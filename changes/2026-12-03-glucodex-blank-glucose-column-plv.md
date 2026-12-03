---
bump: patch
type: fixed
---
GlucoDex refuses a CGM file with a blank glucose column, and names the absent column (Tern batch 100 F3, unit GC-1).
A Libre export with a blank glucose column kept its all-zero `Record Type` column. `locateColumns` read that column as glucose.
The parser then refused each 0 and named zero readings.
A column now needs one cell at the band floor of 2 or above, one censored cell, or a header that names glucose.
