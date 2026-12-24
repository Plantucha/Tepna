---
bump: patch
type: fixed
brief: none
---

The Bluetooth sniffer check says that it followed a connection only when a data packet has a good checksum. A short stray record made it say so before. The report now counts the records with no checksum.
