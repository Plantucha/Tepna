---
bump: patch
type: fixed
brief: none
---

# The Data Unifier card names every absence it meets

The card is the one reader of a routed frame that a person sees before the export. Four of its rows
stated a fact the frame does not carry.

The payload row read `f.samples ? f.samples.length : 0`. A frame whose parser found no column stores
`null` there, so the card printed a count of zero beside the refusal. Zero is also a legal count: a
file that parsed and held no row measures zero. The two cases now read apart. An absent payload
prints a dash and the word "no payload", and a parsed payload of no rows keeps its measured zero.

`SignalFrame` reports `nRaw`, `nUsable` and `nBlocked` beside every interval payload. The card drew
the survivors alone, so 300 intervals kept out of 3000 read the same as 300 clean ones. The card now
states the three counts, and it marks the row when the blocked count is above zero. A count the
parser did not report prints `null`, never a zero.

A usable and valid frame that the orchestrator cannot emit drew no export button and said nothing.
The card foot now names the absent compute path and the signal type it asked for.

The list for the join held every entry, including a file that did not read. The join over that list
reported a companion that is present and empty. The list now holds the entries that read. An unreadable
file is therefore absent from the join, and it keeps its own card with its own read error.

Tern batch 88 L1, L2 and L3, and batch 157 S4. 36 new assertions drive the card through the app
harness: the absent payload against a parsed empty one, the three counts against an unreported
triple, the absent compute path against an emittable frame and against a refused one, and the
join list over one readable file and one unreadable file.

The change is in `data-unifier-app.js` alone. Data Unifier is a non-provenance orchestrator, so no
ledger and no fixture moved.
