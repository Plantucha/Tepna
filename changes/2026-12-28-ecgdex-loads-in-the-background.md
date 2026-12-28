---
bump: minor
type: changed
brief: none
nodes: [ECGDex]
---

ECGDex now analyzes a large recording in the background. The page stays usable while the ECG analysis runs. The motion, heart rate and RR files still load on the page itself. On a made-up night of 6 hours, the longest pause of the page fell from 3.6 s to 0.13 s.

The first large numbers show before the sleep stages are ready. The ring shows the step that runs. It shows a time only after this page has measured the speed of an earlier recording.

No result of one recording changes. When the browser cannot run the analysis in the background, the page does it as before.

Motion, heart rate and RR files now stay with the ECG file that they came with. Before, the files of a second night also went to the night on the page. That night then lost its body positions.

Before, the made-up files of a synthetic recording also went to the next real recording.

A file that you load on its own now goes to one recording. Its time stamps decide, unless an ECG file loads at that moment. The file then goes to that ECG. When the file does not overlap the night on the page, its card says that it waits for its ECG file. A file with no time stamps goes to the night on the page.

A click on a night in the list no longer gives its files to the next recording.
