---
bump: patch
type: fixed
brief: none
---

This change repairs five faults in the host services of `capture-host`.

- **Journal:** each line of a log record now carries its priority. Before, `journalctl -p err` showed the message of an error and hid its traceback.
- **GNSS elevation:** a sentence with a wrong or absent checksum gives no elevation. The log states the count of refused sentences.
- **GNSS read:** the read of the receiver runs in a thread, so it does not stop the live streams.
- **GNSS config:** a value that the box cannot read gives a warning and no elevation. Before, the box wrote no clock file for that night.
- **GATT map:** a partial table no longer replaces the full table when both carry the same database hash.
