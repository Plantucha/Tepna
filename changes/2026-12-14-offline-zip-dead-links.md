---
bump: patch
type: fixed
brief: RESIDUE.md
---
The offline release zip now carries the nine Reference guides, `LICENSE`, `NOTICE` and a start page at `index.html`.
Before this change, every app in the zip linked `index.html` and its guide, and neither file was in the zip.
A zipped reader page that links a site-only page now points at that page on `https://tepna.net/`.
`tools/release-land.mjs` reads every zipped page and refuses a zip with a relative link that resolves to nothing.
