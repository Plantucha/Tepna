---
bump: patch
type: fixed
brief: none
---

Keep the stored profile out of the page that OxyDex downloads, and guard each cell of its summary CSV.

The button "download parser" saved the page after the profile panel was drawn. The file held the weight, the height and the age of the user. It also lacked the last part of the page. The copy is now taken before any stored value is drawn, and it holds the whole page.

Each cell of the summary CSV now passes one guard. Text of an imported export cannot start a formula or open a second cell. A number keeps its text, and an absent value stays empty. A refused oximetry grade now names its reason.

The severity word of an imported flag no longer enters the page as it is. The guide no longer says "No OSA" for an AHI estimate below 5.
