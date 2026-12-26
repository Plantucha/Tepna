---
bump: patch
type: fixed
nodes: [EEGDex]
brief: none
---

EEGDex puts each epoch at its own time, counts a hole as a hole, and says which night a model file scores.

- **Epoch time:** an epoch holds a whole number of samples. At a rate such as 99.95 Hz that is not 30 s. The page counted 30 s steps, and after 8 h the time was 4.8 s wrong. Now the time comes from the first sample of the epoch.
- **Spindles beside a hole:** a direct call with a hole in an epoch counted the hole as quiet signal. The threshold fell, noise became spindles, and the covered minutes included the hole. Now the hole is in neither number. The page itself scores no epoch that holds a hole, so its counts do not change.
- **Model file:** a model file with no night on the page said that it scores "this night". Now the line says that it scores the next recording. With a night on the page, the line of that night stays.
