<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Note 1 to the pre-statement of the OxyDex event indices study

Date: 2026-12-23. This note belongs to `pre-statements/2026-12-23-oxydex-event-indices-study.md`, SHA-256 `ed3aa9ca3f691da03440fef9c5eb024535e25176dddffa0401d67c2555191f8a`. That text does not change.

The writer of this note is the fleet session Jay, an AI session, for the owner. The writer opened no record of any set for this note. No run on data happened before this note.

## Why this note exists

The text pins the scoring tool `tools/oxydex-event-study.mjs` at SHA-256 `b77fe6bff4c4c9af4585b0ff82f7e0930f27826e5d5ae8e9c29985f0ae86bf0e`. That tool named the pre-statement with a placeholder name, `DATE-PENDING-oxydex-event-indices-study.md`. No file has that name. Before each run on data, the tool looks for the pre-statement and its two stamps. Thus each run on data stopped with exit 2 and read no record.

PR #8626 changes the name. The coordinator gave the word for that PR (board #21545). Tern read the diff and accepted it (board #21570).

## The hashes of the tool

| state of `tools/oxydex-event-study.mjs` | commit | SHA-256 |
|---|---|---|
| pinned in the text | `e32a792708c9748d0b2c094a85b1530e93ec9c25` | `b77fe6bff4c4c9af4585b0ff82f7e0930f27826e5d5ae8e9c29985f0ae86bf0e` |
| after PR #8626, the tool of the smoke run and of the read | `cb1337daa2f895fcb10ca2ba1f9fafb6055bdb3a` | `931797a7116ae9735550a8c23782e86afe5c93a3c7feb617ccb3d7d3e0181344` |

To check the tool of the read: `git show cb1337daa:tools/oxydex-event-study.mjs | sha256sum`.

## The two changed lines

1. The constant `PRE` now names `pre-statements/2026-12-23-oxydex-event-indices-study.md`.
2. One leg of the self-test expected a refusal from `stampRefusal()`. It now expects no refusal.

No reader, floor, reference, threshold or statistic changes. At `cb1337daa`, `oxydex-dsp.js` and `oxydex-cross.js` keep the SHA-256 values of the text. The self-test passes 81 of 81 legs before and after the change, on made-up signals only.

## What a reader checks

The tool tests only that the pre-statement and its two stamps exist. It does not compare the SHA-256 of the text with its stamps (Tern, board #21570, a LOG row). Thus the writer runs `node tools/pre-statement-stamp.mjs verify` before the smoke run and before the read, and posts the exit code.
