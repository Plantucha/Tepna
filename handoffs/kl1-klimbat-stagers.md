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
3. **KL-3 EEGDex.** Open. The default moves only if the shipped small net is byte-equal to the
   Klimbat `eeg/small-net`.

## Rules

1. Rule 0 first: `node tools/doc-search.mjs --read "klimbat stager in the dex bundle, model file schema"`.
2. Kestrel gives the folder of the weights on the board. That path never enters a PR, a commit or a
   board post.
3. Check each SHA-256 against the release manifest. `tools/klimbat-seqnet-convert.mjs` does it.
4. No lab figure, lab path or night id in a PR text. Cite each Klimbat paper by its title and the
   release tag `v0.1.0`.
5. A code PR carries no build output. Build and gate locally, then restore each bundle.

## Stopping point

KL-1 merged. KL-2 is built in the worktree. Next step for KL-2: rebase on main after the EZ-1 PR
merges, build, regenerate the ECGDex fixtures, run the full gate, then open the draft PR.
Next unit: KL-3. Compare the shipped small net of EEGDex with the Klimbat `eeg/small-net`, byte for
byte, before any edit.

## Open questions

1. `tools/fleet-names.mjs` on main does not hold `petrel` or `ptr`. `board-note` refuses the name.
   `agent-board post` accepts it.
2. The hypnogram export does not carry the built-in network yet.
3. `parseNet` and `tensoriseByNames` are in both stagers. One shared module is an open item of the brief.
