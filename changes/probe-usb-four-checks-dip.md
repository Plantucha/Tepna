---
bump: patch
type: fixed
---

capture-host: the USB probe of the Polar dock gets four small checks.

- A report with another report id is no part of the reply. `foreign` counts such reports.
- `find_device` compares the vendor id and the product id as numbers. An absent serial is null.
- The probe refuses a path of more than 55 bytes before the node opens.
- `entry_count` gives the full number of entries beside the list of at most 40.
