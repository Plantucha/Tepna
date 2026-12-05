---
bump: patch
type: fixed
---
Each canonical tag, `og:url` and sitemap entry now names the URL the host serves (Tern batch 213 S1 and O1, unit SEO-1). The host answers `OxyDex.html` with a 308 to `OxyDex`, so the old `.html` form named a redirect.

- `tools/build-docs.mjs` gains `servedPath`. It strips a trailing `.html` before `encodeURI`, and it maps `index.html` to the bare root. The meta block and the sitemap writer both read it.
- The 8 app heads (`CPAPDex`, `ECGDex`, `GlucoDex`, `HRVDex`, `Integrator`, `OxyDex`, `PpgDex`, `PulseDex`) name the extensionless URL in `rel="canonical"` and `og:url`.
- New test group `SEO-1` pins `servedPath` and the 8 heads.
