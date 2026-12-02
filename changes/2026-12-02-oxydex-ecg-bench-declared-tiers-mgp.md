---
bump: minor
type: fixed
---

Twelve OxyDex numbers now carry the tier their own method earns, and the apnea bench card claims no
paper of its own.

Tern batch 14 rows O-3, O-4 and O-5 and batch 9 row W10896-C1, all read on `origin/main` f018df5f6.
Kestrel gave the four rows to one unit (board #10950).

**O-3 — six tiles with no disc.** `oxyEcgFusionSection` builds its card through a local `tile` helper
that took no badge argument. So `Confirmed apnea`, `CVHR index (ECG)`, `Pulse vs ECG HR`,
`Real rMSSD (ECG)`, `Desat→arousal latency` and `Hypoxic dose / event` each surfaced a number with no
tier. The helper now calls `evBadge` before the label, which is the placement for dense text, and each
of the six labels has its own `OXY_REGISTRY` entry.

**O-4 — five rows wearing a disc nobody declared.** `badgeForLabel(label, true)` mints a hollow
`experimental` disc for a label the registry cannot resolve. `ECG mean HR`, `SDNN`, `pNN50`,
`ANS age (ECG)` and `Total crossings` took it. That disc states a grade no entry declares, which the
badge-coverage audit calls the worse half of this defect: an absent badge is countable, and a minted
one is an invisible lie. The three ECG time-domain values are `measured`, because a paired ECGDex
export reads them off real RR intervals. The ANS-age derived metric stays `heuristic`.

**O-5 — a measured cadence denied a tier.** `Sample rate` sat in `_META_DENY` beside `date` and
`start`. It belonged there while the row printed a constant 1 Hz. The DSP measures the cadence from
the stamps now (`ctPrec.ctCadenceMs`), so the row is a number a reader can be wrong about. It leaves
the denylist and carries a `measured` tier.

The nine remaining denials each render a date, a filename, a flag list or two separately-graded
metrics in one field. None of them is one measurement.

**W10896-C1 — a chip and a credit the card does not hold.** The bench card wrote
`<span class="opc-badge real">validated</span>` as a literal and credited Azarbarzin 2019 for the
headline. The headline is this node's fixed-94% integral. Its registry cite already says, in so many
words, that the method is not Azarbarzin's event-baseline one, and the entry reads `experimental`.

The chip now reads the headline metric's own registry tier, and it prints nothing at all when no
registry sits in the realm. An unknown tier is not a tier. The card's sub-label, its cite footer and
the full-table note each name the flat 94% line this code integrates under.

Eighty-one assertions in one group, and every row has a leg that reds without its fix. Planting main's
two sources under the new group reds 31 of its 43 reachable assertions. The controls hold the other
half of the rule: the nine denied labels still resolve to nothing and still badge nothing with the
fallback asked for, so badging everything satisfies no leg here.

One claim is worth a reader's argument. The `sampleRate` cite names the fallback the DSP really
takes: with no usable stamps `ctCadenceMs` is 1000 and `ctSource` reads `assumed-1Hz`, which the row
prints beside the number. The row does not read an em dash there, and a first draft of this cite said
it did.
