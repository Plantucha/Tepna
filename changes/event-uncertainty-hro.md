---
bump: patch
type: fixed
brief: none
---
The night report states the timing uncertainty of one event from the spread of one delay. Before this change it used the spread of the difference between two delays. The delivery part was too large by a factor of about 1.4. The new value needs independent delays, and the function text states this limit. No gate reads the field.

The text of `undrained` states that it compares the session stamp alone. Its behaviour does not change.
