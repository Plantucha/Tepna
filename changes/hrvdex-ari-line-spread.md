---
bump: patch
type: fixed
---
HRVDex: the two Recovery Index alerts ("Rest day indicated" and "Recovery above baseline") read the day-to-day spread of the person. Before, a fixed line of 0.85 or 1.1 against the mean of the 7 days before decided the alert. Now an alert also needs a second test. The ln rMSSD of the day must be beyond a one-sided Student t prediction line (alpha 0.05). That line comes from the ln rMSSD of the baseline days.

The check used made-up stable days with a spread of 20 % and 7 baseline days. The low alert fell from 0.25 of the days to 0.05. The high alert fell from 0.30 to 0.05. These rates are for independent days. When a day depends on the day before, the rate can be higher, so no page states a rate.

The cost is detection with a small baseline. At 3 baseline days and a spread of 10 %, the low alert finds a true 25 % drop on 0.49 of the days, against 0.87 before. At 7 days and a spread of 20 %, it finds 0.33, against 0.75.

The DSP writes two new columns: `d_ari_line` ('low', 'high' or null) and `d_ari_lnsd`. `d_ari` and its tile colours do not change. A tile can thus show red with no alert, because the tile grades the value.
