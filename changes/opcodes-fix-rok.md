---
bump: patch
type: fixed
---

**The O2Ring opcode sweep counts only a reply with the right opcode. It checks the effect on a live frame of the right length, and exits 2 when it could not look.**

- A reply is now a frame that decodes with the opcode that was sent. Before, the first frame after the write counted. So a late reply to the op before could make a silent op a responder. Any other frame goes into `foreign_frames`, and the sweep still takes the verification snapshot after it.
- A verification snapshot counts only as a valid LIVE frame of the baseline length. A short frame read the positions it lacked as unmoved. Any other frame makes the effect UNVERIFIED, and the sweep stops.
- An exception after a reply adds `error` to the record of that op and keeps the reply. The stop gets an `abort_reason`, and the sweep writes the report to the file at once.
- With no live frame in the baseline, the refusal says that no live frame came back. Before, it said every byte moved on its own.
- When the control snapshot gives no frame, the sweep still stops, and the reason says the control gave no frame.
- A sweep that refused because its detector was blind exits 2, not 0.
- The PMD opcode sweep exits 1 when its final status read gets no reply. Then nobody saw that nothing runs at its end. The opcode map stays in the report.
