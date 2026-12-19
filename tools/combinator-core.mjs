/*
 * tools/combinator-core.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * THE COMBINATOR'S ARITHMETIC — briefs/COMBINATOR-2026-11-14-BRIEF.md §2, steps 3 and 4.
 *
 * One quantity, N sources, one value per window and source. A value that no source measured is null and
 * carries a reason. This module reads no file and knows no device.
 *
 *   cornerHat    the error of each source, with no reference. The difference of two sources has the
 *                variance V_ij = s_i + s_j - 2 c_ij. With N sources there are N(N-1)/2 such equations.
 *   pair covariance  A caller DECLARES a pair whose errors share a cause. The declared covariance is free,
 *                so its own equation says nothing about s_i and s_j. The solve leaves that equation out and
 *                reads c_ij from it afterwards. Three sources have no equation to spare, so a declared pair
 *                among three is REFUSED (`not-identifiable`).
 *   combine      generalised least squares over the sources that a window holds, after the bias of each
 *                source against the named reference is removed.
 *
 * WHAT THIS MODULE MUST NOT DO
 *   1 · It must not clamp a negative variance to zero. A source with one is the perfect sensor after a
 *       clamp, and it would take all the weight. It gets σ null, and the night gets no combined value.
 *       The answer is more windows: `poolPairs` over many nights.
 *   2 · It must not average a disagreement. A window where a pair parts by more than its joint limit
 *       gives null, `sources-disagree`, with the pair beside it.
 *   3 · It must not fill an absent window.
 */

export const MIN_WINDOWS = 24;
/** The share of good windows that a correct pair limit may flag, over all pairs together. */
export const FAMILY_ALPHA = 0.05;
/** A variance below this share of the mean pair variance is rounding, not a sign. */
const EPS = 1e-9;

const finite = (x) => typeof x === 'number' && Number.isFinite(x);
export const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/* The inverse of the normal distribution function (Acklam). Relative error under 1.2e-9. */
export function normalQuantile(p) {
  if (!(p > 0 && p < 1)) return null;
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239],
    b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572],
    c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783],
    d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416],
    tail = (q) => (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  if (p < 0.02425) return tail(Math.sqrt(-2 * Math.log(p)));
  if (p > 1 - 0.02425) return -tail(Math.sqrt(-2 * Math.log(1 - p)));
  const q = p - 0.5,
    r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/* Gaussian elimination with a pivot. A singular system gives null, never a huge number. */
export function solveLinear(A, y) {
  const n = y.length,
    M = A.map((r, i) => [...r, y[i]]);
  for (let k = 0; k < n; k++) {
    let p = k;
    for (let i = k + 1; i < n; i++) if (Math.abs(M[i][k]) > Math.abs(M[p][k])) p = i;
    if (!(Math.abs(M[p][k]) > 1e-12)) return null;
    [M[k], M[p]] = [M[p], M[k]];
    for (let i = k + 1; i < n; i++) {
      const f = M[i][k] / M[k][k];
      for (let j = k; j <= n; j++) M[i][j] -= f * M[k][j];
    }
  }
  const x = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i][n];
    for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j];
    x[i] = s / M[i][i];
  }
  return x;
}

/** The windows where every named source holds a value. The hat needs one common population. */
export function commonWindows(values, names) {
  const n = names.length ? values[names[0]].length : 0,
    out = [];
  for (let w = 0; w < n; w++) if (names.every((s) => finite(values[s][w]))) out.push(w);
  return out;
}

/** Bias and variance of each pair difference (first name minus second name, in the order given). */
export function pairDifferences(values, names, windows) {
  const out = {};
  for (let i = 0; i < names.length; i++)
    for (let j = i + 1; j < names.length; j++) {
      const d = windows.map((w) => values[names[i]][w] - values[names[j]][w]),
        m = d.reduce((s, x) => s + x, 0) / d.length,
        v = d.length > 1 ? d.reduce((s, x) => s + (x - m) ** 2, 0) / (d.length - 1) : null;
      out[pairKey(names[i], names[j])] = { a: names[i], b: names[j], n: d.length, bias: d.length ? m : null, variance: v };
    }
  return out;
}

/**
 * σ² of each source from the pair variances, with the covariance of each declared pair.
 * @param {Record<string, {variance: number|null}>} pairs
 * @param {string[]} names
 * @param {string[]} declared  pair keys whose errors share a cause
 */
export function solveHat(pairs, names, declared = []) {
  const N = names.length,
    refuse = (reason) => ({ ok: false, reason, variance: {}, covariance: {}, negative: [], misfit: null, spare: null });
  if (N < 3) return refuse(N === 1 ? 'single-source' : N === 0 ? 'no-source' : 'two-sources');
  const keys = Object.keys(pairs);
  for (const k of declared) if (!pairs[k]) throw new Error(`solveHat: ${k} is declared and is no pair of ${names.join(', ')}`);
  if (keys.some((k) => !finite(pairs[k].variance))) return refuse('too-few-windows');
  const used = keys.filter((k) => !declared.includes(k)),
    idx = Object.fromEntries(names.map((s, i) => [s, i])),
    A = names.map(() => new Array(N).fill(0)),
    y = new Array(N).fill(0);
  for (const k of used) {
    const i = idx[pairs[k].a],
      j = idx[pairs[k].b],
      v = pairs[k].variance;
    A[i][i] += 1;
    A[j][j] += 1;
    A[i][j] += 1;
    A[j][i] += 1;
    y[i] += v;
    y[j] += v;
  }
  const s = used.length >= N ? solveLinear(A, y) : null;
  if (!s) return refuse('not-identifiable');
  const scale = used.reduce((t, k) => t + pairs[k].variance, 0) / used.length,
    variance = {},
    covariance = {},
    negative = [];
  names.forEach((name, i) => {
    if (s[i] < -EPS * scale) negative.push(name);
    variance[name] = s[i] < -EPS * scale ? null : Math.max(s[i], 0);
  });
  for (const k of declared) covariance[k] = (s[idx[pairs[k].a]] + s[idx[pairs[k].b]] - pairs[k].variance) / 2;
  /* With spare equations the fit can fail, and that failure is a finding: some pair that nobody
     declared shares an error. With no spare equation the fit is exact and says nothing. */
  const spare = used.length - N,
    rss = used.reduce((t, k) => t + (pairs[k].variance - s[idx[pairs[k].a]] - s[idx[pairs[k].b]]) ** 2, 0);
  /* `raw` keeps the sign of each solution. A contrast of two hats needs it, and a σ never does. */
  const raw = Object.fromEntries(names.map((name, i) => [name, s[i]]));
  return { ok: true, reason: null, variance, raw, covariance, negative, spare, misfit: spare > 0 && scale > 0 ? Math.sqrt(rss / used.length) / scale : null };
}

export const seeded = (a) => () => {
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/**
 * The hat over one set of windows, with a block bootstrap over time. Neighbouring windows share their
 * physiology and their motion, so a resample of single windows would give an interval that is too narrow.
 */
export function cornerHat(values, names, { declared = [], minWindows = MIN_WINDOWS, boot = 400, block = 6, seed = 1 } = {}) {
  const windows = commonWindows(values, names);
  const base = { names, declared, n: windows.length };
  if (names.length < 3) return { ...base, ...solveHat({}, names, []), pairs: {}, interval: {} };
  if (windows.length < minWindows) return { ...base, ok: false, reason: 'too-few-windows', pairs: {}, variance: {}, covariance: {}, negative: [], misfit: null, spare: null, interval: {} };
  const pairs = pairDifferences(values, names, windows),
    hat = solveHat(pairs, names, declared),
    interval = {};
  if (hat.ok && boot > 0) {
    const rnd = seeded(seed),
      draws = Object.fromEntries(names.map((s) => [s, []])),
      blocks = Math.ceil(windows.length / block);
    for (let b = 0; b < boot; b++) {
      const pick = [];
      for (let k = 0; k < blocks; k++) {
        const at = Math.floor(rnd() * windows.length);
        for (let i = 0; i < block && pick.length < windows.length; i++) pick.push(windows[(at + i) % windows.length]);
      }
      const h = solveHat(pairDifferences(values, names, pick), names, declared);
      /* A draw with a negative variance counts at zero. To drop it would move the low end up. */
      if (h.ok) for (const s of names) draws[s].push(h.variance[s] === null ? 0 : Math.sqrt(h.variance[s]));
    }
    for (const s of names) {
      const d = draws[s].sort((x, y) => x - y);
      interval[s] = d.length ? [d[Math.floor(0.025 * d.length)], d[Math.min(d.length - 1, Math.ceil(0.975 * d.length) - 1)]] : null;
    }
  }
  return { ...base, pairs, ...hat, interval };
}

/** Generalised least-squares weights for one set of sources. Null when the matrix is not usable. */
export function glsWeights(hat, names) {
  const C = names.map((a) => names.map((b) => (a === b ? hat.variance[a] : (hat.covariance[pairKey(a, b)] ?? 0))));
  if (C.some((r, i) => !finite(r[i]) || !(r[i] > 0))) return null;
  const x = solveLinear(
      C,
      names.map(() => 1)
    ),
    sum = x ? x.reduce((s, v) => s + v, 0) : null;
  if (!x || !(sum > 0)) return null;
  return { weights: Object.fromEntries(names.map((s, i) => [s, x[i] / sum])), sigma: Math.sqrt(1 / sum) };
}

/**
 * One value per window. `reference` is the source whose scale the result takes: the bias of every other
 * source against it is removed first.
 */
export function combine(values, hat, reference, { alpha = FAMILY_ALPHA } = {}) {
  const names = hat.names,
    n = values[names[0]].length,
    nul = (reason, extra = {}) => ({ value: null, sigma: null, reason, sources: [], ...extra });
  if (!names.includes(reference)) throw new Error(`combine: the reference ${reference} is not a source`);
  if (!hat.ok) return Array.from({ length: n }, () => nul(hat.reason));
  /* A negative variance says that the source errs less than this many windows can resolve, so it is often
     the BEST one. A combination without it would look complete and be worse than that source alone. */
  if (hat.negative.length) return Array.from({ length: n }, () => nul('negative-variance', { pair: null, without: hat.negative }));
  const bias = {},
    z = normalQuantile(1 - alpha / 2 / Object.keys(hat.pairs).length),
    usable = names.filter((s) => hat.variance[s] > 0);
  for (const s of names) {
    if (s === reference) bias[s] = 0;
    else {
      const p = hat.pairs[pairKey(s, reference)];
      bias[s] = p.a === s ? p.bias : -p.bias;
    }
  }
  return Array.from({ length: n }, (_, w) => {
    const here = usable.filter((s) => finite(values[s][w]));
    if (!here.length) return nul(names.some((s) => finite(values[s][w])) ? 'no-weighted-source' : 'no-source');
    for (let i = 0; i < here.length; i++)
      for (let j = i + 1; j < here.length; j++) {
        const p = hat.pairs[pairKey(here[i], here[j])],
          d = values[p.a][w] - values[p.b][w] - p.bias;
        if (Math.abs(d) > z * Math.sqrt(p.variance)) return nul('sources-disagree', { pair: pairKey(here[i], here[j]) });
      }
    const g = glsWeights(hat, here);
    if (!g) return nul('covariance-not-usable');
    return { value: here.reduce((t, s) => t + g.weights[s] * (values[s][w] - bias[s]), 0), sigma: g.sigma, reason: null, sources: here };
  });
}

/** The lag of b behind a, in steps, from the correlation of their changes. Null when too few pairs exist. */
export function pairLag(a, b, reach, minPairs = 120) {
  const da = diff(a),
    db = diff(b);
  let best = null;
  for (let k = -reach; k <= reach; k++) {
    let n = 0,
      sx = 0,
      sy = 0,
      sxx = 0,
      syy = 0,
      sxy = 0;
    for (let i = Math.max(0, -k); i < da.length && i + k < db.length; i++) {
      const x = da[i],
        y = db[i + k];
      if (!finite(x) || !finite(y)) continue;
      n++;
      sx += x;
      sy += y;
      sxx += x * x;
      syy += y * y;
      sxy += x * y;
    }
    if (n < minPairs) continue;
    const den = Math.sqrt((sxx - (sx * sx) / n) * (syy - (sy * sy) / n)),
      r = den > 0 ? (sxy - (sx * sy) / n) / den : null;
    if (r !== null && (!best || r > best.r)) best = { lag: k, r, n };
  }
  return best;
}
const diff = (x) => {
  const o = new Array(Math.max(0, x.length - 1));
  for (let i = 1; i < x.length; i++) o[i - 1] = finite(x[i]) && finite(x[i - 1]) ? x[i] - x[i - 1] : null;
  return o;
};

/**
 * The Allan variance of each pair difference at an averaging length of `m` windows. Only a stretch of 2m
 * whole windows counts, so a gap is never averaged across. It feeds `solveHat` in place of the plain variance.
 */
export function allanPairs(values, names, m) {
  const whole = new Set(commonWindows(values, names)),
    last = names.length ? values[names[0]].length : 0,
    starts = [];
  for (let i = 0, run = 0; i < last; i++) {
    run = whole.has(i) ? run + 1 : 0;
    if (run >= 2 * m) starts.push(i - 2 * m + 1);
  }
  const pairs = {};
  for (let i = 0; i < names.length; i++)
    for (let j = i + 1; j < names.length; j++) {
      let sum = 0;
      for (const s of starts) {
        let d = 0;
        for (let k = 0; k < 2 * m; k++) d += ((k < m ? -1 : 1) * (values[names[i]][s + k] - values[names[j]][s + k])) / m;
        sum += d * d;
      }
      pairs[pairKey(names[i], names[j])] = { a: names[i], b: names[j], n: starts.length, variance: starts.length >= MIN_WINDOWS ? sum / (2 * starts.length) : null };
    }
  return { pairs, n: starts.length };
}

/**
 * The pair variances of many nights as one set. Each night keeps its own bias, so only the spread about it
 * is pooled, and each night counts by its degrees of freedom. One night holds about 50 whole windows, and
 * over so few the best source often reads a negative variance and loses its weight.
 * @param {Array<Record<string, {a: string, b: string, n: number, variance: number|null}>>} nights
 */
export function poolPairs(nights) {
  const out = {};
  for (const pairs of nights)
    for (const [k, p] of Object.entries(pairs)) {
      if (!finite(p.variance) || p.n < 2) continue;
      const o = out[k] || { a: p.a, b: p.b, n: 0, df: 0, sum: 0, nights: 0 };
      o.n += p.n;
      o.df += p.n - 1;
      o.sum += (p.n - 1) * p.variance;
      o.nights++;
      out[k] = o;
    }
  return Object.fromEntries(Object.entries(out).map(([k, o]) => [k, { a: o.a, b: o.b, n: o.n, nights: o.nights, variance: o.sum / o.df }]));
}

/**
 * The limits of each error when the sources beside the corner share a cause, so that no σ exists.
 *
 * Let the corner err with variance c, two others with a and b, and let the shared part be g ≥ 0. The corner
 * shares nothing with them. Then V_ca = c + a and V_cb = c + b, so a pair with the corner is an UPPER limit
 * for both of its members. The plain three-corner solve reads c + g, a - g and b - g: an upper limit for the
 * corner and a lower one for each other source. A lower limit that reads negative says nothing, so it is null.
 * @returns {Record<string, {lower: number|null, upper: number|null}>} standard deviations
 */
export function cornerLimits(pairs, names, corner) {
  const others = names.filter((s) => s !== corner);
  if (others.length !== 2 || !names.includes(corner)) throw new Error('cornerLimits: one corner and two others, got ' + names.join(', '));
  const [a, b] = others,
    v = (x, y) => (pairs[pairKey(x, y)] ? pairs[pairKey(x, y)].variance : null),
    ca = v(corner, a),
    cb = v(corner, b),
    ab = v(a, b),
    root = (x) => (finite(x) && x >= 0 ? Math.sqrt(x) : null),
    all = [ca, cb, ab].every(finite),
    plain = (x, y, z) => (all ? (x + y - z) / 2 : null);
  return {
    [corner]: { lower: null, upper: all ? root(Math.min(plain(ca, cb, ab), ca, cb)) : null },
    [a]: { lower: root(plain(ca, ab, cb)), upper: root(ca) },
    [b]: { lower: root(plain(cb, ab, ca)), upper: root(cb) }
  };
}

/** The share of fair coins that give at least `wins` heads in `n` throws. */
export function signTestUpper(wins, n) {
  if (!(n > 0)) return null;
  let term = 0.5 ** n,
    sum = 0;
  for (let k = 0; k <= n; k++) {
    if (k >= wins) sum += term;
    term *= (n - k) / (k + 1);
  }
  return Math.min(1, sum);
}

/* ── planted cases: each one has a known answer ────────────────────────────────────────────────── */
const gaussian = (rnd) => () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
/** A rate that wanders, read by sources with stated errors. `shared` adds one common error to two of them. */
export function plant(sigmas, { n = 4000, seed = 7, shared = null, bias = {} } = {}) {
  const g = gaussian(seeded(seed)),
    out = Object.fromEntries(Object.keys(sigmas).map((s) => [s, new Array(n)]));
  let truth = 60;
  for (let i = 0; i < n; i++) {
    truth += 0.5 * g();
    const common = shared ? shared.sigma * g() : 0;
    for (const s of Object.keys(sigmas)) out[s][i] = truth + (Object.hasOwn(bias, s) ? bias[s] : 0) + sigmas[s] * g() + (shared && shared.of.includes(s) ? common : 0);
  }
  return out;
}

export function selftestCore(ok) {
  const near = (x, y, share) => finite(x) && Math.abs(x - y) <= share * Math.abs(y),
    sg = (h, s) => Math.sqrt(h.variance[s]);

  const p3 = plant({ a: 1, b: 2, c: 3 }, { bias: { b: 5 } }),
    h3 = cornerHat(p3, ['a', 'b', 'c'], { boot: 0 });
  ok('three corners give back three planted errors', h3.ok && near(sg(h3, 'a'), 1, 0.1) && near(sg(h3, 'b'), 2, 0.1) && near(sg(h3, 'c'), 3, 0.1), h3.variance);
  ok('three corners leave no spare equation, so no misfit is stated', h3.spare === 0 && h3.misfit === null);
  ok('a planted bias is read by the pair and moves no error', near(Math.abs(h3.pairs['a|b'].bias), 5, 0.05), h3.pairs['a|b']);

  const pl = cornerHat(plant({ a: 1, b: 1.5, c: 2 }, { shared: { of: ['b', 'c'], sigma: 1 } }), ['a', 'b', 'c'], { boot: 0, declared: ['b|c'] }),
    lim = cornerLimits(pl.pairs, ['a', 'b', 'c'], 'a'),
    holds = (l, x) => l.lower < x && x < l.upper;
  ok('with a shared error the limits hold each planted error and no σ exists', !pl.ok && lim.a.upper > 1 && lim.a.lower === null && holds(lim.b, Math.sqrt(3.25)) && holds(lim.c, Math.sqrt(5)), lim);
  ok('the corner limit reads its own error and the shared part', near(lim.a.upper, Math.SQRT2, 0.06), lim.a);
  const far = cornerLimits({ 'a|b': { variance: 1 }, 'a|c': { variance: 9 }, 'b|c': { variance: 1 } }, ['a', 'b', 'c'], 'a');
  ok('a lower limit that reads negative says nothing', far.b.lower === null && far.b.upper === 1 && far.a.upper === 1, far);
  ok('a pair that nobody measured gives no limit', cornerLimits({ 'a|b': { variance: 1 } }, ['a', 'b', 'c'], 'a').c.upper === null);

  const p4 = plant({ a: 1, b: 1, c: 2, d: 2 }, { shared: { of: ['a', 'b'], sigma: 2 } }),
    blind = cornerHat(p4, ['a', 'b', 'c', 'd'], { boot: 0 }),
    told = cornerHat(p4, ['a', 'b', 'c', 'd'], { boot: 0, declared: ['a|b'] });
  ok('an undeclared shared error makes both sources look better than they are', sg(blind, 'a') < 1.9 && sg(told, 'a') > 2.0, [sg(blind, 'a'), sg(told, 'a')]);
  ok('the declared pair gives back the whole error and the shared part', near(sg(told, 'a'), Math.sqrt(5), 0.08) && near(told.covariance['a|b'], 4, 0.12), told.covariance);
  ok('the misfit is larger when the shared error is not declared', blind.misfit > 3 * (told.misfit ?? 0), [blind.misfit, told.misfit]);

  ok('one source has no error of its own to state', solveHat({}, ['a'], []).reason === 'single-source');
  ok('two sources are refused by name', cornerHat(plant({ a: 1, b: 1 }), ['a', 'b']).reason === 'two-sources');
  ok('three sources with a declared pair cannot be solved', cornerHat(p3, ['a', 'b', 'c'], { boot: 0, declared: ['a|b'] }).reason === 'not-identifiable');
  ok('a short night is refused by name', cornerHat(plant({ a: 1, b: 1, c: 1 }, { n: MIN_WINDOWS - 1 }), ['a', 'b', 'c']).reason === 'too-few-windows');
  const neg = solveHat({ 'a|b': { a: 'a', b: 'b', variance: 1 }, 'a|c': { a: 'a', b: 'c', variance: 1 }, 'b|c': { a: 'b', b: 'c', variance: 9 } }, ['a', 'b', 'c']);
  ok('a negative variance reads null and is named', neg.variance.a === null && neg.negative.join() === 'a' && neg.variance.b > 0, neg);

  const noBest = combine({ a: [60], b: [61], c: [64] }, { ...neg, names: ['a', 'b', 'c'], pairs: {} }, 'a');
  ok('a night that cannot resolve its best source gives no combined value', noBest[0].value === null && noBest[0].reason === 'negative-variance', noBest);

  const hi = cornerHat(plant({ a: 1, b: 2, c: 3 }, { n: 96, seed: 11 }), ['a', 'b', 'c'], { boot: 200 });
  ok('the interval of one night holds its own estimate', hi.interval.c && hi.interval.c[0] <= sg(hi, 'c') && sg(hi, 'c') <= hi.interval.c[1], hi.interval);

  const w = glsWeights(h3, ['a', 'b', 'c']);
  ok('the weights follow the inverse variance and sum to 1', near(w.weights.a / w.weights.b, 4, 0.25) && Math.abs(w.weights.a + w.weights.b + w.weights.c - 1) < 1e-9, w);
  const c3 = combine(p3, h3, 'a'),
    held = c3.filter((x) => x.value !== null);
  ok('the stated error of the combination is below each source', held[0].sigma < sg(h3, 'a'), held[0]);
  ok('about 5 % of correct windows reach the joint limit', 1 - held.length / c3.length > 0.02 && 1 - held.length / c3.length < 0.07, held.length / c3.length);
  const hole = { a: [...p3.a], b: [...p3.b], c: [...p3.c] };
  hole.a[0] = hole.b[0] = hole.c[0] = null;
  hole.b[1] = null;
  hole.c[2] = p3.c[2] + 60;
  const ch = combine(hole, h3, 'a');
  ok('a window with no source reads null, no-source', ch[0].value === null && ch[0].reason === 'no-source', ch[0]);
  ok('a window with two sources is combined from two', ch[1].value === null || ch[1].sources.join() === 'a,c', ch[1]);
  ok('a source far from the others gives null and the pair', ch[2].value === null && ch[2].reason === 'sources-disagree' && /c/.test(ch[2].pair), ch[2]);

  const al = solveHat(allanPairs(p3, ['a', 'b', 'c'], 4).pairs, ['a', 'b', 'c']);
  ok('white error falls by two over an average of four windows', near(Math.sqrt(al.variance.c), 1.5, 0.12), al.variance);
  const gaps = { a: p3.a.slice(0, 60), b: p3.b.slice(0, 60), c: p3.c.slice(0, 60) };
  gaps.a[30] = null;
  ok('an average never crosses a gap', allanPairs(gaps, ['a', 'b', 'c'], 8).n === 15 + 14, allanPairs(gaps, ['a', 'b', 'c'], 8).n);

  const parts = [0, 1, 2, 3].map((i) => {
      const cut = Object.fromEntries(['a', 'b', 'c'].map((k) => [k, p3[k].slice(i * 1000, (i + 1) * 1000).map((x) => x + (k === 'b' ? 10 * i : 0))]));
      return pairDifferences(cut, ['a', 'b', 'c'], commonWindows(cut, ['a', 'b', 'c']));
    }),
    pooled = solveHat(poolPairs(parts), ['a', 'b', 'c']);
  ok('a bias that changes between nights does not enter the pooled error', near(Math.sqrt(pooled.variance.b), 2, 0.1), pooled.variance);

  const lag = pairLag(p3.a, [...p3.a.slice(3), null, null, null], 10);
  ok('a series that leads by three steps reads -3', lag && lag.lag === -3 && lag.r > 0.99, lag);
  ok('the sign test of 10 of 10 is 1/1024', Math.abs(signTestUpper(10, 10) - 1 / 1024) < 1e-12 && Math.abs(signTestUpper(0, 10) - 1) < 1e-12);
}
