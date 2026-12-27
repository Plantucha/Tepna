---
bump: patch
type: fixed
brief: none
---
The site builder leaves the scripts of a served page as they are.

- It replaced a link inside a script of ECGDex. The browser then refuses that script, and the app does not start on the public site.
- The builder now stops when a page refuses one of its own scripts.
