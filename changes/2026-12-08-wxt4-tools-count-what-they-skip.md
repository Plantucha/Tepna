---
bump: patch
type: fixed
brief: none
---

WXT-4 fleet tools now count what they did not examine.

- `secret-scan`: the population excludes each file that the scanner skipped, and each merge commit whose resolution no rule saw. The tool reads the skips from the scanner's own trace log. A refusal now deletes the private-term config before it exits. A term that TOML cannot hold refuses with a verdict.
- `hook-liveness`: a run that could not look now exits 2. A hook that the settings name with no file on disk gives SHORTFALL, not PASS. A rename away from an incoming path blocks the remedy. The class reads the full digest.
- `suite-determinism`: the normalizer strips only the runner duration spelling. A printed measurement with a spaced unit now survives into the hash. A unit that every leg skipped turns agreement into SHORTFALL. A fractional `--legs` refuses by the flag name.
- `flag-exit-drive` and `flag-exit-scan`: a selftest with no parser now exits 2, not 0. The CI selftest loop counts exit 2 with the message as a skip. It counts exit 0 with the message as a failure.
- `flag-exit-drive`: a recipe whose tool file is gone now fails that drive with a verdict. An UNKNOWN run still names its failing drives, and `--json` exits 2 on UNKNOWN.
- `brief-header-claims`: a brief with no Status header now counts as excluded, not checked. One CLAIM now sources one count, so a second count of the same number needs its own source. A `--base` ref that git cannot resolve now exits 2.
- `ste-lint`: a line indented four spaces inside a list, or straight after prose, is now prose. A file with no prose line now exits 2. A second file on the command line refuses with exit 2.
