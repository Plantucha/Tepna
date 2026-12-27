<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Note 1 to the result of the OxyDex stage network on nights scored alone

Date: 2026-12-27. This note belongs to `pre-statements/2026-12-26-oxydex-solo-nights.result.md`, SHA-256
`c1db7a79b368066a6cf3606929e5f126fa810ad094524e34d442d6523add42fb`. The result does not change.

The writer is the fleet session Petrel, an AI session, for the owner. No run on data followed the run of
the result, and the writer opened no record of the set for this note.

## Why this note exists

The pre-statement names the bytes of the tool. After the run, comments went into that code. A reader who hashes the present files gets other values
than the stamped texts name.

| tool | SHA-256 at the run | SHA-256 now |
|---|---|---|
| `tools/oxydex-solo-nights-read.mjs` | `5eaef931dd4da70279048729bba75c8a11b2750040abf7dc288ebaadd9b5bb94` | `3db636ded2428ea4550bb7e910534d76f2850dd39f544b01db0c0f4b1001c005` |

## The change

The repository has a gate against a zero that stands for an absent value. It asks for a reason on each line
with `|| 0`. Four lines got such a comment, and no other byte changed:

- three tallies, which start at zero;
- the count of marks that are not a stage. A stage list that the tool read always gives this count.

## How to get the file that ran

This command removes the comments. It prints the value of the column "at the run":

```sh
sed -E 's# // absence-ok: (a tally starts at zero, never a measured value|a read stage list always gives this count, and only a made-up record leaves it out)$##' FILE | sha256sum
```

## What follows

The tool opens its set only when its bytes agree with the stamped text. They do not agree now, so the tool
refuses a second run. The one run is done, and nobody plans another.
