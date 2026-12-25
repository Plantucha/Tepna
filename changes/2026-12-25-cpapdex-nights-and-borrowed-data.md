---
bump: minor
type: fixed
nodes: [CPAPDex]
brief: none
---

CPAPDex builds the same nights from one drop and from many drops, and a borrowed value must belong to the night.

- **Night:** a night runs from noon to noon, by the start of each session. Its name is the date of the evening. A session with no time stays alone. A nap could join two nights before.
- **Files:** the page keeps the decoded files and builds the nights again after each drop. Of two copies with one name, the copy with more data records stays. Of two equal copies, the newer stays. The status names each replaced file.
- **Sidecar files:** a clock file or an acquisition file now pairs in each order of the drops. "New" removes it. The device summary and the acquisition file no longer pair with the night after.
- **Status:** the page names each file that does not decode, and gives the reason. A message about a clock file no longer disappears.
- **Borrowed ODI:** the ODI is the index of 3 % falls. ODI-4 has its own name and gives no AHI–ODI verdict.
- **Borrowed values:** below 10 % overlap, or with no measured overlap, each borrowed value is absent with a reason. The card names the record and its distance in time.
- **Apnea and surge matches:** the card compares the count with shifted copies of the surges. It gives the count, the expected count and p. At or below chance there is no share, and the card says "not asserted". The export has the same three values.
- **CSV:** the page has no CSV button while a loaded export is on it. The oximetry cells stay empty when more than one session has oximetry. A new last column gives the reason.
- **JSON export of two nights:** the button names the night that it writes.
- **Live against card comparison:** the comparison uses the session with the longest overlap.
