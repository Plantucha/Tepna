---
bump: patch
type: fixed
brief: none
---

The cross-night blocks of ECGDex, MotionDex, OxyDex and GlucoDex treat absent or impossible input correctly.

- **ECGDex:** a long, still recording with no `cvhr` block now has the reason `no-cvhr-block`. Before, the trend counted it as unexplained.
- **ECGDex:** a row of the fallback block keeps `t0Ms` and `analyzablePct` as null when the recording has no value.
- **MotionDex:** the fallback block weighs a session by its covered share. Before, a session with 2 % of coverage weighed as much as a full one.
- **OxyDex:** the weight of a night has an upper limit of 1.
- **OxyDex:** a row of the fallback block carries all seven metrics. Before, it carried three.
- **GlucoDex, ECGDex and MotionDex:** the fallback block accepts an absent list. Before, it stopped with an error.

The fallback block runs only on a page that does not carry `crossnight-envelope.js`.
