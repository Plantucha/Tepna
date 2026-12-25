---
bump: patch
type: fixed
nodes: [OxyDex]
---

OxyDex CSV: a refused oximetry grade and an absent linear-model AHI estimate now write an empty field. The grade row also names its reason. Before, both rows wrote the text "null" (Tern #26098, F1 and F2 of Lark #26094).
