#!/usr/bin/env python3
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
# predict_bs1.py — the Python net on the test nights of the checkpoint's fold ONE NIGHT AT A TIME (no padding), saving
# probabilities the same way seqnet.py --save-proba does, plus a fold JSON in bench format. Diagnoses the batch-padding
# artefact: the saved v20-style probas come from batches of 32 padded to the longest night, so GroupNorm, the dilated
# convs and the backward GRU all see a zero tail that a per-night deployment never has.
# The fold JSON states its population (reviewer item 837): the fold, each night id, and the counts cached, offered, in
# another fold and scored. The file name, the job and the array folder carry the fold of the checkpoint.
import argparse, sys, os, json, re, time, numpy as np, torch
ap = argparse.ArgumentParser()
ap.add_argument('--seqnet-dir', default='~/stagetest', help='directory holding seqnet.py (the research trainer, outside this repo)')
ap.add_argument('--cache', default='~/stagetest/lab-cache', help='the feature cache of the trainer')
ap.add_argument('--state', default='~/stagetest/port/fold0.pt', help='the checkpoint; its metadata names the fold')
ap.add_argument('--out-dir', default=None, help='where the fold file and the array folder go (default: <cache>/bench-port)')
a = ap.parse_args()
sys.path.insert(0, os.path.expanduser(a.seqnet_dir)); import seqnet as S  # noqa: E402

def die(msg):
    sys.exit('seqnet-predict-bs1: ' + msg + ' No fold file is written.')

cache = os.path.expanduser(a.cache); bench = os.path.expanduser(a.out_dir) if a.out_dir else os.path.join(cache, 'bench-port')
blob = torch.load(os.path.expanduser(a.state), map_location='cpu'); meta = blob['meta']
fold = meta.get('fold')
if not isinstance(fold, int) or isinstance(fold, bool): die(f'the checkpoint metadata names no whole fold number ({fold!r}).')
job = f'seqnet-port-bs1-fold-{fold}'; out = os.path.join(bench, f'proba-bs1-fold-{fold}')
S.GROUP_SUBJECTS = True; S.PRESENCE = True
cohorts = meta['cohorts'].split(','); feat = meta['features']; nights = S.load(cache, cohorts, feat)
# The loader leaves out a night that the cache marks skipped and a night that its label gate refuses. The count of
# cache files gives that removal a number. A joined feature tag has no single file list, so the count is absent there.
cached = None if '+' in feat else sum(1 for c in cohorts for f in os.listdir(os.path.join(cache, c)) if f.endswith(f'.{feat}.json'))
names_all = json.load(open(S.glob_names(cache, nights[0]['cohort'], feat)))['names']
rx = re.compile(meta['drop']); S.KEEP = [j for j, nm in enumerate(names_all) if not rx.search(nm)]
keep_names = [names_all[j] for j in S.KEEP]
if keep_names != meta['names']: die('the feature names of the cache are not the names of the checkpoint.')
S.BLOCK_COLS = [[j for j, nm in enumerate(keep_names) if nm.startswith(p)] for p in S.BLOCK_PREFIXES]
test = [t for t in nights if S.fold_of(t['cohort'], t['id']) == fold]
if not test: die(f'fold {fold} holds 0 of the {len(nights)} offered nights.')
want = {f"{t['cohort']}~{t['id']}.npy" for t in test}
if len(want) != len(test): die('two test nights share one array name.')
os.makedirs(out, exist_ok=True)
# An array of an earlier run that this run does not write would make the folder answer for two runs.
stale = [f for f in os.listdir(out) if f.endswith('.npy') and f not in want]
if stale: die(f'the array folder {out} holds {len(stale)} array(s) that this run does not write.')
model = S.SeqNet(blob['state']['stem.weight'].shape[1]); model.load_state_dict(blob['state']); model.eval()
torch.set_num_threads(int(os.environ.get('THREADS', '6')))
logT = np.array(meta['logT']); logPrior = np.array(meta['logPrior']); rows = []; t0 = time.time()
with torch.no_grad():
    for i, t in enumerate(test):
        X = torch.from_numpy(S.tensorise(t))[None]
        P = torch.softmax(model(X), -1)[0].numpy()
        np.save(os.path.join(out, f"{t['cohort']}~{t['id']}.npy"), P.astype(np.float16))
        p = S.viterbi(P, logT, logPrior); h = t['n'] // 2; ys = np.roll(t['y'], -h)
        rows.append(dict(cohort=t['cohort'], id=t['id'], n=int(t['n']), conf=S.confusion(t['y'], p).tolist(), shift=S.confusion(ys, p).tolist(), shiftEpochs=int(h)))
        if i % 200 == 0: print(f'{i}/{len(test)} {time.time()-t0:.0f}s', flush=True)
M = sum(np.array(r['conf']) for r in rows); labelled = int(M.sum())
with np.errstate(all='ignore'): k = float(S.kappa(M)) if labelled else float('nan')
known = bool(np.isfinite(k))
doc = dict(
    job=job, model='seqnet-port-bs1', fold=fold, cohorts=cohorts, features=feat,
    population=dict(cached=cached, offered=len(nights), leftOutByLoader=None if cached is None else cached - len(nights),
                    otherFold=len(nights) - len(test), scored=len(rows), labelledEpochs=labelled),
    # The kappa of THESE nights. A run with no labelled epoch, or with one class only, has no kappa: null and a reason.
    kappa=round(k, 4) if known else None,
    kappaReason=None if known else ('no labelled epoch in the scored nights' if not labelled else 'the kappa of these nights is not a number'),
    innerValKappa=meta.get('inner_val_kappa'), innerValKappaSource='the training run of the checkpoint (inner validation), not these nights',
    shiftKind='the labels moved by half the night, circular: the tail of the night meets its head. A misalignment control as in the bench, not a clock offset.',
    out=rows)
dst = os.path.join(bench, job + '.json'); tmp = dst + '.tmp'
with open(tmp, 'w', encoding='utf-8') as f: json.dump(doc, f)
os.replace(tmp, dst)
print('bs1 pooled kappa', round(k, 4) if known else 'none', 'fold', fold, 'nights', len(rows), 'of', len(nights), 'offered', f'{time.time()-t0:.0f}s')
