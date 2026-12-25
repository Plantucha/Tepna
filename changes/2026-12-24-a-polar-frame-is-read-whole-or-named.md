---
bump: patch
type: fixed
brief: none
---

**The decoder reads a Polar data frame with the reader of its own type, or refuses the frame by name.**

The decoder, `polar_pmd.py`:

- ECG reads type 0x00, PPG reads 0x00 and 0x80, and ACC reads 0x01 and 0x81. It refuses each other type.
- Before, ECG, PPG and ACC gave all 128 compressed types to one reader. Some of them have a different shape.
- A frame with device stamp 0 keeps its samples and their host time. The device column is empty.
- Before, the samples of such a frame got negative device stamps, and the next frame started from them.
- It refuses an uncompressed frame that ends inside a sample, as it did for a compressed one.

The daemon, `capture.py`:

- A refused type loses its stream for the night. The monitor state counts it, and one alert goes out after 10 frames.
- The state counts a frame with no whole sample and names it in `last_error`.
- A settings reply with its "more" flag set is a part of the menu, and the log says so.
- Such a part gives no "not offered" warning and no menu in the settings page. The night record names no offer.

The offline converter, `rec_to_psl.py`: an uncompressed frame that ends inside a sample gives a warning. The
stamp of that frame no longer moves to the sample before it.
One limit stays: a cut that leaves exactly two bytes looks like the 2-byte trailer of the file, so it gives no warning.
