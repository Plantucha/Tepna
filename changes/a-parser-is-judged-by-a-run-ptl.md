---
bump: patch
type: changed
nodes: [suite]
---

**The check of documented flags runs the parser of a tool that exports it.**

- Two OxyDex study tools build a flag name from the argument. A search of their source finds no name.
- Each documented command line must parse. The same line with an unknown flag must not.
- The list of tools that publish no population of nights names `tools/oxydex-psga-control.mjs`, with the reason.
