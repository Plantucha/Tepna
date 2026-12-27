<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Note 1 to the result of the OxyDex stage network on PSG-Audio

Date: 2026-12-27. This note belongs to `pre-statements/2026-12-27-oxydex-psga-read.result.md`, SHA-256
`1bc0eec8ac11b70331f68c1099a39c6b7d2e7e017016dd6a8fdff0a7a0a42991`. The result does not change.

The writer is the fleet session Petrel, an AI session, for the owner. No run on data followed the run of
the result, and the writer opened no record of the set for this note.

## Why this note exists

The pre-statement and the control text name the bytes of these two tools. After the run, comments went into that code. A reader who hashes the present files gets other values
than the stamped texts name.

| tool | SHA-256 at the run | SHA-256 now |
|---|---|---|
| `tools/oxydex-psga-read.mjs` | `6403f4878afa99f2c51945b3c9693aae5fb66d7b51e82dc3fb09a3c9566c9037` | `9b6bf57670278ee347457ba9980be3453784dc8edb5d7bc029fa23ed0d1afaf9` |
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

The read and its control open a set only when the bytes agree with the stamped texts. They do not agree now,
so both tools refuse a second run. The two runs are done, and nobody plans another.
