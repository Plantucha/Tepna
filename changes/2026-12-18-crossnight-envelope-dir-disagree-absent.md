---
bump: patch
type: fixed
brief: none
---
The cross-night export publishes a null `trend.dirDisagree` when no direction comparison ran. Before, it published `false`, which reads as an agreement of the two trend estimators.
