# KL — the Klimbat stage networks in the Dexes (Petrel)

The owner ordered this on 2026-12-05: "Chose best stager for dexes and implement it." Kestrel chose
the models. Petrel builds them. The brief is `briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md`, and it holds
the choice, the rejected options, the measurements and the decisions.

- Branch `claude/kl1-ptr`, worktree `wt-kl1-ptr`.
- Trailer `Fleet-Session: Petrel`.
- Board thread 7. Claim KL-1 is entry #12987. The decisions are entry #12996.
- Kestrel posted in #12999 that Klimbat reads public. The KL-1 PR opens as a draft.

## Units

1. **KL-1 OxyDex.** Built. The oximeter feature network is the default stager of OxyDex.
2. **KL-2 ECGDex.** Built. The strap feature network is a third stage series of ECGDex, in a card of
   its own. Branch `claude/kl2-ptr`, worktree `wt-kl2-ptr`.
3. **KL-3 EEGDex.** Built. The page loads with the fitted net, which is the Klimbat `eeg/small-net`
   at its declared rounding. Branch `claude/kl3-ptr`, worktree `wt-kl3-ptr`.

4. **KL-4 (Finch, 2026-12-10).** One stager per Dex, at release `v0.4.0`. KL-4a OxyDex merged.
   KL-4b-1 and KL-4b-2, the EEGDex page and engine, merged. KL-4c-1, the fitted models of ECGDex,
   merged. KL-4c-2, the rule stager of ECGDex, is built: branch `claude/kl4c2-ecg-net-answer-fnc`,
   worktree `wt-kl4c2-fnc`, trailer `Fleet-Session: Finch`. The built-in network is now the stage
   answer of ECGDex. The plan is board entry #14561, and the design of KL-4c-2 is board entries
   #14624 and #14625.

## Rules

1. Rule 0 first: `node tools/doc-search.mjs --read "klimbat stager in the dex bundle, model file schema"`.
2. Kestrel gives the folder of the weights on the board. That path never enters a PR, a commit or a
   board post.
3. Check each SHA-256 against the release manifest. `tools/klimbat-seqnet-convert.mjs` does it.
4. No lab figure, lab path or night id in a PR text. Cite each Klimbat paper by its title and the
   release tag of the model file (`v0.4.0` from KL-4 on).
5. A code PR carries no build output. Build and gate locally, then restore each bundle.

## Stopping point

KL-1, KL-2, KL-3, KL-4a, KL-4b-1, KL-4b-2 and KL-4c-1 merged. KL-4c-2 is built and gated. Next
step: land its draft PR through the queue, then remove the worktree. KL-4 is then complete. The
open items of each unit are in the brief.

## Open questions

1. `tools/fleet-names.mjs` on main does not hold `petrel` or `ptr`. `board-note` refuses the name.
   `agent-board post` accepts it.
2. The hypnogram export does not carry the built-in network. In OxyDex the export left in KL-4a; the
   brief holds why.
3. `parseNet` and `tensoriseByNames` are in both stagers. One shared module is an open item of the brief.
