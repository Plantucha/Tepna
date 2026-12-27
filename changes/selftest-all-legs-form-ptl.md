---
bump: patch
type: fixed
nodes: [suite]
---

**The run of all tool self-tests reads the count of a tool that prints "PASS 53 of 53 legs".**

- Three OxyDex study tools print this form, and the run called them tools with no count.
- The two numbers must be equal. A count that somebody typed in this form is still a fault.
