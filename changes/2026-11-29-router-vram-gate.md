---
bump: patch
type: fixed
brief: none
---

The Ollama router now holds a cold load of a chat model until the card has room for it. The room is the model's weights plus a 2 GiB reserve. When a chat model sits partly off the card and is idle, the router unloads it. It then reloads through the same gate.
