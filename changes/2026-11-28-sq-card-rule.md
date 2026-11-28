---
bump: patch
type: changed
nodes: [ecgdex, ppgdex]
brief: SIGNAL-QUALITY-TABLE-2026-11-14-BRIEF.md
---

The signal-quality table draws a card for a measurement that failed, and no card for a fact that
cannot exist.

Each cell of the table now carries one of three states. A finite value is `measured`. An absence
over an input that is present is `failed`, and its card draws with the reason, because that is the
state a reader can act on. A fact that no input can ever fill is `not-applicable`, and it draws no
card at all: the channel has no such stream, the fact is undefined for the channel, or this node
computes it for no channel yet.

The panel drops a fact row that holds no drawn cell, and a channel column that holds none. The
header counts both, and each dropped channel states its count and its distinct reasons once in its
own scope card, so the panel never shrinks in silence. The `Not measured on any channel of this
recording` box is gone: on ECGDex its two facts are in-band SNR and the mains ratio, which this
node computes for no channel, so the box existed to report that nothing exists.

The export keeps every cell, with `null`, its reason and its new state. A machine reader therefore
loses nothing the panel drops, and the one-shape contract of the brief holds.

ECGDex and PpgDex both declare the states. A cell no node has classified yet stays `failed` and
keeps its card, so adopting the rule is visible one cell at a time instead of hiding a fact the
moment the field arrives. A state that contradicts the value throws at wiring time.
