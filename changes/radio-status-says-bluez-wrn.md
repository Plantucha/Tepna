---
bump: patch
type: fixed
---
The status of each radio now says whether BlueZ lists it (`bluez_lists`). A radio can be up and answer the kernel while BlueZ does not list it, and then no sensor can connect on it. The value is empty when BlueZ gives no answer.

The adapter line of the monitor adds "not listed by BlueZ" for such a radio. Before this change it showed the radio as a working one.
