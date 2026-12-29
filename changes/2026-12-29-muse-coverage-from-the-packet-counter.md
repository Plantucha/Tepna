---
bump: patch
type: fixed
date: 2026-12-29
---

The night check reads the coverage of the Muse from the packet counter of the device. Before, it divided the rows by a rate that it read off the same rows. That figure hid each spread loss, and it could pass 100 %. A coverage above 100 % is now a reason and no figure, for each stream. The timeline gives no share of rows for the Muse, because no source declares a rate of packets.
