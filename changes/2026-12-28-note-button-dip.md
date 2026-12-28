---
bump: minor
type: added
brief: none
---

**capture-host: the monitor page has an "Add note" button.** One press opens a small box with four quick
words and a text field. The box shows the night and the time that the note gets. The note keeps the time of
the press, and a press after midnight belongs to the night that started before it.

The note goes into `captures/notes/<night>.json`, beside the night folder and not in it. So a late note does
not change a sealed or archived night. The text is private: no answer, log line, status key or export has
it, and only the account of the daemon can read the file. A save that fails keeps the text in the box.

The daily archive pull does not put the notes on the share, because the share gives each file open rights. It
copies them to a private folder of the computer that runs the pull, with mode 600, and keeps each copy that a
refresh replaces.
