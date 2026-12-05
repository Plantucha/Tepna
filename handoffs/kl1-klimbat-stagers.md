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
2. **KL-2 ECGDex.** Open. Start after EZ-1 lands, because EZ-1 edits `ecgdex-dsp.js` and
   `ecgdex-app.js`.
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

KL-1 is built and gated in the worktree. Next step for KL-1: land the draft PR through the queue.
Next unit: KL-2. Convert the member `strap/feature-net` with the same tool, and run the same parity
test against posteriors of the unrounded weights.

## Open questions

1. `tools/fleet-names.mjs` on main does not hold `petrel` or `ptr`. `board-note` refuses the name.
   `agent-board post` accepts it.
2. The hypnogram export does not carry the built-in network yet.
