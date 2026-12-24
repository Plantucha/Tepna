---
bump: patch
type: fixed
---
The count of pages that the daily page cap held now counts each alert one time. It counted each attempt before. An alert that the board refuses is in the count of failed board posts, and it is in the held count when the board takes it.

With no board topic, a held alert now obeys its repeat window. Before this change, each repeat wrote a journal line and sent the email again.
