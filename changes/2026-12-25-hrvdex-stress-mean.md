---
bump: major
type: changed
brief: none
---

**The 7-day Stress value of HRVDex is a mean now, and not a sum.** A sum over a different number of days does not compare. Four days at 50 gave 200, and seven days at 30 gave 210, so the calmer week read higher. The mean gives 50 and 30.

- The label `Stress AUC 7d` is now `Stress 7d mean`, and `Stress AUC n` is now `Stress 7d n`.
- The CSV and JSONL keys changed with the meaning: `d_stress_mean7` and `d_stress_mean7_n` replace `d_stress_auc` and `d_stress_auc_n`.
- The day count stays beside the value. A window with no score has no mean and no count.
