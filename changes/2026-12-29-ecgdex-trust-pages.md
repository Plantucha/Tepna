---
bump: minor
type: added
apps: [ECGDex]
brief: none
---

The three pages of ECGDex that say how far to trust a night now start with number cards and charts.

Signal Quality has ten cards and seven charts. The first chart shows the beat score of each five-minute window, and it marks each part that the heart rate leaves out. The other charts show the replaced intervals, the confidence of the sleep estimate and the beats in each score band. They also show the parts of the score, the cause of each left-out part and the measures at each evidence grade.

Cross-checks has five cards and a new chart of the heart-rate difference. The page says that both results come from one strap, so a fault of the strap can be in both. A card with no value names its own cause, such as a motion file with no place on the ECG clock.

Sensor Clock has ten cards and three new charts. An absent figure gives its reason. No number, export or limit changed.

A channel tile with no value now shows its reason on the tile. The side panel says which stretch the rMSSD covers. The confidence line of the sleep estimate is empty where the analysis refused a window.

The code hash of the ECGDex analysis moves once. The cause is the text and the axis ends of one chart in `ecgdex-app.js`, a file that the hash covers. Each ECGDex fixture ran again and gave the same output.
