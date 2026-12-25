---
bump: patch
type: fixed
nodes: [CPAPDex]
brief: none
---

Eight displays of CPAPDex now say only what the recording measured.

- **Clinical summary:** the 4 h adherence sentence reads the mask-on hours. It read the recorded hours, which include the time with the mask off. With no mask-on value there is no sentence.
- **Hourly bars, no event channel:** a night with no event channel shows no bars and gives the reason. An hour that only such a session covers is a shaded slot.
- **Hourly bars, events with the mask off:** the card gives the number of these events. The index does not count them.
- **Hourly bars, colours:** a bar takes a band colour only for a full hour of scored mask-on time. Other bars are gray. The legend explains this. A session with the mask never on now shows shaded hours.
- **Clock chip:** only `device+host` is green.
- **Event list of the summary:** the latest night comes first. The oldest night could fill all 40 rows. The confidence now has its evidence badge.
- **Trend line and OA/CA chip:** the line takes the colour of its trend word. The chip takes the worse of its two bands. An obstructive index of 20 showed a green chip.
- **Live against card comparison:** the four tiles have no green, because no source gives a limit for them. A clock offset of 600 s or more stays red. The words for the scale over time have no colour, and their limit stands beside them. A special character in a label now shows correctly.
