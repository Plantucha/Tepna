---
name: cite-literature
description: Use when a change reads, cites or inlines a literature value — the three hard lines, the citation-ledger gate and the alias rules. Use before adding a DOI to any reader-facing surface.
---

## Moved from CLAUDE.md (2026-11-29, unit token-floor)

CLAUDE.md keeps a short pointer to this section. The text below is verbatim.

## 📚 Literature — `briefs/LITERATURE-USE-POLICY-2026-07-11-BRIEF.md` (REFERENCE)
Three hard lines: (1) **no networked data in a bundle, ever** — a literature value reaching runtime is
inlined at author time as a cited constant (gate `no-network.html`); (2) **no fabricated authority** — a
paper-sourced number is `validated`-tier only with a real, checkable citation; (3) **attribution is
mandatory** — author·year·journal·DOI in the doc + a source comment in code. A method that changes code
gets its own executable brief.

**Attribution is gate-backed** (`citation-ledger`, ledger `audits/CITATION-VERIFICATION-2026-08-05.json`):
every DOI on a reader-facing surface (reference guides, `papers/**`, `docs/**.md`, root `*.js`, root
`*.md`) sits in a citation naming the ledger's first author and a year within ±1. `briefs/`,
`CHANGELOG.md` and DOI resolution are out. The gate also excludes the repo's own Zenodo deposit as a
DOI, and it reads that set from `CITATION.cff`.
For a corporate author, spacing variant or author-less Crossref record add `authorAliases` **with
`aliasSource`** (`crossref-variant` | `from-paper`; `from-paper` on a record that has a Crossref author is
red). **Never silence a finding by editing `firstAuthor`.**
