---
bump: patch
type: fixed
---

fix(capture-host): the ring evidence envelope reads PARTIAL for a short body, UNKNOWN for no trailer, and no end across a clock seam

`acq_evidence_o2ring.assemble_dat` gave COMPLETE for a file with a finalised trailer that declares
3,600 records over a body of 1,200 records. It now compares the body bytes with the count that the
trailer declares, and a shorter body is PARTIAL. A longer body is not PARTIAL, and the two counts
stay in the envelope.

With no trailer, the function gave PARTIAL for each file that has bytes. No trailer is not a trailer
that says "not finalised", so the result is now UNKNOWN. One case keeps PARTIAL: the inventory row
itself says PARTIAL in `state` or in `classified`, and the file has bytes. The caller
`pull_session` gets no trailer for a file that is not finalised, and it writes that word in the row.

`assemble_live` gave an end before the start and a negative duration with the source `observed`
when the last row has a stamp before the first row. The host clock made the two stamps, so this is a
clock seam. The end and the duration are now absent, and `provenance.span_refused` is `clock-seam`.
The key is `null` in each other case.

Found by read 54 (board #24469, items A1, A2 and A4). Tern ruled FIX in #24493.
