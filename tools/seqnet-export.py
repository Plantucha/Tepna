#!/usr/bin/env python3
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
# seqnet_export.py — export a SeqNet (seqnet.py's architecture) to a dependency-free JSON weights file, and
# write golden vectors for the JS port's parity test. With --random it builds a seeded random model so the
# PORT's arithmetic can be proven before any trained weights exist; with --state <pt> it exports a trained one.
# The vectors come from the weights the file holds: --fp16 rounds the model itself, before the export and before
# the vector pass (reviewer item 836). The tool builds and checks both artefacts before it writes either file.
import argparse, hashlib, json, sys, os
import numpy as np, torch

_pre = argparse.ArgumentParser(add_help=False); _pre.add_argument('--seqnet-dir', required=True, help='directory holding seqnet.py (the research trainer, outside this repo)')
_known, _ = _pre.parse_known_args(); sys.path.insert(0, _known.seqnet_dir)
import seqnet as S  # noqa: E402

TOOL = 'tools/seqnet-export.py'

def die(msg):
    sys.exit('seqnet-export: ' + msg + ' No file is written.')

def round_to_half(model):
    # Round the model in place, so the file and the vector pass read the same numbers.
    with torch.no_grad():
        for t in model.state_dict().values():
            if t.is_floating_point(): t.copy_(t.to(torch.float16).to(torch.float32))

def arch_of(model):
    # Every architecture value comes from the model object, never from a literal.
    b = model.blocks[0]
    return {'K': model.out.out_features, 'ch': model.stem.out_channels, 'k': b.c1.kernel_size[0], 'dilations': [x.c1.dilation[0] for x in model.blocks],
            'groupnorm_groups': b.n.num_groups, 'gn_eps': b.n.eps}

def export_state(model, meta):
    layers = {}
    for name, t in model.state_dict().items():
        a = t.detach().cpu().numpy().astype(np.float32)
        if not np.isfinite(a).all(): die(f'the tensor {name} holds a value that is not finite.')
        layers[name] = {'shape': list(a.shape), 'data': [float(x) for x in a.ravel()]}
    return {'format': 'tepna-seqnet/1', 'arch': arch_of(model), 'meta': meta, 'layers': layers}

def first_difference(text, model):
    # The name of the first tensor whose values in the serialised text are not the model's, or None.
    back = json.loads(text)['layers']; st = model.state_dict()
    if set(back) != set(st): return 'the tensor names'
    for name, t in st.items():
        a = t.detach().cpu().numpy().astype(np.float32).ravel(); b = np.asarray(back[name]['data'], dtype=np.float32)
        if a.shape != b.shape or not np.array_equal(a, b): return name
    return None

ap = argparse.ArgumentParser(parents=[_pre]); ap.add_argument('--random', action='store_true'); ap.add_argument('--kin', type=int, default=20)
ap.add_argument('--ch', type=int, default=64, help='width of a --random model; a --state export takes the width from the stem weight')
ap.add_argument('--state', default=None); ap.add_argument('--out', required=True); ap.add_argument('--golden', default=None)
ap.add_argument('--T', type=int, default=300); ap.add_argument('--seed', type=int, default=7)
ap.add_argument('--meta-from-cache', default=None); ap.add_argument('--meta-cohort', default='ucddb'); ap.add_argument('--drop', default=None)
ap.add_argument('--fp16', action='store_true', help='round the model to float16 before the export; the vectors come from the rounded model'); a = ap.parse_args()
if a.random and a.state: die('--random and --state name two models.')
if not a.random and not a.state: die('give --random or --state.')
torch.manual_seed(a.seed); np.random.seed(a.seed)
if a.random:
    meta = {'random': True, 'seed': a.seed, 'kin': a.kin}
    if a.meta_from_cache:  # exercise the real-night pipeline with random weights: derive names/blocks/kin from the cache like seqnet.main()
        import re; names_all = json.load(open(S.glob_names(a.meta_from_cache, a.meta_cohort, 'oxy1')))['names']
        keep = [j for j, nm in enumerate(names_all) if not (a.drop and re.search(a.drop, nm))]; keep_names = [names_all[j] for j in keep]
        bc = [[j for j, nm in enumerate(keep_names) if nm.startswith(p)] for p in S.BLOCK_PREFIXES]
        meta.update({'names': keep_names, 'block_prefixes': list(S.BLOCK_PREFIXES), 'block_cols': bc, 'presence': True, 'drop': a.drop, 'group_subjects': True,
                     'logT': np.log(np.full((S.K, S.K), 0.25)).tolist(), 'logPrior': np.log(np.full(S.K, 0.25)).tolist()}); a.kin = len(keep_names) + 1 + len(bc); meta['kin'] = a.kin
    model = S.SeqNet(a.kin, a.ch)
else:
    blob = torch.load(a.state, map_location='cpu'); st = blob['state'] if 'state' in blob else blob
    if 'stem.weight' not in st: die('the checkpoint holds no stem.weight.')
    ch, kin = st['stem.weight'].shape[0], st['stem.weight'].shape[1]; model = S.SeqNet(kin, ch); model.load_state_dict(st)
    ck = blob.get('meta', {})
    # The stem weight states the input width. Metadata that states another width is a refusal, not an override.
    if 'kin' in ck and ck['kin'] != kin: die(f"the checkpoint metadata states kin {ck['kin']} and the stem weight holds {kin}.")
    meta = {'random': False, 'kin': kin, 'state': a.state, 'group_subjects': True}; meta.update(ck)
model.eval()
meta['fp16'] = bool(a.fp16)
if a.fp16: round_to_half(model)
trainer = hashlib.sha256(open(S.__file__, 'rb').read()).hexdigest()
meta['export'] = {'tool': TOOL, 'trainerSha256': trainer, 'torch': torch.__version__}
text = json.dumps(export_state(model, meta))
bad = first_difference(text, model)
if bad: die(f'the weights text does not hold the model: {bad}.')
gtext = None
if a.golden:
    kin = model.stem.in_channels; X = np.random.randn(a.T, kin).astype(np.float32) * 1.5
    X[:, -1] = 1.0  # a presence-like column
    with torch.no_grad():
        xt = torch.from_numpy(X)[None]
        stem = model.stem(xt.transpose(1, 2)); after0 = model.blocks[0](stem); allb = model.blocks(stem)
        h, _ = model.gru(allb.transpose(1, 2)); logits = model.out(h)
    g = {'T': a.T, 'kin': kin, 'x': X.tolist(), 'stem': stem[0].T.numpy().tolist(), 'block0': after0[0].T.numpy().tolist(),
         'blocks': allb[0].T.numpy().tolist(), 'gru': h[0].numpy().tolist(), 'logits': logits[0].numpy().tolist(),
         'proba': torch.softmax(logits[0], -1).numpy().tolist(),
         # The vector set names its run: the weights file by hash, the seed, the precision and the trainer module.
         'export': {'tool': TOOL, 'random': bool(a.random), 'seed': a.seed, 'fp16': bool(a.fp16),
                    'weightsSha256': hashlib.sha256(text.encode('utf-8')).hexdigest(), 'trainerSha256': trainer}}
    gtext = json.dumps(g)
with open(a.out, 'w', encoding='utf-8') as f: f.write(text)
print('weights →', a.out, 'params', sum(p.numel() for p in model.parameters()))
if gtext is not None:
    with open(a.golden, 'w', encoding='utf-8') as f: f.write(gtext)
    print('golden →', a.golden)
