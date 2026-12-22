---
bump: patch
type: fixed
---
The test that every registry id has a declared binding gives the same answer in every source order. It joined the sources first and removed the comments after. A quote in a comment of one file then paired with a quote in the next file, and four PpgDex ids read as unbound. The browser suite joins the files in the order that they arrive, so the test failed at random there. It now reads each file alone.
