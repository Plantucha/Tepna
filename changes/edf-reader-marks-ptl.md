---
bump: patch
type: fixed
---

fix(cpapdex): the EDF reader names the records that it did not read, and a bad number is no number

When an EDF header declares fewer records than the file holds, the reader takes the declared count. The
result now has `recordsUnread`, the number of whole records that are present and were not read.
`truncated` keeps its meaning.

A number field counts only when its full text is a finite number. A physical maximum of `25,5` read as
25 and changed the scale of the signal. Such a channel is now not calibrated. The reader refuses a record
duration that is not a finite number, as it refused an unreadable one before.

A whole-number field follows the same rule. A record count of `12x` read as 12, and it is now absent. A
decimal part of zero, a sign and NUL padding still read.

The header of an EDF file has one legal size, 256 bytes and 256 more for each signal. The reader took
another size as written, and it could read header text as samples. The reader now refuses such a file, with the
two sizes in the message. It also refuses a file that ends inside its header, and a negative number of
samples per record. An absent, unreadable or zero size still reads.
