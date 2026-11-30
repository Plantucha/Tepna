/*
 * fused-night-ui.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ONE LOOK FOR THE FUSED NIGHT PAGES (owner, 2026-11-29: "Introduce 4th corner ... unify look of all
 * fused html pages make it chart and graph rich, reorganize space without dead blank space").
 *
 * `sensor-trio-night.html`, `PAT Feasibility.html` and `PAT Classic vs Fused.html` each solve an
 * N-cornered hat with the same kernel (`AnalysisStats.nCornerHat`), and each drew it its own way: a
 * table on the trio page, a stack of eighteen number tiles on PAT Feasibility, and nothing at all on
 * the fused page. This module draws that one result shape the same way on all three, as SVG:
 *
 *   nCornerPanel(box, hat, opts)   σ̂ per corner + pair-variance heatmap + sub-hat spread + residual
 *   sigmaBars(box, rows, opts)     horizontal σ bars with CI whiskers, one row per corner, n series
 *   pairHeatmap(box, hat, opts)    the N×N pairwise variance matrix, σ̂² on the diagonal
 *   subHatSpread(box, hat, opts)   each corner's σ̂ in every triple that holds it, beside the N-corner σ̂
 *   residualBars(box, hat, opts)   the signed fit residual per pair
 *
 * §∅: a corner the solver did not solve is drawn as its reason in words, never as a zero-length bar;
 * an absent pair is a hatched cell marked "absent", never a 0. No value is invented to fill a gap.
 * Every label is a text node (createElementNS + textContent), so no file-derived string reaches markup.
 * The site palette is the trio page's (`sensor-trio-night.js` DEV), so a corner keeps one colour on
 * every fused page.
 */
(function (root) {
  'use strict';
  var SVGNS = 'http://www.w3.org/2000/svg';
  var SITE = {
    chest: { label: 'chest', device: 'Polar H10', col: '#3DE0D0' },
    ankle: { label: 'ankle', device: 'Verity Sense', col: '#B98AFF' },
    finger: { label: 'finger', device: 'O2Ring', col: '#FFB84D' },
    forehead: { label: 'forehead', device: 'Muse S', col: '#7FD8FF' }
  };
  // the trio page keys its corners by device; the PAT pages by site. One palette serves both.
  var ALIAS = { h10: 'chest', verity: 'ankle', o2: 'finger', ring: 'finger', muse: 'forehead' };
  function site(k) {
    return SITE[k] || SITE[ALIAS[k]] || { label: String(k), device: '', col: '#9FB0C3' };
  }
  function fin(x) {
    return typeof x === 'number' && isFinite(x);
  }
  function fmt(x, d) {
    return fin(x) ? x.toFixed(d == null ? 1 : d) : '—';
  }
  function sv(tag, attrs, text) {
    var e = document.createElementNS(SVGNS, tag);
    if (attrs) for (var k in attrs) if (attrs[k] != null) e.setAttribute(k, String(attrs[k]));
    if (text != null) e.textContent = String(text);
    return e;
  }
  function svgRoot(W, H, label) {
    // max-width: a chart grows to 1.3× its drawn size and no further, so a wide card never blows its labels up
    return sv('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'fn-chart', role: 'img', 'aria-label': label, preserveAspectRatio: 'xMinYMin meet', style: 'max-width:' + Math.round(W * 1.3) + 'px' });
  }
  function clear(box) {
    while (box.firstChild) box.removeChild(box.firstChild);
    return box;
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = String(text);
    return e;
  }
  // a "nice" axis top: the smallest 1/2/2.5/5 × 10^k at or above x
  function niceTop(x) {
    if (!(x > 0)) return 1;
    var p = Math.pow(10, Math.floor(Math.log10(x))),
      m = [1, 2, 2.5, 5, 10];
    for (var i = 0; i < m.length; i++) if (m[i] * p >= x) return m[i] * p;
    return 10 * p;
  }
  function pairVal(pair, a, b) {
    if (!pair) return null;
    var v = pair[a + '|' + b];
    if (v == null) v = pair[b + '|' + a];
    return fin(v) ? v : null;
  }

  /* rows: [{ k, label?, sub?, values: [{ sigma, lo, hi, note }] }]  — one entry per series.
     opts: { series: [{ label, col? }], unit, title } */
  function sigmaBars(box, rows, opts) {
    opts = opts || {};
    var series = opts.series || [{ label: 'σ̂' }],
      nS = series.length,
      unit = opts.unit || '';
    var top = 0;
    rows.forEach(function (r) {
      (r.values || []).forEach(function (v) {
        if (v && fin(v.hi)) top = Math.max(top, v.hi);
        if (v && fin(v.sigma)) top = Math.max(top, v.sigma);
      });
    });
    top = niceTop(top);
    var L = 128,
      R = 64,
      T = 18,
      rowH = 18 + nS * 18,
      W = 520,
      H = T + rows.length * rowH + 26;
    var svg = svgRoot(W, H, (opts.title || 'σ̂ per corner') + (unit ? ' (' + unit + ')' : ''));
    var x = function (v) {
      return L + ((W - L - R) * v) / top;
    };
    for (var g = 0; g <= 4; g++) {
      var gv = (top * g) / 4;
      svg.appendChild(sv('line', { x1: x(gv), x2: x(gv), y1: T - 6, y2: H - 22, class: 'fn-grid' }));
      svg.appendChild(sv('text', { x: x(gv), y: H - 8, 'text-anchor': 'middle', class: 'fn-tick' }, fmt(gv, gv < 10 ? 1 : 0)));
    }
    if (unit) svg.appendChild(sv('text', { x: W - R + 8, y: H - 8, class: 'fn-tick' }, unit));
    rows.forEach(function (r, i) {
      var y0 = T + i * rowH,
        s = site(r.k);
      svg.appendChild(sv('rect', { x: 4, y: y0 + 3, width: 4, height: rowH - 10, rx: 2, fill: s.col }));
      svg.appendChild(sv('text', { x: 14, y: y0 + 14, class: 'fn-lab' }, r.label || s.label));
      if (r.sub || s.device) svg.appendChild(sv('text', { x: 14, y: y0 + 27, class: 'fn-sub' }, r.sub || s.device));
      (r.values || []).forEach(function (v, j) {
        var yy = y0 + 4 + j * 16,
          col = series[j].col || s.col,
          op = series[j].col ? 0.85 : 1 - j * 0.35;
        if (!v || !fin(v.sigma)) {
          svg.appendChild(sv('text', { x: L + 4, y: yy + 10, class: 'fn-note' }, (nS > 1 ? series[j].label + ' · ' : '') + ((v && v.note) || 'not solved')));
          return;
        }
        svg.appendChild(sv('rect', { x: L, y: yy, width: Math.max(1.5, x(v.sigma) - L), height: 12, rx: 3, fill: col, 'fill-opacity': op }));
        if (fin(v.lo) && fin(v.hi)) {
          svg.appendChild(sv('line', { x1: x(v.lo), x2: x(v.hi), y1: yy + 6, y2: yy + 6, class: 'fn-ci' }));
          svg.appendChild(sv('line', { x1: x(v.lo), x2: x(v.lo), y1: yy + 2, y2: yy + 10, class: 'fn-ci' }));
          svg.appendChild(sv('line', { x1: x(v.hi), x2: x(v.hi), y1: yy + 2, y2: yy + 10, class: 'fn-ci' }));
        }
        var tx = Math.max(x(v.sigma), fin(v.hi) ? x(v.hi) : 0) + 6;
        svg.appendChild(sv('text', { x: tx, y: yy + 10, class: 'fn-val' }, fmt(v.sigma) + (nS > 1 ? ' ' + series[j].label : '')));
      });
    });
    box.appendChild(svg);
    return svg;
  }

  // the N×N pairwise variance matrix; σ̂² on the diagonal, an absent pair hatched and named
  function pairHeatmap(box, hat, opts) {
    opts = opts || {};
    var names = (hat && hat.names) || [],
      N = names.length,
      unit = opts.unit || '';
    var vals = [];
    names.forEach(function (a) {
      names.forEach(function (b) {
        if (a !== b) {
          var v = pairVal(hat.pair, a, b);
          if (v != null) vals.push(v);
        }
      });
    });
    var vmax = vals.length ? Math.max.apply(null, vals) : 1;
    var C = 64,
      L = 86,
      T = 40,
      W = L + N * C + 8,
      H = T + N * C + 8;
    var svg = svgRoot(W, H, 'pairwise variance of the differences' + (unit ? ' (' + unit + ')' : ''));
    var defs = sv('defs');
    var pat = sv('pattern', { id: 'fnHatch', width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' });
    pat.appendChild(sv('line', { x1: 0, y1: 0, x2: 0, y2: 6, stroke: '#6E7F94', 'stroke-width': 1 }));
    defs.appendChild(pat);
    svg.appendChild(defs);
    names.forEach(function (k, i) {
      var s = site(k);
      svg.appendChild(sv('text', { x: L + i * C + C / 2, y: T - 10, 'text-anchor': 'middle', class: 'fn-lab', fill: s.col }, s.label));
      svg.appendChild(sv('text', { x: L - 8, y: T + i * C + C / 2 + 4, 'text-anchor': 'end', class: 'fn-lab', fill: s.col }, s.label));
    });
    names.forEach(function (a, i) {
      names.forEach(function (b, j) {
        var x0 = L + j * C,
          y0 = T + i * C;
        if (a === b) {
          var vv = hat.variance ? hat.variance[a] : null;
          svg.appendChild(sv('rect', { x: x0 + 1, y: y0 + 1, width: C - 2, height: C - 2, rx: 4, class: 'fn-diag' }));
          svg.appendChild(sv('text', { x: x0 + C / 2, y: y0 + C / 2 - 2, 'text-anchor': 'middle', class: 'fn-sub' }, 'σ̂²'));
          svg.appendChild(sv('text', { x: x0 + C / 2, y: y0 + C / 2 + 12, 'text-anchor': 'middle', class: fin(vv) && vv < 0 ? 'fn-neg' : 'fn-val' }, fin(vv) ? fmt(vv) : '—'));
          return;
        }
        var v = pairVal(hat.pair, a, b);
        if (v == null) {
          svg.appendChild(sv('rect', { x: x0 + 1, y: y0 + 1, width: C - 2, height: C - 2, rx: 4, fill: 'url(#fnHatch)', class: 'fn-absent' }));
          svg.appendChild(sv('text', { x: x0 + C / 2, y: y0 + C / 2 + 4, 'text-anchor': 'middle', class: 'fn-note' }, 'absent'));
          return;
        }
        var a01 = 0.12 + 0.78 * Math.min(1, Math.max(0, v / vmax));
        svg.appendChild(sv('rect', { x: x0 + 1, y: y0 + 1, width: C - 2, height: C - 2, rx: 4, fill: '#4F9DFF', 'fill-opacity': a01.toFixed(2) }));
        svg.appendChild(sv('text', { x: x0 + C / 2, y: y0 + C / 2 + 4, 'text-anchor': 'middle', class: 'fn-val' }, fmt(v)));
      });
    });
    box.appendChild(svg);
    return svg;
  }

  // every corner's σ̂ in each triple that holds it (hollow), beside the N-corner σ̂ (filled)
  function subHatSpread(box, hat, opts) {
    opts = opts || {};
    var names = (hat && hat.names) || [],
      subs = (hat && Array.isArray(hat.subHats) && hat.subHats) || [],
      unit = opts.unit || '';
    var top = 0;
    names.forEach(function (k) {
      if (hat.sigma && fin(hat.sigma[k])) top = Math.max(top, hat.sigma[k]);
    });
    subs.forEach(function (sh) {
      (sh.names || []).forEach(function (k) {
        if (sh.sigma && fin(sh.sigma[k])) top = Math.max(top, sh.sigma[k]);
      });
    });
    top = niceTop(top);
    var L = 96,
      R = 24,
      T = 14,
      rowH = 34,
      W = 520,
      H = T + names.length * rowH + 40;
    var svg = svgRoot(W, H, 'each corner σ̂ in every three-corner sub-hat' + (unit ? ' (' + unit + ')' : ''));
    var x = function (v) {
      return L + ((W - L - R) * v) / top;
    };
    for (var g = 0; g <= 4; g++) {
      var gv = (top * g) / 4;
      svg.appendChild(sv('line', { x1: x(gv), x2: x(gv), y1: T - 4, y2: H - 36, class: 'fn-grid' }));
      svg.appendChild(sv('text', { x: x(gv), y: H - 22, 'text-anchor': 'middle', class: 'fn-tick' }, fmt(gv, gv < 10 ? 1 : 0)));
    }
    names.forEach(function (k, i) {
      var s = site(k),
        yc = T + i * rowH + rowH / 2,
        dropped = [];
      svg.appendChild(sv('text', { x: 8, y: yc + 4, class: 'fn-lab', fill: s.col }, s.label));
      svg.appendChild(sv('line', { x1: L, x2: W - R, y1: yc, y2: yc, class: 'fn-row' }));
      subs.forEach(function (sh) {
        if (!sh || (sh.names || []).indexOf(k) < 0) return;
        var v = sh.sigma ? sh.sigma[k] : null;
        if (!fin(v)) {
          dropped.push((sh.cornerReason && sh.cornerReason[k]) || 'not solved');
          return;
        }
        var c = sv('circle', { cx: x(v), cy: yc, r: 5, fill: 'none', stroke: s.col, 'stroke-width': 1.6 });
        c.appendChild(
          sv(
            'title',
            null,
            (sh.names || [])
              .map(function (n) {
                return site(n).label;
              })
              .join(' · ') +
              ': ' +
              fmt(v, 2)
          )
        );
        svg.appendChild(c);
      });
      var full = hat.sigma ? hat.sigma[k] : null;
      if (fin(full)) svg.appendChild(sv('path', { d: 'M' + x(full) + ' ' + (yc - 7) + ' l7 7 l-7 7 l-7 -7 z', fill: s.col }));
      if (dropped.length)
        svg.appendChild(sv('text', { x: W - R, y: yc - 6, 'text-anchor': 'end', class: 'fn-note' }, dropped.length + ' triple' + (dropped.length > 1 ? 's' : '') + ' refused: ' + dropped[0]));
    });
    svg.appendChild(sv('path', { d: 'M' + (L + 4) + ' ' + (H - 9) + ' l5 5 l-5 5 l-5 -5 z', fill: '#9FB0C3', transform: 'translate(0,-5)' }));
    svg.appendChild(sv('text', { x: L + 14, y: H - 5, class: 'fn-sub' }, names.length + '-corner σ̂'));
    svg.appendChild(sv('circle', { cx: L + 120, cy: H - 9, r: 4.5, fill: 'none', stroke: '#9FB0C3', 'stroke-width': 1.6 }));
    svg.appendChild(sv('text', { x: L + 130, y: H - 5, class: 'fn-sub' }, 'the same corner in each three-corner sub-hat' + (unit ? ' · ' + unit : '')));
    box.appendChild(svg);
    return svg;
  }

  // the signed residual per pair: measured pair variance minus the one the fitted corners predict
  /* THE RESIDUAL HAS ONLY N(N−1)/2 − N FREE VALUES. At four corners that is 2, not 6: least squares
     leaves each corner's three residuals summing to zero, and the only vectors that do so give the two
     pairs that share no corner the same value, with the three values summing to zero. Six bars drew
     each number twice, and the repeat read as a fault (owner, 2026-11-29). So at four corners with all
     six pairs the chart draws one row per pair of disjoint pairs. A night where the two disjoint pairs
     disagree past float noise is not the shape this algebra produces, and keeps the six rows. */
  function residualRows(per, keys) {
    var six =
        keys.length === 6
          ? keys.map(function (k) {
              return k.split('|');
            })
          : null,
      names = [];
    if (six)
      six.forEach(function (ab) {
        ab.forEach(function (n) {
          if (names.indexOf(n) < 0) names.push(n);
        });
      });
    if (six && names.length === 4) {
      var used = {},
        out = [],
        tol = 0;
      keys.forEach(function (k) {
        tol = Math.max(tol, Math.abs(per[k]));
      });
      tol = Math.max(1e-9, tol * 1e-6);
      for (var i = 0; i < 6; i++) {
        if (used[i]) continue;
        for (var j = i + 1; j < 6; j++) {
          if (used[j] || six[j].indexOf(six[i][0]) >= 0 || six[j].indexOf(six[i][1]) >= 0) continue;
          if (Math.abs(per[keys[i]] - per[keys[j]]) > tol) return plain();
          used[i] = used[j] = true;
          out.push({ keys: [keys[i], keys[j]], v: (per[keys[i]] + per[keys[j]]) / 2 });
          break;
        }
      }
      if (out.length === 3) {
        out.matched = true;
        return out;
      }
    }
    return plain();
    function plain() {
      return keys.map(function (k) {
        return { keys: [k], v: per[k] };
      });
    }
  }
  function residualBars(box, hat, opts) {
    opts = opts || {};
    var R0 = hat && hat.residual,
      per = (R0 && R0.perPair) || {},
      keys = Object.keys(per).filter(function (k) {
        return fin(per[k]);
      });
    if (!keys.length) {
      box.appendChild(el('p', 'fn-empty', '∅ No residual — the solve had no over-determined pair set, so the fit was never tested.'));
      return null;
    }
    var rows = residualRows(per, keys);
    var m = 0;
    rows.forEach(function (r) {
      m = Math.max(m, Math.abs(r.v));
    });
    m = niceTop(m);
    // a matched row names two pairs, so its label column is wider; the bar area keeps its 310 px
    var L = rows.matched ? 270 : 150,
      R = 60,
      T = 8,
      rowH = 22,
      W = L + 370,
      H = T + rows.length * rowH + 22;
    var svg = svgRoot(W, H, 'fit residual per pair');
    var mid = L + (W - L - R) / 2,
      sc = (W - L - R) / 2 / m;
    svg.appendChild(sv('line', { x1: mid, x2: mid, y1: T - 4, y2: H - 18, class: 'fn-axis' }));
    svg.appendChild(sv('text', { x: L, y: H - 4, class: 'fn-tick' }, '−' + fmt(m, m < 10 ? 1 : 0)));
    svg.appendChild(sv('text', { x: W - R, y: H - 4, 'text-anchor': 'end', class: 'fn-tick' }, '+' + fmt(m, m < 10 ? 1 : 0) + (R0.unit ? ' ' + R0.unit : '')));
    rows.forEach(function (r, i) {
      var v = r.v,
        y0 = T + i * rowH;
      svg.appendChild(
        sv(
          'text',
          { x: L - 8, y: y0 + 11, 'text-anchor': 'end', class: 'fn-sub' },
          r.keys
            .map(function (k) {
              return k
                .split('|')
                .map(function (n) {
                  return site(n).label;
                })
                .join(' – ');
            })
            .join(' · ')
        )
      );
      var w = Math.abs(v) * sc;
      // a negative value is labelled right of the zero line: left of its bar it ran into the pair name
      svg.appendChild(sv('rect', { x: v < 0 ? mid - w : mid, y: y0 + 2, width: Math.max(1, w), height: 11, rx: 2, class: v < 0 ? 'fn-resneg' : 'fn-respos' }));
      svg.appendChild(sv('text', { x: v < 0 ? mid + 4 : mid + w + 4, y: y0 + 11, 'text-anchor': 'start', class: 'fn-val' }, fmt(v)));
    });
    box.appendChild(svg);
    // the note is page text, not SVG text, so it wraps inside the card at any width
    if (rows.matched) box.appendChild(el('p', 'fn-empty', 'Four corners: the two pairs that share no corner get the same residual by construction, and the three values sum to zero.'));
    return svg;
  }

  function card(parent, title, cls) {
    var c = el('section', 'fn-card' + (cls ? ' ' + cls : ''));
    if (title) c.appendChild(el('h4', null, title));
    parent.appendChild(c);
    return c;
  }

  /* The whole N-corner result as one grid of four charts. `hat` is `AnalysisStats.nCornerHat`'s
     object; opts: { unit, title, note, badge(node) } — `badge` lets the page attach its own
     MetricRegistry badge to each chart title, so every drawn series carries one. */
  function nCornerPanel(box, hat, opts) {
    opts = opts || {};
    var unit = opts.unit || '',
      grid = el('div', 'fn-grid');
    box.appendChild(grid);
    var names = (hat && hat.names) || [];
    var rows = names.map(function (k) {
      return {
        k: k,
        values: [
          {
            sigma: hat.sigma ? hat.sigma[k] : null,
            note: (hat.cornerReason && hat.cornerReason[k]) || (hat.variance && fin(hat.variance[k]) && hat.variance[k] < 0 ? 'negative variance ' + fmt(hat.variance[k]) : 'not solved')
          }
        ]
      };
    });
    var c1 = card(grid, names.length + '-corner σ̂ per corner');
    if (opts.badge) opts.badge(c1.firstChild, 'sigma');
    sigmaBars(c1, rows, { unit: unit, title: names.length + '-corner σ̂' });
    var c3 = card(grid, 'Each corner in every three-corner sub-hat');
    if (opts.badge) opts.badge(c3.firstChild, 'sub');
    subHatSpread(c3, hat, { unit: unit });
    var c2 = card(grid, 'Pairwise variance of the differences' + (unit ? ' (' + unit + '²)' : ''));
    if (opts.badge) opts.badge(c2.firstChild, 'pair');
    pairHeatmap(c2, hat, { unit: unit });
    var c4 = card(grid, 'Fit residual per pair' + (hat && hat.residual && fin(hat.residual.rms) ? ' · rms ' + fmt(hat.residual.rms) + ' over ' + hat.residual.df + ' df' : ''));
    if (opts.badge) opts.badge(c4.firstChild, 'resid');
    residualBars(c4, hat, { unit: unit });
    return grid;
  }

  var api = {
    SITE: SITE,
    site: site,
    sigmaBars: sigmaBars,
    pairHeatmap: pairHeatmap,
    subHatSpread: subHatSpread,
    residualBars: residualBars,
    residualRows: residualRows,
    nCornerPanel: nCornerPanel,
    card: card,
    clear: clear
  };
  root.FusedNightUI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
