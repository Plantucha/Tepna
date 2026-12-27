---
bump: patch
type: added
brief: none
---
The USB probe result keeps the bytes before the body.

- `first_header` and `last_header` hold the header bytes of the first and the last real reply, as hex. They are null when no real reply came.
- The size field of a reply seems to count more than the body. The next run that gets a short reply can show it. Before, the result kept the body only.
- The length of the body does not change.
