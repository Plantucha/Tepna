/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   integrator-render.js — DOM + inline-SVG rendering. No parsing/fusion math.
   Reads helpers off window.IntegratorDSP. Hand-rolled SVG via template strings
   (mirrors PulseDex lineChartSVG pattern). Plain global script.
   ════════════════════════════════════════════════════════════════════════ */
(function () {
  var D = window.IntegratorDSP;
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  };
  var $ = function (id) {
    return document.getElementById(id);
  };

  /* ── inject the glassy hero stylesheet ────────────────────────────────────
     Idiomatic for this suite (mirrors metric-registry.js injecting BADGE_CSS):
     keeping the hero look in JS leaves Integrator.src.html untouched, so the
     bundle buildHash is unchanged and the committed fusion provenance fixtures
     stay reproducible. Appended after the page <style> → wins on cascade order. */
  (function injectHeroCSS() {
    if (document.getElementById('integrator-hero-css')) return;
    var css = `
#hero{ margin-bottom:22px; }
/* Robustness: the shared .main-content fadeIn (and any from-opacity:0 entrance)
   leaves content invisible if the document timeline is frozen/throttled
   (preview capture, print, PDF export, background tab). Pin the end-state as
   the base so the app is ALWAYS visible; the subtle fade isn't worth a blank
   screen. Scoped to Integrator via this injected sheet — ans-design.css untouched. */
.main-content{ animation:none !important; opacity:1 !important; transform:none !important; }
/* same guard for the staggered card/KPI entrance animations (cardEntrance/fadeIn,
   fill:both) \u2014 they hold opacity:0 when the doc timeline is frozen. Pin opacity
   only (NOT transform) so hover-lift transitions still work. */
#kpiStrip.show, #kpiStrip .kpi, .chart-card, .finding-card, .pair-card, .metric{ animation:none !important; opacity:1 !important; }
.hero-card{ position:relative; overflow:hidden; border-radius:18px; padding:24px 26px;
  background:linear-gradient(135deg, rgba(255,255,255,.07), rgba(255,255,255,.02)),
             linear-gradient(180deg, rgba(28,38,52,.82), rgba(16,22,31,.74));
  border:1px solid rgba(255,255,255,.10);
  -webkit-backdrop-filter:blur(20px) saturate(1.4); backdrop-filter:blur(20px) saturate(1.4);
  box-shadow:0 16px 46px rgba(0,0,0,.40), inset 0 1px 0 rgba(255,255,255,.08); }
body.light .hero-card{ background:linear-gradient(135deg, rgba(255,255,255,.9), rgba(255,255,255,.66));
  border-color:rgba(0,0,0,.06); box-shadow:0 10px 32px rgba(15,23,42,.09), inset 0 1px 0 rgba(255,255,255,.6); }
.hero-card::before{ content:''; position:absolute; top:-48%; right:-8%; width:54%; height:200%;
  border-radius:50%; pointer-events:none;
  background:radial-gradient(circle, rgba(61,224,208,.16), transparent 62%); }
.hero-amber::before{ background:radial-gradient(circle, rgba(255,184,77,.18), transparent 62%); }
.hero-eyebrow{ font-size:11px; text-transform:uppercase; letter-spacing:.11em; font-weight:700;
  color:var(--teal); display:inline-flex; align-items:center; gap:8px; position:relative; z-index:1; }
.hero-amber .hero-eyebrow{ color:var(--amber); }
.hero-h1{ font-size:28px; font-weight:800; letter-spacing:-.025em; margin-top:10px; color:var(--text);
  line-height:1.12; position:relative; z-index:1; }
.hero-sub{ font-size:13.5px; color:var(--text2); line-height:1.65; margin-top:10px; max-width:780px;
  text-wrap:pretty; position:relative; z-index:1; }
.hero-intro::after{ content:''; position:absolute; bottom:-58%; left:0; width:42%; height:180%;
  border-radius:50%; pointer-events:none;
  background:radial-gradient(circle, rgba(88,166,255,.13), transparent 64%); }
.hero-intro-top{ display:flex; justify-content:space-between; align-items:flex-start; gap:24px;
  position:relative; z-index:1; }
.hero-mark{ font-size:62px; line-height:.9; font-family:'IBM Plex Mono',ui-monospace,monospace; font-weight:700;
  background:linear-gradient(135deg, var(--teal), var(--blue) 60%, var(--purple));
  -webkit-background-clip:text; background-clip:text; -webkit-text-fill-color:transparent;
  flex:0 0 auto; opacity:.92; }
.hero-nodes{ display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-top:20px;
  position:relative; z-index:1; }
.hero-nodes-label{ font-size:11px; text-transform:uppercase; letter-spacing:.09em; color:var(--text4);
  font-weight:700; margin-right:4px; }
.hero-node{ display:inline-flex; align-items:center; gap:7px; font-size:12px; font-weight:600;
  color:var(--text2); background:rgba(255,255,255,.045); border:1px solid rgba(255,255,255,.08);
  border-radius:999px; padding:5px 12px; transition:border-color .15s, background .15s; }
.hero-node:hover{ background:rgba(255,255,255,.07); border-color:rgba(255,255,255,.14); }
.hero-node-dot{ width:8px; height:8px; border-radius:50%; box-shadow:0 0 8px currentColor; }
.hero-flow{ display:flex; flex-wrap:wrap; align-items:center; gap:10px; margin-top:22px;
  position:relative; z-index:1; }
.hf-step{ display:flex; align-items:center; gap:10px; font-size:12.5px; color:var(--text2); font-weight:500;
  background:rgba(255,255,255,.035); border:1px solid rgba(255,255,255,.07); border-radius:12px; padding:10px 15px; }
.hf-step b{ display:inline-flex; align-items:center; justify-content:center; width:21px; height:21px;
  border-radius:50%; background:rgba(61,224,208,.15); color:var(--teal); font-size:11px; font-weight:800;
  flex:0 0 auto; }
.hf-arr{ color:var(--text4); font-size:15px; }
body.light .hero-node, body.light .hf-step{ background:rgba(0,0,0,.025); border-color:rgba(0,0,0,.06); }
@media (max-width:680px){ .hero-mark{ display:none; } .hf-arr{ display:none; } .hf-step{ flex:1 1 100%; } }
/* lift the unified export bar above the mobile bottom-nav (\u00a728 bar pins to
   bottom:0, same as the nav) so it stays reachable on narrow viewports */
@media (max-width:1080px){ #exportBar{ bottom:62px !important; } }
/* #2 — unified, inviting empty states across views */
.iv-empty{ display:flex; flex-direction:column; align-items:center; text-align:center; gap:9px; padding:46px 24px; }
.iv-empty .iv-ico{ font-size:28px; line-height:1; opacity:.55; font-family:'IBM Plex Mono',ui-monospace,monospace; color:var(--text3); }
.iv-empty .iv-title{ font-size:14px; font-weight:700; color:var(--text2); letter-spacing:-.01em; }
.iv-empty .iv-sub{ font-size:12.5px; color:var(--text4); max-width:400px; line-height:1.6; text-wrap:pretty; }
/* #5 — provenance / kernel stamp on loaded-node chips */
.chip-prov{ font-size:10px; font-weight:700; letter-spacing:.02em; padding:3px 9px; border-radius:999px; white-space:nowrap; flex:0 0 auto; border:1px solid transparent; cursor:help; }
.chip-prov-ok{ color:var(--green); background:rgba(57,217,138,.10); border-color:rgba(57,217,138,.22); }
.chip-prov-none{ color:var(--text4); background:rgba(255,255,255,.04); border-color:rgba(255,255,255,.09); }
.chip-prov-drift{ color:var(--amber); background:rgba(255,184,77,.10); border-color:rgba(255,184,77,.26); }
body.light .chip-prov-none{ background:rgba(0,0,0,.03); border-color:rgba(0,0,0,.08); }
/* the bar's JSON button is id #exportBtn, which ans-design.css \u00a710 styles as a
   teal\u2192blue gradient CTA \u2014 that breaks the unified eb- look (CSV/PDF are flat
   tinted pills). Re-flatten it to match .eb-json exactly (later same-specificity
   id rule wins; no !important needed). */
#exportBtn{ background:rgba(88,166,255,.10); border:1px solid rgba(88,166,255,.38); color:var(--blue);
  padding:8px 14px; border-radius:var(--r-sm,8px); font-size:11.5px; font-weight:600; box-shadow:none; }
#exportBtn:hover{ filter:brightness(1.18); opacity:1; box-shadow:none; }
body.light #exportBtn{ background:rgba(88,166,255,.12); color:#2563eb; border-color:rgba(88,166,255,.30); }
/* #3 — timeline interactivity (scrub crosshair · zoom · click-a-marker detail) */
.tl-toolbar{ display:flex; align-items:center; gap:8px; margin-bottom:10px; flex-wrap:wrap; }
.tl-zoom-label{ font-size:11px; text-transform:uppercase; letter-spacing:.08em; color:var(--text4); font-weight:700; }
.tl-zoom-btn{ width:24px; height:24px; border-radius:7px; border:1px solid rgba(255,255,255,.10); background:rgba(255,255,255,.04); color:var(--text2); font-size:14px; font-weight:700; cursor:pointer; line-height:1; display:flex; align-items:center; justify-content:center; }
.tl-zoom-btn:hover{ background:rgba(61,224,208,.10); color:var(--teal); border-color:rgba(61,224,208,.25); }
.tl-zoom-val{ font-family:'IBM Plex Mono',ui-monospace,monospace; font-size:12px; color:var(--teal); font-weight:700; min-width:36px; text-align:center; }
.tl-zoom-hint{ font-size:11px; color:var(--text4); }
.tl-cross{ stroke:rgba(255,255,255,.45); stroke-width:1; stroke-dasharray:3 3; pointer-events:none; }
.tl-band-vis{ transition:stroke-width .1s; }
.tl-band-vis.active{ stroke:#fff; stroke-width:3; filter:drop-shadow(0 0 4px rgba(255,107,122,.9)); }
.tl-detail{ margin-top:12px; background:rgba(255,107,122,.05); border:1px solid rgba(255,107,122,.20); border-radius:12px; padding:13px 16px; }
.tld-head{ display:flex; align-items:center; gap:9px; font-size:13px; color:var(--text); flex-wrap:wrap; }
.tld-head b{ font-weight:700; text-transform:capitalize; }
.tld-meta{ font-family:'IBM Plex Mono',ui-monospace,monospace; font-size:11.5px; color:var(--text3); }
.tld-x{ margin-left:auto; background:none; border:none; color:var(--text4); cursor:pointer; font-size:13px; padding:2px 6px; border-radius:6px; }
.tld-x:hover{ color:var(--red); background:rgba(255,107,122,.1); }
.tld-tags{ display:flex; gap:5px; flex-wrap:wrap; margin-top:9px; }
.tld-note{ font-size:12px; color:var(--text2); line-height:1.6; margin-top:9px; text-wrap:pretty; }
/* #4 — finding-card evidence badge alignment + full-width legend */
.fc-head h4{ display:flex; align-items:center; gap:7px; }
/* evidence disc sits in the finding card's bottom-right corner (cohesion v1.1
   placement). The card is position:relative (.chart-card); reserve bottom space
   so the note never runs under it. */
.finding-card{ padding-bottom:32px; }
.fc-legend{ grid-column:1/-1; margin-bottom:2px; }
/* evidence disc on each KPI — inline-leading with the label */
.kpi .kpi-label{ display:flex; align-items:center; gap:6px; }
.kpi-ev{ display:inline-flex; align-items:center; }
/* inline-leading badge in the dense findings table (mandate placement #2) */
.data-table td .ev{ margin-right:6px; vertical-align:middle; }
/* audit fixes — remaining measurement surfaces get a badge (coverage mandate) */
.pair-ov .ev{ margin-right:5px; vertical-align:middle; }
.tl-leg .ev{ vertical-align:middle; }
.cor-card{ position:relative; }
/* three-cornered-hat per-sensor error bars (INTEGRATOR-THREE-CORNERED-HAT §5) */
.tch-block{ display:flex; flex-direction:column; gap:6px; margin:2px 0; }
.tch-row{ display:flex; align-items:center; gap:9px; font-size:12px; }
.tch-node{ flex:0 0 96px; color:var(--c); font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.tch-bar{ flex:1 1 auto; height:8px; border-radius:4px; background:rgba(255,255,255,.06); overflow:hidden; }
.tch-bar i{ display:block; height:100%; border-radius:4px; opacity:.88; }
.tch-val{ flex:0 0 auto; color:var(--text2); font-size:11.5px; min-width:52px; text-align:right; }
.tch-culprit .tch-node{ color:#FF6B7A; }
.tch-recon{ font-size:12px; color:var(--text2); margin-top:8px; }
.tch-recon-sub{ color:var(--text4); font-size:11px; }
/* τ-curve sparkline — per-sensor Allan deviation vs averaging time (INTEGRATOR-THREE-CORNERED-HAT §3) */
.tch-tau{ margin-top:10px; }
.tch-tau-cap{ color:var(--text4); font-size:10.5px; margin-bottom:2px; }
.tch-tau-svg{ display:block; width:100%; height:auto; overflow:visible; }
.tch-tau-lab{ fill:var(--text4); font-size:9px; }
`;
    var el = document.createElement('style');
    el.id = 'integrator-hero-css';
    el.textContent = css;
    (document.head || document.documentElement).appendChild(el);
  })();

  /* shared inviting empty-state block (#2) */
  function emptyState(ico, title, sub) {
    return '<div class="iv-empty"><div class="iv-ico">' + ico + '</div>' + '<div class="iv-title">' + esc(title) + '</div>' + (sub ? '<div class="iv-sub">' + esc(sub) + '</div>' : '') + '</div>';
  }
  /* per-node provenance / physiology-kernel stamp (#5) — reads the kernelHash the
     dsp carries on each rec and compares to THIS build's DexKernel.HASH. */
  function provStamp(r) {
    var expected = (window.DexKernel && window.DexKernel.HASH) || null;
    var h = r.kernelHash || null,
      cls,
      lbl,
      tip;
    if (h == null) {
      cls = 'none';
      lbl = 'no kernel stamp';
      tip = "Legacy export — built before the physiology-kernel stamp. It loads, but its threshold rulebook can't be verified against this Integrator build.";
    } else if (expected != null && h === expected) {
      cls = 'ok';
      lbl = 'kernel ✓';
      tip = 'Built against the same physiology kernel (' + (r.kernelVersion || String(h).slice(0, 8)) + ') as this Integrator — thresholds match.';
    } else {
      cls = 'drift';
      lbl = 'kernel ⚠';
      tip =
        'Built against a DIFFERENT physiology kernel (' +
        (r.kernelVersion || String(h).slice(0, 8)) +
        (expected ? ' vs ' + String(expected).slice(0, 8) : '') +
        ") — thresholds may differ; fusion flags this so drift can't masquerade as agreement.";
    }
    return '<span class="chip-prov chip-prov-' + cls + '" title="' + esc(tip) + '">' + lbl + '</span>';
  }

  /* #4 — evidence tier for each FUSION output. Author-tunable: these are the
     fusion layer's own epistemic grades on the shared 5-level ladder
     (measured·validated·emerging·experimental·heuristic), sourced from the
     literature each rule cites — NOT a global table; adjust here if the science
     moves. Rendered via the shared MetricRegistry.badge so the disc is
     byte-identical to every node. */
  var FINDING_EVIDENCE = {
    confirmed_apnea: {
      evidence: 'emerging',
      cite: 'Cross-signal corroboration — O\u2082 desaturation ⟷ autonomic surge in a directional window (AASM ODI framing; Azarbarzin 2019). A corroboration signal, not a scored AHI.'
    },
    device_ahi: { evidence: 'measured', cite: 'Firmware-scored AHI on the PAP / oximeter device itself (AASM-style). Used here as the clinical reference; not re-derived.' },
    /* ∅ N1 — the cite named ONE posture source, and `labelPositionalApnea` falls through
       three: the ECGDex chest strap, then the MotionDex IMU, then a limb-worn optical ACC. The
       card's own tag now states which one answered, so the cite states the precedence instead of
       a single node. The tier is unchanged — the weakest source in that chain sets it. */
    positional_apnea: {
      evidence: 'experimental',
      cite: 'Events per hour on the back against the other lying positions (ratio of 2: Cartwright). Position comes from an ECGDex chest ACC first, else a MotionDex IMU, else a limb-worn PpgDex ACC. Only an H10 chest strap gives an answer. Directional, small-n.'
    },
    auto_glycemic: { evidence: 'heuristic', cite: 'Directional night-to-night association between glucose variability and autonomic load. Hypothesis-generating, not causal.' },
    hrv_consensus: { evidence: 'emerging', cite: 'Cross-device consensus of time-domain HRV (rMSSD / SDNN; Task Force 1996). Divergence flags a QC conflict, not a disease state.' },
    /* THE SAME CONSENSUS, ONE TIER DOWN, when a source of one optical site is resolved on another
       site's axis. Not a second method — `hrv_consensus`'s own cite still applies. What is missing is
       the CALIBRATION: `_cmpVal` swaps every PpgDex SDNN to `sdnnRobustMs`, whose ~+3.5 % agreement
       with a chest ECG was measured on wrist nights, and a forehead headband record is a source here.
       Selected by `axisCaveats` (integrator-dsp `axisSiteCaveats`), so a block that compares one site
       keeps the `emerging` tier and this upgrades itself the day the axis carries a forehead figure.
       Same shape as `tch_error_pseudo` below: an inherited tier, not an independent judgement. */
    hrv_consensus_cross_site: {
      evidence: 'experimental',
      cite: "Cross-device HRV consensus (rMSSD / SDNN; Task Force 1996) in which one source's SDNN is resolved on an axis calibrated at a DIFFERENT optical site. PpgDex measured the forehead beat-to-beat spread 1 to 18 % above a chest ECG over the same beats, on 7 recordings of one wearer, so part of the surfaced SDNN agreement is the site rather than the sensors. The divergence still flags a QC conflict, never a disease state."
    },
    /* AUDIT-FOLLOWUPS §4.3-sibling (§4.4): `staging_disagreement` is emitted by integrator-dsp.js:5913
       and was the ONE finding type absent from TYPE_EV, so evBadge() fell through its `!key` guard and
       returned '' — the card rendered with NO badge at all, silently, against the §🎫 mandate.
       The tier is INHERITED, not assigned here. The finding compares the REM share of two legs:
       ECGDex `remMin` (`experimental` in ECG_REGISTRY: the built-in stage network, the stage answer
       of that node since KL-4c-2) and OxyDex `remProxy` (`heuristic` in OXY_REGISTRY). A disagreement
       cannot be stronger evidence than its WEAKER input, so the tier is `heuristic` for as long as
       the oximetry proxy is. Per §🎫 the tier is a NODE fact. The legs 'KL-4d-1' in the group
       'Every fusion finding type resolves to an evidence grade' read both registries and red when
       a node re-grades and this entry does not follow. */
    staging_disagreement: {
      evidence: 'heuristic',
      cite: 'Disagreement between per-node sleep-stage ESTIMATES (from the heart beat or from oximetry, not EEG). Inherits the weaker tier of the two it compares: the REM minutes of the ECGDex stage network (experimental) and the OxyDex REM proxy (heuristic). A flag that two estimates disagree — never evidence that either is right, and not a staging claim.'
    },
    /* THE SAME ESTIMATOR, ONE TIER DOWN, when a corner declares no per-sample device timing.
       Not a second method — `tch_error`'s own cite still applies. What is missing is the PREMISE:
       TCH needs the three errors uncorrelated, and a corner whose axis is `index × nominal_rate`
       has zero apparent instability by construction while its real error reappears as ≈ δ·dHR/dt,
       a function of the COMMON signal. Selected by `tch.pseudo` (integrator-dsp `_tchHat`), so it
       upgrades itself the day every corner publishes provenance. Same shape as
       `staging_disagreement` above: an inherited tier, not an independent judgement. */
    tch_error_pseudo: {
      evidence: 'heuristic',
      cite: "Pseudo three-cornered hat — Gray & Allan (1974) applied where a corner's exported axis carries no per-sample clock readings (an anchor plus a nominal rate). The estimator is unchanged; its uncorrelated-error premise is not established, so the per-sensor σ ranks the corners rather than calibrating them."
    },
    tch_error: {
      evidence: 'experimental',
      cite: "Reference-free three-cornered hat (Gray & Allan 1974): each sensor's own error variance recovered from the three pairwise-difference variances of a shared quantity (per-epoch rMSSD). Estimates PRECISION, not trueness — a bias shared by all three is invisible. Needs ≥3 co-recorded sites; degrades to pairwise consensus otherwise."
    },
    desat_match: { evidence: 'measured', cite: 'Raw coverage statistic — matched desaturations ÷ total desaturations inside the overlap window.' },
    /* INTEGRATOR-GAP-AWARE-OVERLAP-FOLLOWUPS §2.3. `measured`, like `desat_match`: arithmetic over
       declared segment lengths, not an inference. It grades the DENOMINATOR the confirmed index is
       divided by, which is why it belongs on the same strip rather than in the JSON alone. */
    overlap_coverage: {
      evidence: 'measured',
      cite: 'Raw coverage statistic — hours BOTH nodes actually recorded ÷ hours their brackets overlapped, from each node’s declared recording.coverage segments. Falls back to the envelope, and says so, when no node declares coverage.'
    },
    periodic_breathing: {
      evidence: 'experimental',
      cite: 'Cross-signal corroboration of periodic breathing / Cheyne–Stokes — SpO₂ oscillation (OxyDex), device flow (CPAPDex), and/or cardiac CVHR (ECGDex). Tier-weighted, down-weighted; a corroboration signal, not a scored CSR index.'
    },
    /* SWREC — THE TIER IS A RULING OF THE OWNER (2026-12-11), NOT AN INHERITED ONE. OxyDex grades its
       motion-derived `sleepEff` as `emerging` (oxydex-registry.js) and ECGDex grades its stage
       minutes as `experimental` (ecgdex-registry.js, `wakeMin`). The weaker of the two is
       `experimental`, and the entry read so for one day (KL-4d-1). The owner put it back to
       `heuristic`: the flag measures nothing, it only says that two numbers on two clocks were
       not compared. A test holds the ruled tier, and holds that it is never STRONGER than the
       weaker input. */
    sleep_wake_unreconciled: {
      evidence: 'heuristic',
      cite: 'Two sleep/wake numbers for one night on different clocks — OxyDex counts the motion-quiet share of the RECORDING, ECGDex counts wake minutes inside the STAGED span. Both are reported with their basis; no gap is computed, because converting one onto the other misses ECGDex total sleep time by a median 58 min over 76 nights. A reconciliation flag, never a wake measurement.'
    }
  };
  /* Every `type:` integrator-dsp.js can push into `findings` MUST have a key here, or evBadge() hits
     its `!key` guard and the card renders unbadged. `staging_disagreement` was missing and did exactly
     that. Gated by the 'fusion finding types are all graded' group — derived from the DSP source, so a
     NEW finding type reds until it is graded rather than shipping silently bare. */
  var TYPE_EV = {
    confirmed_apnea_event: 'confirmed_apnea',
    glucose_autonomic_correlation: 'auto_glycemic',
    periodic_breathing: 'periodic_breathing',
    staging_disagreement: 'staging_disagreement',
    sleep_wake_unreconciled: 'sleep_wake_unreconciled'
  };
  function evBadge(key) {
    var R = window.MetricRegistry;
    if (!R || !R.badge || !key) return '';
    var e = FINDING_EVIDENCE[key];
    if (!e) return '';
    return R.badge(e.evidence, e.cite);
  }
  // direct shared-engine badge for surfaces whose tier isn't a FINDING_EVIDENCE key
  // (hero overlap + per-pair overlap = counted → measured; see coverage mandate).
  function mrBadge(evidence, cite) {
    var R = window.MetricRegistry;
    return R && R.badge ? R.badge(evidence, cite) : '';
  }

  /* ── nav ─────────────────────────────────────────────────────────────── */
  /* The page shell (`dex-ui-render.js`) owns the menu. The older names of the views stay valid here. */
  function bindNav() {}
  var VIEW_PAGE = { load: 'files', export: 'files', timeline: 'night', findings: 'events', pairs: 'agree', longitudinal: 'nights' };
  function showView(v) {
    if (window.DexUI) window.DexUI.show(VIEW_PAGE[v] || v);
  }

  /* ── loaded-node chips ───────────────────────────────────────────────── */
  /* ∅ A4 (Tern batch 73) — A COUNTED OVERLAP MUST NOT ROUND TO ITS OWN ABSENCE. `toFixed(0)`
     printed a 40 s overlap as "0 min" beside the words "of overlap", so a real measurement read as
     none at all. Anything under a minute prints "<1 min", a true statement that is never a zero,
     and an unmeasured figure prints a dash. */
  function _fmtMin(m) {
    if (m == null || !isFinite(m)) return '—';
    if (m <= 0) return '0 min';
    return m < 1 ? '<1 min' : m.toFixed(0) + ' min';
  }

  /* ∅ A1 (Tern batch 73) — ONE place decides what the confirmed apnea index may print, so the KPI,
     the finding card and the device reconciliation cannot drift. A REPORTABLE index prints its number.
     Anything else prints a dash with the reason the fusion gave, and a dash is never a 0. */
  function _ahiText(a) {
    if (a && a.confirmedAHIReportable && a.confirmedAHI != null) return { value: a.confirmedAHI, why: null };
    var r = a ? a.confirmedAHIReason : null;
    var why =
      r === 'no-overlap'
        ? 'no recorded overlap to score'
        : r === 'overlap-length-unknown'
          ? 'the length of the shared time is not known'
          : r === 'no-surge-population'
            ? 'no autonomic surge in the overlap'
            : a && a.total && a.total.desat === 0
              ? 'no desaturation in the overlap'
              : 'below the chance null';
    return { value: '—', why: why };
  }

  /* HOW THE RECORDING ENDED (`recording.ending`, Tern #29209). A file with no such block says "not stated",
     and it never reads as complete. Only an interruption draws a note. The state changes no number. */
  var END_WHY = {
    'daemon-stop': 'the capture program stopped',
    cancelled: 'the capture was cancelled',
    stalled: 'the device sent no more data',
    'storm-hold': 'the capture paused after too many lost connections',
    error: 'an error of the capture program',
    'adapter-recover': 'the Bluetooth adapter started again',
    paused: 'the capture was paused',
    'link-lost': 'the connection was lost'
  };
  /* A bad copy of a whole recording gives the same block as a loss of power. So this one text speaks of the
     file, and it never says that the device stopped (Tern #29604). */
  function _endCut(e) {
    return e.reason === 'file-cut-short' ? 'the file is cut short' : null;
  }
  function _endStop(e) {
    if (!e || e.state !== 'interrupted') return null;
    if (_endCut(e)) return _endCut(e);
    return 'stopped early: ' + (e.reason == null ? 'the file gives no reason' : Object.prototype.hasOwnProperty.call(END_WHY, e.reason) ? END_WHY[e.reason] : e.reason.replace(/-/g, ' '));
  }
  function _endText(r) {
    var e = r && r.ending;
    return 'End of recording: ' + (!e ? 'not stated' : e.state === 'complete' ? 'complete' : _endStop(e) || 'unknown');
  }
  /* One line above the results for each recording that stopped early. */
  function _endNotes(recs) {
    return (recs || [])
      .filter(function (r) {
        return _endStop(r.ending);
      })
      .map(function (r) {
        return (
          '<div class="warn-row">⚠ ' +
          esc(nodeLabel(r) + ', ' + (r.dateStr || 'date unknown') + ', ' + _endStop(r.ending)) +
          '. Each result from this recording covers only the time before that.</div>'
        );
      })
      .join('');
  }
  /* OxyDex takes a fall out of its rates and its events when its self-gate reads it as an artifact. A true
     deep fall can be one of them, so each surface that counts falls names the number (Tern #29221). */
  function _leftOutText(n) {
    return n + (n === 1 ? ' fall' : ' falls') + ' left out by OxyDex: faster than 1.5 % per second, or with no valid pulse';
  }
  /* The grade of the confirmed index. It is not "good" when the falls left out can move it over the limit. */
  function _ahiGrade(a) {
    if (_ahiText(a).why != null) return 'neutral';
    if (a.confirmedAHI > 5) return 'warn';
    var left = a.desatsLeftOut || 0; // absence-ok: the adapter writes the field only above 0
    return left > 0 && !((a.matched.desat + left) / a.overlapHours <= 5) ? 'neutral' : 'good';
  }

  /* ∅ A3 — the chip carries the event count, so it carries what the count LEFT OUT. A positive
     drop count prints beside it. A `null` count means no adapter counted on that path, and branch 2
     of the OxyDex adapter publishes its own `summary.undatedEvents`, which prints here too. */
  function _chipDrops(r) {
    var out = _endStop(r && r.ending) ? ' <span class="chip-warn">· ' + esc(_endStop(r.ending)) + '</span>' : '';
    var d = r && r.nEventsDropped;
    if (d && typeof d.total === 'number' && isFinite(d.total) && d.total > 0) {
      out += ' <span class="chip-warn">· ' + d.total + ' unstamped' + (d.perFile ? ' in this file' : '') + '</span>';
    }
    // IZ-1 — a `t`-only row beside an undeclared start: a clock time on no day, so it reads "undated".
    var nd = r && r.nEventsUndated;
    if (nd && typeof nd.total === 'number' && isFinite(nd.total) && nd.total > 0) {
      out += ' <span class="chip-warn">· ' + nd.total + ' undated' + (nd.perFile ? ' in this file' : '') + '</span>';
    }
    var nn = r && r.nEventsNoNight;
    if (nn && typeof nn.total === 'number' && isFinite(nn.total) && nn.total > 0) {
      out += ' <span class="chip-warn">· ' + nn.total + ' in no night' + (nn.perFile ? ' in this file' : '') + '</span>';
    }
    var left = r && r.summary && r.summary.desatsLeftOut;
    if (typeof left === 'number' && left > 0) out += ' <span class="chip-warn" title="' + esc(_leftOutText(left)) + '">· ' + left + (left === 1 ? ' fall' : ' falls') + ' left out</span>';
    var u = r && r.summary && r.summary.undatedEvents;
    if (typeof u === 'number' && isFinite(u) && u > 0) {
      out += ' <span class="chip-warn">· ' + u + ' undated</span>';
    }
    return out;
  }
  /* ∅ A7 — THE CHIP COUNTS STAY WITHOUT A DISC BY DECISION (Tern batch 73). The event count,
     the unstamped count and the undated count tally the rows of one input file. A tally of a file is
     not a measurement, so the ladder holds no tier for it, and a disc here would claim one. */
  function renderChips(recs, onRemove, onClear) {
    var box = $('chips');
    if (!box) return;
    if (!recs.length) {
      box.innerHTML = '<div class="chips-empty">No nodes loaded yet.</div>';
      return;
    }
    box.innerHTML =
      recs
        .map(function (r, i) {
          var w = D.recWindow(r);
          var win = w ? D.fmtClock(w.startMs) + '–' + D.fmtClock(w.endMs) : 'date unknown';
          var dot = '<span class="chip-dot" style="background:' + D.nodeColor(r.node) + '"></span>';
          return (
            '<div class="node-chip" title="' +
            esc(_endText(r)) +
            '" data-i="' +
            i +
            '">' +
            dot +
            '<div class="chip-main"><div class="chip-node">' +
            esc(nodeLabel(r)) +
            (r.dateUnknown ? ' <span class="chip-warn">· date unknown</span>' : '') +
            '</div>' +
            '<div class="chip-meta">' +
            esc(r.dateStr || '—') +
            ' · ' +
            win +
            ' · ' +
            /* ∅ ID-2 A3 — a record whose envelope carried no event channel has no count to print.
               `0 events` read as a measurement of a channel nobody wrote, and `null events` would
               read as a defect, so the chip names the absence. */
            (r.nEvents == null ? 'no event channel' : r.nEvents + ' events') +
            _chipDrops(r) +
            '</div></div>' +
            provStamp(r) +
            '<button class="chip-x" data-rm="' +
            i +
            '" title="Remove">✕</button></div>'
          );
        })
        .join('') + '<button class="btn btn-destructive chip-clear">Clear all</button>';
    box.querySelectorAll('[data-rm]').forEach(function (b) {
      b.addEventListener('click', function () {
        onRemove(+b.dataset.rm);
      });
    });
    var clr = box.querySelector('.chip-clear');
    if (clr) clr.addEventListener('click', onClear);
  }

  /* ── warnings ────────────────────────────────────────────────────────── */
  function renderWarnings(warns) {
    var box = $('warnBox');
    if (!box) return;
    if (!warns.length) {
      box.style.display = 'none';
      box.innerHTML = '';
      return;
    }
    box.style.display = 'block';
    box.innerHTML = warns
      .map(function (w) {
        return '<div class="warn-row">⚠ ' + esc(w) + '</div>';
      })
      .join('');
  }

  /* ── hero / honesty header ───────────────────────────────────────────── */
  function renderHero(fusion) {
    var box = $('hero');
    if (!box) return;
    if (!fusion || !fusion.nodes.length) {
      var introNodes = ['ECGDex', 'OxyDex', 'GlucoDex', 'PulseDex', 'HRVDex'];
      var chips = introNodes
        .map(function (n) {
          var c = D.nodeColor(n);
          return '<span class="hero-node"><span class="hero-node-dot" style="background:' + c + ';color:' + c + '"></span>' + n + '</span>';
        })
        .join('');
      box.innerHTML =
        '<div class="hero-card hero-intro">' +
        '<div class="hero-intro-top">' +
        '<div>' +
        '<div class="hero-eyebrow">Fusion Layer · 100% local</div>' +
        '<div class="hero-h1">One clock for every signal</div>' +
        '<div class="hero-sub">Integrator co-registers your <span class="mono">-Dex</span> exports on the shared floating wall-clock, then surfaces only the findings two or more signals agree on — each one tracing back to its own source events. Nothing leaves this device.</div>' +
        '</div>' +
        '<div class="hero-mark" aria-hidden="true">∮</div>' +
        '</div>' +
        '<div class="hero-nodes"><span class="hero-nodes-label">Reads</span>' +
        chips +
        '</div>' +
        '<div class="hero-flow">' +
        '<div class="hf-step"><b>1</b> Drop 2 or more JSON exports</div>' +
        '<div class="hf-arr">→</div>' +
        '<div class="hf-step"><b>2</b> They align on one timeline</div>' +
        '<div class="hf-arr">→</div>' +
        '<div class="hf-step"><b>3</b> Agreeing findings surface</div>' +
        '</div>' +
        '</div>';
      return;
    }
    var dated = fusion.nodes.filter(function (n) {
      return !n.dateUnknown;
    });
    if (fusion.anyOverlap) {
      var w = fusion.window,
        ov = w.overlapMin;
      /* NODE-LEVEL OVERLAP — the guard counted RECORDS, so three recordings of two nodes (one of
         them a next-morning fragment) printed an "all-node" figure that two nodes had produced.
         Count the distinct dated nodes, and say how many stretches the minutes are: 301 min over
         two stretches either side of a gap is not 301 continuous minutes. */
      var datedNodeSet = {};
      dated.forEach(function (n) {
        datedNodeSet[n.node] = 1;
      });
      var geom =
        w.intersectionMin > 0 && Object.keys(datedNodeSet).length > 2
          ? ' · ' + _fmtMin(w.intersectionMin) + ' all-node' + (w.intersectionSegments > 1 ? ' over ' + w.intersectionSegments + ' stretches' : '')
          : '';
      var excl =
        w.nodesExcluded && w.nodesExcluded.length
          ? '<div class="hero-sub" style="opacity:.7">Excluded (no temporal overlap): ' + esc(w.nodesExcluded.join(', ')) + ' — reported separately, not fused.</div>'
          : '';
      /* M1 (Tern #11745) — a record whose end the input never declared was measured against nothing,
         so the hero names the reason instead of listing it beside the records that WERE measured. */
      if (ov != null && w.pairsLengthUnknown > 0) {
        excl += '<div class="hero-sub" style="opacity:.7">' + w.pairsLengthUnknown + (w.pairsLengthUnknown === 1 ? ' pair shares' : ' pairs share') + ' time of unknown length, not counted.</div>';
      }
      var unkNames = (w.nodesEndUnknown || []).map(function (u) {
        return u.node;
      });
      excl += unkNames.length
        ? '<div class="hero-sub" style="opacity:.7">Overlap unknown (end-unknown): ' + esc(unkNames.join(', ')) + ' — the input declared no end, so no overlap was measured either way.</div>'
        : '';
      /* KL-4d-2 — an ECG record with no stage answer adds no leg to the two stage comparisons. The
         hero names the record and the reason that the node kept, so a missing comparison is not
         read as agreement. */
      excl += (w.nodesStagingAbsent || [])
        .map(function (u) {
          return '<div class="hero-sub" style="opacity:.7">Sleep stages not scored: ' + esc(u.node) + ' — ' + esc(u.reason) + (u.hint ? ' (' + esc(u.hint) + ')' : '') + '.</div>';
        })
        .join('');
      box.innerHTML =
        '<div class="hero-card hero-ok">' +
        '<div class="hero-eyebrow">Shared timeline established</div>' +
        '<div class="hero-h1">' +
        (ov == null ? _recordingCount(dated.length, w) + ' share time of unknown length' : _fmtMin(ov) + ' of overlap across ' + _recordingCount(dated.length, w)) +
        geom +
        '</div>' +
        '<div class="hero-sub">Cross-validation enabled. Fusion rules run only inside overlap windows; every finding lists its source events.</div>' +
        excl +
        // no number, so no grade: the mark says "a counted quantity"
        (ov == null ? '' : '<span class="ev-corner">' + mrBadge('measured', "Direct overlap of the recordings' time windows on the shared clock — a counted quantity, not a model.") + '</span>') +
        '</div>';
    } else {
      /* ∅ M1 (Tern #11745) — "do not overlap" is a MEASUREMENT, so only the records that carry a
         window may appear in that sentence. A record with no declared end was compared with nothing;
         it rides its own clause under the reason the fusion gave it, and the eyebrow stops asserting
         a non-overlap the page never measured. */
      var windowed = dated.filter(function (n) {
        return !!n.window;
      });
      var endUnknown = dated.filter(function (n) {
        return !n.window && n.windowReason === 'end-unknown';
      });
      // build the explicit "no overlap" message from the two widest-apart nodes
      var lines = windowed.map(function (n) {
        return esc(n.node) + ' (' + D.fmtDayShort(n.window.startMs) + ', ' + D.fmtClock(n.window.startMs) + '–' + D.fmtClock(n.window.endMs) + ')';
      });
      var unkLines = endUnknown.map(function (n) {
        return esc(n.node) + ' (' + (n.date ? esc(n.date) : '?') + ')';
      });
      /* IC-1b F4 (Tern batch 206, report 258) — THIS BRANCH RUNS ON `!fusion.anyOverlap`, and
         `integrator-dsp.js` computes that over the CROSS-node pairs alone. A pair of two files from
         ONE node that DID overlap therefore landed here and read as no overlap at all. Two files of
         one node are not a second witness, so the fusion is still right to refuse; the page owes the
         reader the measurement it holds. The count comes from the pair records themselves. */
      var sameOverlap = (fusion.pairs || []).filter(function (p) {
        return !!p.overlap && !!p.sameNode;
      }).length;
      var sameSentence = sameOverlap
        ? ' ' +
          sameOverlap +
          (sameOverlap === 1 ? ' pair of files from ONE node does overlap' : ' pairs of files from ONE node do overlap') +
          ', and one node cannot corroborate itself, so the cross-validation below counts NODES and still refuses.'
        : '';
      var unkSentence = unkLines.length
        ? ' ' + unkLines.join(' and ') + (unkLines.length > 1 ? ' declare no end' : ' declares no end') + ', so the overlap there is UNKNOWN (end-unknown), never absent.'
        : '';
      /* ∅ A5 (Tern batch 73) — A SENTENCE ABOUT A PAIR NEEDS TWO SUBJECTS. `lines.join(' and ')`
         ran over an empty list and published " do not overlap on the shared clock", a claim with no
         subject at all. Over one dated recording it published "X do not overlap", a plural verb
         about a pair that does not exist. Below two dated recordings the hero names what it does
         hold and sends the reader to the node chips. */
      /* The times in the sentence are the first and the last sample. When two of them cross and the
         recorded stretches do not, "do not overlap" contradicts the times beside it (Petrel #31120). */
      var onlyInGap = (fusion.pairs || []).some(function (p) {
        return !p.sameNode && !p.overlap && p.aWin && p.bWin && p.aWin.startMs <= p.bWin.endMs && p.bWin.startMs <= p.aWin.endMs;
      });
      var noOv =
        (lines.length > 1
          ? lines.join(' and ') +
            (onlyInGap ? ' share no recorded time' : ' do not overlap on the shared clock') +
            ". Showing each node's own events on a common axis — load overlapping nights to enable fusion. No correlations are asserted."
          : lines.length === 1
            ? lines[0] + ' is the only recording with a known window, so no pair could be compared. The node chips name every file this view read. No correlations are asserted.'
            : unkLines.length
              ? 'No dated recording declares an end, so no pair could be compared. The node chips name every file this view read. No correlations are asserted.'
              : 'No recording carries a date, so no pair reaches the shared clock. The node chips name every file this view read. No correlations are asserted.') +
        sameSentence +
        unkSentence;
      box.innerHTML =
        '<div class="hero-card hero-amber">' +
        '<div class="hero-eyebrow">' +
        (lines.length > 1 ? (onlyInGap ? '⚠ No shared recorded time' : '⚠ No overlapping recordings') : unkLines.length ? '⚠ Overlap unknown' : '⚠ No overlapping recordings') +
        '</div>' +
        '<div class="hero-h1">Cross-validation unavailable</div>' +
        '<div class="hero-sub">' +
        noOv +
        '</div>' +
        '</div>';
    }
  }

  /* ── KPI strip ───────────────────────────────────────────────────────── */
  /* The gap is device minus confirmed, so it carries a sign. Central and non-desaturating events can only
     make the device figure the LARGER one, so that reason belongs to a positive gap alone (Swift F17). */
  /* Why the page gives no device AHI, or null when it gives one. */
  function _deviceAhiWhy(aa) {
    if (aa.ahi != null) return null;
    return aa.reason === 'cpap-window-unknown' ? 'the CPAP file does not say when it ends' : 'no CPAP night shares recorded time with this oximetry night';
  }
  /* Each CPAP night that shares time with the oximetry night, when there is more than one. */
  function _deviceAhiNights(aa) {
    if (!aa.nights || aa.nights.length < 2) return '';
    return aa.nights
      .map(function (n) {
        return D.fmtDateTime(n.startMs) + ': ' + n.ahi + '/h, ' + n.overlapMin + ' min in common' + (_endStop(n.ending) ? ', ' + _endStop(n.ending) : '');
      })
      .join(' \u00B7 ');
  }
  /* The stop of the one CPAP night that gives the AHI. With more nights, the list above names each stop. */
  function _deviceAhiStop(aa) {
    var e = aa.nights && aa.nights.length === 1 ? aa.nights[0].ending : null;
    var stop = _endStop(e);
    return !stop ? '' : _endCut(e) ? 'CPAP recording: ' + stop : 'The CPAP recording ' + stop;
  }
  function _apneaGapText(aa) {
    var g = aa.residualGap;
    if (g == null) return { kpi: '', sentence: 'has no gap to the device AHI: the difference was not computed.' };
    if (g > 0)
      return {
        kpi: ', +' + g + ' central/non-desat',
        sentence: 'sits below the device AHI by ' + g + '/h — expected, since firmware AHI also counts central and non-desaturating events that carry no desat→surge signature.'
      };
    if (g === 0) return { kpi: ', equal to the device', sentence: 'equals the device AHI.' };
    return {
      kpi: ', ' + -g + '/h above the device',
      sentence:
        'is above the device AHI by ' +
        -g +
        '/h — ' +
        (aa.agreement === 'consistent' ? 'inside the 20 % margin that this page accepts.' : 'the confirmed index EXCEEDS device scoring — review for a scoring conflict or clock offset.')
    };
  }
  /* The overlap minutes come from the recordings that share time. The excluded ones are named below the
     headline, so the headline does not count them in. */
  /* The band of a device AHI is the band of CPAPDex. This page does not carry `cpapdex-registry.js`, so the
     numbers are a copy of `CPAP_BANDS.residualAHI`, and the suite compares the two over a row of values.
     A value that cannot exist has no colour. The limits are for adults, and the tile says so. */
  var DEVICE_AHI_BAND = { good: 5, warn: 15, valid: [0, 360] };
  function _deviceAhiGrade(v) {
    var b = DEVICE_AHI_BAND;
    if (typeof v !== 'number' || !(v >= b.valid[0] && v <= b.valid[1])) return 'neutral';
    return v < b.good ? 'good' : v < b.warn ? 'warn' : 'bad';
  }
  function _deviceAhiTile(aa) {
    var nights = _deviceAhiNights(aa),
      grade = _deviceAhiGrade(aa.ahi);
    var sub =
      aa.ahi == null
        ? _deviceAhiWhy(aa)
        : nights
          ? aa.nights.length + ' CPAP nights overlap · ' + nights
          : aa.confirmedIndex != null
            ? 'reference · confirmed ' + aa.confirmedIndex + '/h' + _apneaGapText(aa).kpi
            : aa.node + ' firmware-scored';
    if (grade !== 'neutral') sub += ' · limits for adults';
    if (_deviceAhiStop(aa)) sub += ' · ' + _deviceAhiStop(aa);
    return kpi('Device-scored AHI', aa.ahi != null ? aa.ahi : '—', sub, grade, 'device_ahi');
  }

  /* ∅ AR-1 (Tern #26047 §3) — THE TILE OF CONFIRMED EVENTS. A refused index (`confirmedAHIReason`
     set) tested nothing, so the tile prints the reason of `_ahiText`, and no p-value and no lone dash.
     A night that ran the null prints its p. Pure and exported, so the text is pinned with no DOM. */
  function _confirmedEventsTile(a) {
    var below = !!(a.nullModel && a.nullModel.belowChance);
    var hours = a.overlapHours != null ? a.overlapHours + ' h overlap' : 'overlap not stated';
    if (a.confirmedAHIReason != null) return { value: String(a.findings.length), sub: _ahiText(a).why + (a.confirmedAHIReason === 'overlap-length-unknown' ? '' : ' · ' + hours) };
    var p = a.nullModel && a.nullModel.pAtLeastObserved != null ? a.nullModel.pAtLeastObserved : null;
    if (!below) return { value: String(a.findings.length), sub: hours };
    return { value: a.findings.length + ' (unconfirmed)', sub: (p != null ? 'p(spurious)=' + p : 'p(spurious) not published') + ' · ' + hours };
  }
  /* The words of the coverage tile. With no envelope there is no "of 0 h": only the length is unknown. */
  function _coverageSub(oc) {
    var basis = oc.basis === 'recorded' ? 'declared by ' + (oc.declaredBy || []).join(' + ') : 'envelope basis — no node declared coverage';
    if (oc.recordedHours == null && oc.envelopeHours == null) return 'the length of the shared time is not known';
    return (oc.recordedHours == null ? 'unknown' : oc.recordedHours) + ' of ' + oc.envelopeHours + ' h · ' + basis;
  }
  function _recordingCount(n, w) {
    var out = ((w && w.nodesExcluded) || []).length + ((w && w.nodesEndUnknown) || []).length;
    return (out > 0 ? n - out + ' of ' : '') + n + ' recordings';
  }
  function renderKPIs(fusion) {
    var strip = $('kpiStrip');
    if (!strip) return;
    if (!fusion || !fusion.anyOverlap) {
      strip.classList.remove('show');
      strip.innerHTML = '';
      return;
    }
    var a = fusion.apnea,
      k = [];
    if (a) {
      var below = a.nullModel && a.nullModel.belowChance;
      /* ∅ A1 — the tile read "below chance" over an EMPTY POOL, where the chance null scored nothing
         at all, and it graded a refused index by `> 5`, which reads false for a null and printed
         "good". The reason decides both the subtitle and the grade now. */
      var _at = _ahiText(a);
      var ahiShown = _at.value;
      var ahiSub =
        _at.why == null ? 'events/h · desat⟷surge' : _at.why === 'below the chance null' ? 'below chance · expected ' + (a.nullModel ? a.nullModel.expectedConfirmed : '?') + '/night' : _at.why;
      k.push(kpi('Confirmed apnea index', ahiShown, ahiSub + (a.desatsLeftOut ? ' · ' + _leftOutText(a.desatsLeftOut) : ''), _ahiGrade(a), 'confirmed_apnea'));
      if (a.apneaAuthority) k.push(_deviceAhiTile(a.apneaAuthority));
      /* ∅ A4 (Tern batch 73) — THE CHANCE FIGURE BELONGS TO THE NULL MODEL, not to the first
         finding. An empty findings list printed "p(spurious)=?", and a question mark is neither a
         measurement nor an absence a reader can act on. `nullModel.pAtLeastObserved` is the night's
         own p-value, and a dash stands where the model published none. */
      var _ce = _confirmedEventsTile(a);
      k.push(kpi('Confirmed events', _ce.value, _ce.sub, below ? 'neutral' : 'good', 'confirmed_apnea'));
      /* ∅ F1 (Tern batch 127) — A RATE NEEDS BOTH OF ITS COUNTS. The guard read the
         denominator alone, so a null numerator reached `100 * null`, which is 0, and the tile
         printed "0%" over the sub-line "null/2 desats paired". A match rate of zero is a real
         measurement on this axis, so the two cannot share a face. Both counts now gate the tile,
         and the sub-line names whichever count is absent. */
      var _md = a.matched && a.matched.desat != null ? a.matched.desat : null;
      var _td = a.total && a.total.desat != null ? a.total.desat : null;
      var _dmVal = _md != null && _td ? Math.round((100 * _md) / _td) + '%' : '—';
      var _dmSub = _md == null || _td == null ? 'desat pairing unmeasured — ' + (_md == null ? 'matched' : 'total') + ' count absent' : _md + '/' + _td + ' desats paired';
      k.push(kpi('Desat match rate', _dmVal, _dmSub, 'neutral', 'desat_match'));
      /* Overlap coverage — INTEGRATOR-GAP-AWARE-OVERLAP-FOLLOWUPS §2.3. The block was published in
         the export but rendered nowhere, so a reader had to open the JSON to tell 7 h-of-7 from
         2 h-of-7 — and that ratio IS the denominator the confirmed index above is divided by. Shown
         unconditionally rather than only when low: "we recorded all of it" is as much a fact as the
         alternative, and a KPI that appears only on bad nights teaches readers to skim past it.
         `recordedFrac` is null (not 1) when the envelope is zero — a ratio with no denominator is
         unknown, so it renders '—' and the tone stays neutral rather than implying completeness. */
      if (a.overlapCoverage) {
        var oc = a.overlapCoverage;
        var frac = oc.recordedFrac;
        var ocVal = frac == null ? '—' : Math.round(100 * frac) + '%';
        var ocSub = _coverageSub(oc);
        // warn only when the denominator is materially incomplete; the index rests on that much data.
        var ocTone = frac == null ? 'neutral' : frac < 0.5 ? 'warn' : 'neutral';
        k.push(kpi('Overlap coverage', ocVal, ocSub, ocTone, 'overlap_coverage'));
      }
    }
    if (fusion.positional && fusion.positional.available) {
      var p = fusion.positional;
      /* §∅ — `positional` is TRI-STATE: null means no confirmed event carried a measured body
         position. A null took the 'good' tone here and the teal card below, so a night that
         measured no posture at all read exactly like one measured and found not positional. */
      k.push(
        kpi(
          'Events per hour, back / other',
          _posRatePair(p.byBodyPosition),
          p.positional == null ? p.positionalReason || 'no answer on positional apnea' : _posRatioText(p) + (p.eventsNoPosition ? ' · ' + p.eventsNoPosition + ' events with no position' : ''),
          p.positional == null ? 'neutral' : p.positional ? 'warn' : 'good',
          'positional_apnea'
        )
      );
    }
    if (fusion.autoGly) {
      var agK = fusion.autoGly;
      k.push(kpi('Autonomic⟷glycemic', agK.r != null ? agK.r : '—', agK.r != null ? 'r · ' + agK.nNights + ' nights' : _agUnit(agK), 'neutral', 'auto_glycemic'));
    }
    if (fusion.periodicBreathing && fusion.periodicBreathing.blocks && fusion.periodicBreathing.blocks.length) {
      var pb0 = fusion.periodicBreathing.blocks[0];
      /* ∅ F4 (Tern batch 93) — AN UNCOUNTED CORROBORATION IS NOT ZERO AND NOT THE WORD
         "null". The tile printed `null` and the card below printed a blank. Both now print a
         dash, and the sub-line still names every observer the block listed. */
      k.push(kpi('Periodic breathing', pb0.nObservers != null ? pb0.nObservers : '—', 'signals corroborate · ' + (pb0.observerNodes || []).join(' + '), 'warn', 'periodic_breathing'));
    }
    strip.innerHTML = k.join('');
    if (k.length) strip.classList.add('show');
  }
  function kpi(label, val, sub, cls, evKey) {
    var badge = evKey ? evBadge(evKey) : '';
    return (
      '<div class="kpi ' +
      (cls || '') +
      '"><div class="kpi-label">' +
      (badge ? '<span class="kpi-ev">' + badge + '</span>' : '') +
      esc(label) +
      '</div>' +
      '<div class="kpi-val">' +
      esc(val) +
      '</div><div class="kpi-sub">' +
      esc(sub) +
      '</div></div>'
    );
  }

  /* ════════════════════════════════════════════════════════════════════
     THE TIMELINE — one swimlane per node, ticks colored by node + sized by
     conf; fused findings drawn as vertical bands spanning connected lanes.
     ════════════════════════════════════════════════════════════════════ */
  var MAX_LANES = 14;
  var _tlZoom = 1;
  /* ∅ · AN EVENT WITH NO STATED CONFIDENCE IS NOT AN EVENT AT 0.5. A tick's height and its
     opacity are both functions of `conf`, so the 0.5 that `renderTimeline` substituted until
     2026-11-10 drew the same mark a measured 0.5 draws, and the glyph is what a reader takes in at
     a glance. An imported `ganglior.node-export` may legally carry `conf: null`, which
     `crossnight-envelope.js` validates as "0..1 or null". An absent confidence draws as a dashed
     outline at one fixed height instead, and the hover readout says it too.
     The decision is PURE and exported so the node lane pins the absent case against a measured one
     with no DOM. The arithmetic for a stated confidence is byte-identical to what it replaced. */
  function tickGeom(conf) {
    var has = conf != null && isFinite(conf);
    return has ? { has: true, h: 6 + conf * 18, op: (0.35 + conf * 0.55).toFixed(2), outline: false } : { has: false, h: 14, op: '0', outline: true };
  }
  /* A TAP IS NOT A HOVER. The readout is bound to `mousemove`, and a tick is 2.2 viewBox units wide,
     so a finger could reach no event detail at all (ledger row
     2026-11-08-the-integrator-timeline-readout-is-hover-only). The tap path picks the NEAREST tick
     within a tolerance instead of demanding a direct hit, and it clamps the readout inside the
     viewport, where `clientX + 14` put it off a phone screen at the right edge. Both decisions are
     PURE and exported, so each lane pins them with no DOM. */
  var TL_TAP_TOL_VB = 7;
  function pickTickAt(ticks, vbX, tol) {
    if (!ticks || !ticks.length || !isFinite(vbX)) return null;
    var lim = isFinite(tol) ? tol : TL_TAP_TOL_VB;
    var best = null;
    var bestD = Infinity;
    for (var i = 0; i < ticks.length; i++) {
      var t = ticks[i];
      if (!t || !isFinite(t.cx)) continue;
      var d = Math.abs(t.cx - vbX);
      if (d < bestD) {
        bestD = d;
        best = t;
      }
    }
    /* a tie keeps the earlier tick, because the list is drawn in time order */
    return best && bestD <= lim ? best : null;
  }
  function tipAnchor(x, y, tipW, tipH, vw, vh) {
    var pad = 8;
    var gap = 14;
    var w = isFinite(tipW) ? tipW : 0;
    var h = isFinite(tipH) ? tipH : 0;
    var left = x + gap;
    var top = y + gap;
    if (vw > 0 && left + w > vw - pad) left = x - gap - w;
    if (left < pad) left = pad;
    if (vh > 0 && top + h > vh - pad) top = y - gap - h;
    if (top < pad) top = pad;
    return { left: Math.round(left), top: Math.round(top) };
  }
  function readTicks(svg) {
    var out = [];
    svg.querySelectorAll('.tl-tick').forEach(function (el) {
      var x = parseFloat(el.getAttribute('x'));
      var w = parseFloat(el.getAttribute('width'));
      out.push({ cx: x + (isFinite(w) ? w / 2 : 0), tip: el.getAttribute('data-tip') || '' });
    });
    return out;
  }
  /* The timeline draws three series: one tick lane per node (that node's own input events), the red
     confirmed-apnea markers (a fusion finding, graded by FINDING_EVIDENCE) and the overlap window (a
     counted quantity). Each legend entry carries its disc, so the series is badged, not the caption. */
  function TL_EV_MEASURED() {
    return mrBadge('measured', 'Each tick is an event the node itself recorded, placed on the shared clock — an input event, not a model output.');
  }
  /* ∅ A7 (Tern batch 73) — THE TICK HEIGHT AND THE READOUT ARE THE ONLY PLACES A PER-EVENT
     CONFIDENCE REACHES A READER, and both were bare. `tickGeom` draws the height as `6 + conf*18`
     and the opacity as `0.35 + conf*0.55`, so a reader takes the number in as a glyph before it is
     a figure. The disc grades the stated confidence of the emitting node: that node recorded it, so
     it is `measured`, and no fusion model derived it. The legend states the height rule beside the
     same disc, because a reader cannot otherwise know what the height encodes. */
  function TL_EV_CONF() {
    return mrBadge('measured', 'The tick height and opacity read the stated confidence of the emitting node for that event, and never a fusion output.');
  }
  function renderTimeline(recs, fusion) {
    var box = $('timeline');
    if (!box) return;
    var allDated = recs.filter(function (r) {
      return !r.dateUnknown;
    });
    var undated = recs.filter(function (r) {
      return r.dateUnknown;
    });
    if (!allDated.length) {
      box.innerHTML = emptyState('▦', 'No timeline yet', 'Load 2 or more dated -Dex exports and they line up here on one shared wall-clock — one swimlane per node.');
      return;
    }

    // Cap lanes for legibility + sandbox safety: prefer nodes that participate
    // in an overlap, then fill by event count.
    var overlapUids = {};
    (fusion.pairs || []).forEach(function (p) {
      // `sameNode` is one node's own two files: evidence, never an overlap between nodes.
      if (p.overlap && !p.sameNode) {
        overlapUids[p.an + '|' + p.aWin.startMs] = 1;
      }
    });
    var dated = allDated;
    var capped = 0;
    if (allDated.length > MAX_LANES) {
      var inOverlap = allDated.filter(function (r) {
        var w = D.recWindow(r);
        return (
          w &&
          (fusion.pairs || []).some(function (p) {
            return p.overlap && !p.sameNode && ((p.aWin && p.aWin.startMs === w.startMs) || (p.bWin && p.bWin.startMs === w.startMs));
          })
        );
      });
      var rest = allDated
        .filter(function (r) {
          return inOverlap.indexOf(r) < 0;
        })
        .sort(function (a, b) {
          // ∅ ID-2 A3: an absent count sorts last and never NaN, which would leave the order of
          // every lane beside it to the sort's own implementation.
          return (b.nEvents != null ? b.nEvents : -1) - (a.nEvents != null ? a.nEvents : -1);
        });
      dated = inOverlap.concat(rest).slice(0, MAX_LANES);
      capped = allDated.length - dated.length;
      dated.sort(function (a, b) {
        var wa = D.recWindow(a),
          wb = D.recWindow(b);
        return (wa ? wa.startMs : 0) - (wb ? wb.startMs : 0);
      });
    }

    // global extent
    var t0 = null,
      t1 = null;
    dated.forEach(function (r) {
      var w = D.recWindow(r);
      if (!w) return;
      if (t0 == null || w.startMs < t0) t0 = w.startMs;
      if (t1 == null || w.endMs > t1) t1 = w.endMs;
    });
    dated.forEach(function (r) {
      r.events.forEach(function (e) {
        /* §∅ — an absent stamp is not a bound. `null < t0` is TRUE and `null > t1` is false, so one
           null-stamped event used to pull the whole axis to `null` and then to `Date.now()` below.
           `_eventsFromEnvelope` drops a null stamp today; the axis does not depend on that. */
        if (!(typeof e.tMs === 'number' && isFinite(e.tMs))) return;
        if (e.tMs < t0) t0 = e.tMs;
        if (e.tMs > t1) t1 = e.tMs;
      });
    });
    /* §2.6 — never fall back to now. `Date.now()` stood here and drew every lane against the hour the
       page happened to open, which is a fabricated axis that no reader can tell from a measured one.
       M1 (Tern #11745) MADE THIS ARM REACHABLE: `D.recWindow` is now null for a dated record whose end
       the input never declared, so a bus of nothing but such records has a start and no span. A start
       cannot be stretched into an axis without inventing the end, so the refusal stands and the
       sentence names which half is missing. Those records are listed by the hero under the reason
       `end-unknown`, and by the node chips, so an absent lane is a stated absence. */
    if (t0 == null || t1 == null) {
      var _noEnd = dated.some(function (r) {
        return r.t0Ms != null && !D.recWindow(r);
      });
      var _sub = _noEnd
        ? 'The dated exports declare a start and no end, so there is no span to draw them across. The hero names each one under the reason end-unknown.'
        : 'The dated exports carry no readable start or end, so there is no shared wall-clock to draw them on.';
      box.innerHTML = emptyState('▦', 'No timeline yet', _sub);
      return;
    }
    if (t1 <= t0) t1 = t0 + 3600000;
    var span = t1 - t0;

    var W = 1000,
      padL = 128,
      padR = 24,
      padT = 20,
      laneH = 58,
      laneGap = 12;
    var n = dated.length;
    var innerW = W - padL - padR;
    var axisH = 34;
    var H = padT + n * (laneH + laneGap) + axisH;
    var X = function (ms) {
      return padL + (innerW * (ms - t0)) / span;
    };

    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" class="tl-svg" preserveAspectRatio="xMidYMid meet">';

    // hour gridlines (guarded iteration count)
    var gridStep = chooseGridStep(span);
    while (span / gridStep > 60) gridStep *= 2; // never draw >~60 gridlines
    var g0 = Math.ceil(t0 / gridStep) * gridStep,
      _gi = 0;
    for (var g = g0; g <= t1 && _gi < 200; g += gridStep, _gi++) {
      var gx = X(g);
      svg += '<line x1="' + gx.toFixed(1) + '" y1="' + padT + '" x2="' + gx.toFixed(1) + '" y2="' + (H - axisH) + '" stroke="rgba(255,255,255,.05)" stroke-width="1"/>';
      svg += '<text x="' + gx.toFixed(1) + '" y="' + (H - axisH + 18) + '" class="tl-axis-lbl" text-anchor="middle">' + D.fmtClock(g) + '</text>';
    }

    // overlap shading (union of pairwise CROSS-NODE overlaps — one node's own two files share
    // no timeline with anything, so shading them would draw corroboration that is not there)
    var drewOverlap = false;
    var drewTick = false;
    /* ∅ F2 (Tern batch 127) — A LEGEND NAMES ONLY WHAT THE CHART DREW, the A8 rule below.
       The legend and the zoom hint keyed on the finding TYPE alone, while the band loop also
       requires a finite `tMs`. A fusion holding one stampless confirmed event therefore printed
       the red key and told the reader to click a marker that is not on the axis. Both now ride
       this flag, which the band loop sets after its own guard. */
    var drewBand = false;
    // One group has one opacity, so stretches of many pairs that lie on each other keep one shade.
    svg += '<g opacity=".09">';
    (fusion.pairs || []).forEach(function (p) {
      if (!p.overlap || p.sameNode) return;
      // A named hole is not shared time, so each recorded stretch has its own shade.
      (p.overlap.segments || [[p.overlap.startMs, p.overlap.endMs]]).forEach(function (g) {
        drewOverlap = true;
        var ox = X(g[0]),
          ow = X(g[1]) - ox;
        svg += '<rect x="' + ox.toFixed(1) + '" y="' + padT + '" width="' + Math.max(ow, 1).toFixed(1) + '" height="' + (H - axisH - padT) + '" fill="rgb(61,224,208)"/>';
      });
    });
    svg += '</g>';

    // fused finding bands (vertical, spanning all lanes)
    var laneY = {};
    dated.forEach(function (r, i) {
      laneY[r.uid] = padT + i * (laneH + laneGap);
    });
    (fusion.findings || []).forEach(function (f) {
      if (f.type !== 'confirmed_apnea_event' || f.tMs == null) return;
      drewBand = true;
      var fx = X(f.tMs);
      svg +=
        '<line x1="' +
        fx.toFixed(1) +
        '" y1="' +
        padT +
        '" x2="' +
        fx.toFixed(1) +
        '" y2="' +
        (H - axisH) +
        '" stroke="rgba(255,107,122,.55)" stroke-width="2" class="tl-band tl-band-vis" data-find="' +
        f.tMs +
        '"/>';
      svg +=
        '<line x1="' +
        fx.toFixed(1) +
        '" y1="' +
        padT +
        '" x2="' +
        fx.toFixed(1) +
        '" y2="' +
        (H - axisH) +
        '" stroke="transparent" stroke-width="14" class="tl-band tl-band-hit" data-find="' +
        f.tMs +
        '" style="cursor:pointer"/>';
      svg += '<circle cx="' + fx.toFixed(1) + '" cy="' + (padT - 4) + '" r="3.5" fill="#FF6B7A"/>';
    });

    // lanes
    dated.forEach(function (r, i) {
      var y = padT + i * (laneH + laneGap);
      var cy = y + laneH / 2;
      var col = D.nodeColor(r.node);
      svg += '<rect x="' + padL + '" y="' + y + '" width="' + innerW + '" height="' + laneH + '" rx="7" fill="rgba(255,255,255,.018)" stroke="rgba(255,255,255,.05)"/>';
      // lane label
      svg += '<text x="' + (padL - 12) + '" y="' + (cy - 3) + '" class="tl-lane-node" text-anchor="end" fill="' + col + '">' + esc(nodeLabel(r)) + '</text>';
      svg += '<text x="' + (padL - 12) + '" y="' + (cy + 12) + '" class="tl-lane-date" text-anchor="end">' + esc(r.dateStr || '') + '</text>';
      // window bar
      var w = D.recWindow(r);
      if (w) {
        /* ∅ F3 (Tern batch 127) — A DECLARED WINDOW IS DRAWN, however short. A start that
           equals the end put x1 on x2, and the lane then read like a recording this view never
           received. The overlap rect above already floors its width at one unit, so the bar
           follows the same rule. */
        var wx1 = X(w.startMs),
          wx2 = Math.max(X(w.endMs), wx1 + 1);
        svg += '<line x1="' + wx1.toFixed(1) + '" y1="' + cy + '" x2="' + wx2.toFixed(1) + '" y2="' + cy + '" stroke="' + col + '" stroke-opacity=".18" stroke-width="2"/>';
      }
      // event ticks
      r.events.forEach(function (e) {
        drewTick = true;
        var ex = X(e.tMs);
        var g = tickGeom(e.conf);
        var hasConf = g.has;
        var h = g.h;
        var op = g.op;
        svg +=
          '<rect x="' +
          (ex - 1.1).toFixed(1) +
          '" y="' +
          (cy - h / 2).toFixed(1) +
          '" width="2.2" height="' +
          h.toFixed(1) +
          '" rx="1" fill="' +
          col +
          '" fill-opacity="' +
          op +
          '"' +
          (hasConf ? '' : ' stroke="' + col + '" stroke-opacity=".8" stroke-width=".9" stroke-dasharray="2 1.6"') +
          ' class="tl-tick" ' +
          'data-tip="' +
          esc(D.fmtClock(e.tMs) + ' · ' + e.impulse + ' · conf ' + (hasConf ? e.conf.toFixed(2) + ' (not a probability)' : '—') + ' · ' + r.node) +
          '"/>';
      });
    });

    svg += '<line id="tlCross" class="tl-cross" x1="0" x2="0" y1="' + padT + '" y2="' + (H - axisH) + '" style="display:none"/>';
    svg += '</svg>';
    var legend =
      dated
        .map(function (r) {
          return '<span class="tl-leg">' + TL_EV_MEASURED() + '<span class="tl-leg-dot" style="background:' + D.nodeColor(r.node) + '"></span>' + esc(r.node) + '</span>';
        })
        .join('') +
      (drewBand ? '<span class="tl-leg">' + evBadge('confirmed_apnea') + '<span class="tl-leg-bar"></span>confirmed apnea</span>' : '') +
      /* ∅ A8 (Tern batch 73) — A LEGEND NAMES ONLY WHAT THE CHART DREW. The overlap swatch
         printed on every night, and the shading loop above draws no rect when no cross-node pair
         overlaps, so the key pointed at a band that was not on the axis. */
      (drewOverlap ? '<span class="tl-leg">' + TL_EV_MEASURED() + '<span class="tl-leg-ov"></span>overlap window</span>' : '') +
      /* The bar behind each lane marks the recording window, a measured span like the overlap. */
      '<span class="tl-leg">' +
      TL_EV_MEASURED() +
      '<span class="tl-leg-win"></span>recording window</span>' +
      /* ∅ A7 — the entry rides `drewTick`, so a night that drew no tick states no height rule. */
      (drewTick ? '<span class="tl-leg">' + TL_EV_CONF() + 'tick height and opacity = event conf, which is not a probability</span>' : '');
    /* ∅ A7 — THESE TWO NOTES STAY WITHOUT A DISC BY DECISION (Tern batch 73). Each one counts
       input files this view did not draw: the lanes it capped for legibility, and the nodes with no
       date. A tally of files is not a measurement, so the evidence ladder holds no tier for it. */
    var notes = '';
    if (capped > 0) notes += '<div class="tl-undated">' + capped + ' more recording(s) hidden for legibility — showing overlap-relevant + busiest lanes (' + MAX_LANES + ' max).</div>';
    if (undated.length) notes += '<div class="tl-undated">' + undated.length + ' node(s) excluded from the axis — date unknown, not fabricated.</div>';
    var hasBands = drewBand;
    var toolbar =
      '<div class="tl-toolbar">' +
      '<span class="tl-zoom-label">Zoom</span>' +
      '<button class="tl-zoom-btn" type="button" data-z="out" aria-label="Zoom out">\u2212</button>' +
      '<span class="tl-zoom-val">' +
      _tlZoom.toFixed(1) +
      '\u00d7</span>' +
      '<button class="tl-zoom-btn" type="button" data-z="in" aria-label="Zoom in">+</button>' +
      '<span class="tl-zoom-hint">' +
      (hasBands ? 'hover to scrub the clock · click a red apnea marker for detail · scroll when zoomed' : 'hover to scrub the clock · scroll horizontally when zoomed') +
      '</span>' +
      '</div>';
    box.innerHTML = toolbar + '<div class="tl-legend">' + legend + '</div><div class="tl-scroll">' + svg + '</div>' + '<div id="tlDetail" class="tl-detail" style="display:none"></div>' + notes;
    var meta = { t0: t0, span: span, padL: padL, padR: padR, innerW: innerW, W: W, fusion: fusion };
    var svgEl = box.querySelector('svg');
    if (svgEl) svgEl.style.width = _tlZoom * 100 + '%';
    bindTimeline(box, meta);
  }

  function chooseGridStep(span) {
    var H = 3600000;
    if (span <= 2 * H) return 0.5 * H;
    if (span <= 8 * H) return H;
    if (span <= 24 * H) return 2 * H;
    return 6 * H;
  }

  function ensureTip() {
    return (
      $('tlTip') ||
      (function () {
        var t = document.createElement('div');
        t.id = 'tlTip';
        t.className = 'tl-tip';
        document.body.appendChild(t);
        return t;
      })()
    );
  }
  function bindTimeline(box, meta) {
    var svg = box.querySelector('svg');
    if (!svg) return;
    var tip = ensureTip();
    var cross = svg.querySelector('#tlCross');
    // unified scrub: crosshair + live wall-clock readout; tick detail when over a tick
    svg.addEventListener('mousemove', function (ev) {
      var r = svg.getBoundingClientRect();
      var scale = r.width / meta.W;
      var vbX = (ev.clientX - r.left) / scale;
      vbX = Math.max(meta.padL, Math.min(meta.W - meta.padR, vbX));
      if (cross) {
        cross.setAttribute('x1', vbX.toFixed(1));
        cross.setAttribute('x2', vbX.toFixed(1));
        cross.style.display = 'block';
      }
      var frac = (vbX - meta.padL) / meta.innerW;
      var ms = meta.t0 + frac * meta.span;
      var tickTip = ev.target && ev.target.getAttribute && ev.target.getAttribute('data-tip');
      /* ∅ A7 — the tick readout carries the conf disc; the bare clock scrub is Clock-Contract
         display metadata, so it owes none. */
      tip.innerHTML = tickTip ? TL_EV_CONF() + esc(tickTip) : '<b>' + esc(D.fmtClock(ms)) + '</b> · ' + esc(D.fmtDate(ms));
      tip.style.display = 'block';
      tip.style.left = ev.clientX + 14 + 'px';
      tip.style.top = ev.clientY + 14 + 'px';
    });
    svg.addEventListener('mouseleave', function () {
      tip.style.display = 'none';
      if (cross) cross.style.display = 'none';
    });
    // click a fused-finding band → detail panel; any other tap → the nearest event's readout
    svg.addEventListener('click', function (ev) {
      var el = ev.target;
      if (el && el.classList && el.classList.contains('tl-band')) {
        showFindingDetail(box, meta.fusion, +el.getAttribute('data-find'));
        return;
      }
      var r = svg.getBoundingClientRect();
      var scale = r.width / meta.W;
      var vbX = scale > 0 ? (ev.clientX - r.left) / scale : NaN;
      var hit = pickTickAt(readTicks(svg), vbX, TL_TAP_TOL_VB);
      if (!hit) {
        tip.style.display = 'none';
        if (cross) cross.style.display = 'none';
        return;
      }
      tip.innerHTML = TL_EV_CONF() + esc(hit.tip);
      tip.style.display = 'block';
      var pos = tipAnchor(ev.clientX, ev.clientY, tip.offsetWidth, tip.offsetHeight, window.innerWidth || 0, window.innerHeight || 0);
      tip.style.left = pos.left + 'px';
      tip.style.top = pos.top + 'px';
      if (cross) {
        cross.setAttribute('x1', hit.cx.toFixed(1));
        cross.setAttribute('x2', hit.cx.toFixed(1));
        cross.style.display = 'block';
      }
    });
    // horizontal zoom (widens the SVG; .tl-scroll scrolls). Zoom persists across re-renders.
    box.querySelectorAll('.tl-zoom-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        _tlZoom = b.dataset.z === 'in' ? Math.min(8, _tlZoom * 1.5) : Math.max(1, _tlZoom / 1.5);
        svg.style.width = _tlZoom * 100 + '%';
        var v = box.querySelector('.tl-zoom-val');
        if (v) v.textContent = _tlZoom.toFixed(1) + '\u00d7';
      });
    });
  }
  function showFindingDetail(box, fusion, tMs) {
    var det = box.querySelector('#tlDetail');
    if (!det) return;
    box.querySelectorAll('.tl-band-vis.active').forEach(function (b) {
      b.classList.remove('active');
    });
    var vis = box.querySelector('.tl-band-vis[data-find="' + tMs + '"]');
    if (vis) vis.classList.add('active');
    var f = (fusion.findings || []).filter(function (x) {
      return x.tMs === tMs;
    })[0];
    if (!f) {
      det.style.display = 'none';
      det.innerHTML = '';
      return;
    }
    var badge = evBadge(TYPE_EV[f.type] || '');
    var tags = (f.nodes || [])
      .map(function (n) {
        var base = n.split(' ')[0];
        return '<span class="fc-tag" style="--c:' + D.nodeColor(base) + '">' + esc(n) + '</span>';
      })
      .join('');
    det.innerHTML =
      '<div class="tld-head">' +
      badge +
      '<b>' +
      esc(f.type.replace(/_/g, ' ')) +
      '</b>' +
      '<span class="tld-meta">' +
      esc(D.fmtDateTime(f.tMs)) +
      ' · conf ' +
      (f.conf != null ? f.conf.toFixed(2) + ' (not a probability)' : '\u2014') +
      '</span>' +
      '<button class="tld-x" type="button" aria-label="Close">\u2715</button></div>' +
      '<div class="tld-tags">' +
      tags +
      '</div>' +
      (f.note ? '<div class="tld-note">' + esc(f.note) + '</div>' : '');
    det.style.display = 'block';
    var x = det.querySelector('.tld-x');
    if (x)
      x.addEventListener('click', function () {
        det.style.display = 'none';
        if (vis) vis.classList.remove('active');
      });
  }

  /* ── findings cards ──────────────────────────────────────────────────── */
  function renderFindings(fusion) {
    var box = $('findings');
    if (!box) return;
    if (!fusion || !fusion.anyOverlap) {
      box.innerHTML = emptyState(
        '◈',
        'No fused findings yet',
        "Fusion needs overlapping recordings. Once two or more nodes share a time window, cross-signal findings appear here — each node's own events still show on the timeline."
      );
      return;
    }
    var cards = [];
    var a = fusion.apnea;
    if (a) {
      cards.push(
        findingCard(
          'Confirmed apnea events',
          '#FF6B7A',
          '<div class="fc-big">' +
            a.findings.length +
            '<span class="fc-unit"> events · index ' +
            // ∅ A1 — the card printed the index with no reportability check, so a withheld figure read
            // as a measurement. It now prints the dash and the reason, from the same reader as the KPI.
            (_ahiText(a).why == null ? a.confirmedAHI + '/h' : '— · ' + _ahiText(a).why) +
            '</span></div>',
          'Each is an OxyDex O₂ desaturation matched to an ECGDex/PpgDex autonomic surge inside a directional window (surge −' +
            fusion.matchWindow.leadMaxSec +
            's…+' +
            fusion.matchWindow.trailMaxSec +
            's vs the nadir). ' +
            'Matched ' +
            a.matched.desat +
            '/' +
            a.total.desat +
            ' desaturations and ' +
            a.matched.surge +
            '/' +
            a.total.surge +
            ' surges. ' +
            'Unmatched desats (' +
            a.unmatched.desat.length +
            ') may be central / low-arousal; unmatched surges (' +
            a.unmatched.surge.length +
            ') may be non-respiratory arousals.' +
            (a.desatsLeftOut ? ' ' + _leftOutText(a.desatsLeftOut) + '. They are in no count of this card.' : ''),
          /* ∅ N1 (Tern batch 87) — A TAG NAMES THE NODE THAT ANSWERED. The literal pair read
             "OxyDex + ECGDex" on every night, and `integrator-dsp.js` builds each finding's own
             pair as `[d.node, s.node]`. A night whose surge came from PpgDex therefore carried a
             tag for a node that contributed nothing. The tags now come from the findings this
             card counts, and a card over no finding names nobody. */
          _findingNodes(a.findings),
          'confirmed_apnea',
          a.findings.length
        )
      );
      if (a.apneaAuthority) {
        var aa = a.apneaAuthority;
        var comp = aa.components || {};
        var compBits = [];
        if (comp.central != null) compBits.push('central ' + comp.central);
        if (comp.obstructive != null) compBits.push('obstructive ' + comp.obstructive);
        if (comp.hypopnea != null) compBits.push('hypopnea ' + comp.hypopnea);
        var several = _deviceAhiNights(aa);
        var recon =
          aa.ahi == null
            ? ''
            : several
              ? aa.nights.length +
                ' CPAP nights share time with this oximetry night: ' +
                several +
                '. The figure is the night with the most common time, and it is not reconciled with the confirmed index.'
              : aa.confirmedIndex != null
                ? 'The confirmed index (' + aa.confirmedIndex + '/h, desaturating obstructive events) ' + _apneaGapText(aa).sentence
                : /* ∅ A1 — three different answers wore one sentence. A null confirmed index now means one of
                 three things, and the reader is told which: nothing overlapped, nothing could confirm,
                 or the figure did not clear the chance null and is withheld from the reconciliation. */
                  a.confirmedAHIReason === 'no-surge-population'
                  ? 'The overlap held no autonomic surge, so no desaturation could be confirmed and there is nothing to reconcile; the device figure stands alone.'
                  : a.confirmedAHIReason === 'overlap-length-unknown'
                    ? 'The length of the shared time is not known, so there is no confirmed index to reconcile; the device figure stands alone.'
                    : a.confirmedAHI != null
                      ? 'The confirmed index (' + a.confirmedAHI + '/h) did not clear the chance null, so it is withheld from this reconciliation; the device figure stands alone.'
                      : 'No desat⟷surge confirmation overlapped this night; the device figure stands alone as the apnea reference.';
        cards.push(
          findingCard(
            'Device-scored AHI (reference)',
            '#14B8A6',
            aa.ahi == null
              ? '<div class="fc-big fc-na">N/A</div>'
              : '<div class="fc-big">' + aa.ahi + '<span class="fc-unit">/h · ' + aa.node + (aa.therapyHours != null ? ' · ' + aa.therapyHours + ' h' : '') + '</span></div>',
            aa.ahi == null
              ? 'No device AHI for this night: ' + _deviceAhiWhy(aa) + '.'
              : 'Firmware-scored on the PAP device itself — the strongest single apnea truth on the bus, used here as the clinical reference.' +
                  (compBits.length ? ' Components: ' + compBits.join(' · ') + '/h.' : '') +
                  (_deviceAhiStop(aa) ? ' ' + _deviceAhiStop(aa) + '.' : '') +
                  ' ' +
                  recon,
            [aa.node],
            'device_ahi'
          )
        );
      }
    }
    var p = fusion.positional;
    if (p) {
      cards.push(
        findingCard(
          'Positional apnea',
          // the informational hue this file already uses, for the state that measured nothing
          p.positional == null ? '#8FB8FF' : p.positional ? '#FFB84D' : '#3DE0D0',
          p.available
            ? '<div class="fc-big">' + _posRatePair(p.byBodyPosition) + (p.byBodyPosition ? '<span class="fc-unit"> events/h, back / other</span>' : '') + '</div>'
            : '<div class="fc-big fc-na">N/A</div>',
          p.note +
            _posRateDetail({
              byBodyPosition: p.byBodyPosition,
              bySensorDirection: p.bySensorDirection,
              eventsNoPosition: p.eventsNoPosition,
              hoursNoPosition: p.hoursNoPosition,
              rateRatio: p.rateRatio,
              rateRatioLo: p.rateRatioLo,
              rateRatioHi: p.rateRatioHi,
              eventSpread: p.eventSpread,
              supineRate: p.supineRate
            }),
          /* ∅ N1 — THE TAG FOLLOWS THE SOURCE THE DSP ACTUALLY READ. The literal said
             `ECGDex (ACC)` on every night, and `labelPositionalApnea` falls through a precedence of
             three nodes: the chest strap, then the MotionDex IMU, then a limb-worn optical ACC. A
             night placed by MotionDex therefore credited a node that measured no posture. The DSP
             publishes `postureSource`, so the card reads it. An unavailable block names nobody. */
          _POSTURE_TAG[p.postureSource] ? [_POSTURE_TAG[p.postureSource]] : [],
          'positional_apnea'
        )
      );
    }
    var ag = fusion.autoGly;
    if (ag) {
      var wp = (ag.pairs || []).filter(function (p) {
        return p.windowed;
      });
      var wnote = '';
      if (wp.length) {
        var covs = wp
          .map(function (p) {
            return p.coverage;
          })
          .filter(function (v) {
            return v != null;
          });
        var medCov = covs.length ? median(covs) : null;
        wnote =
          " Glucose variability is computed on each night's EXACT overlap window" +
          (medCov != null ? ' (median coverage ' + Math.round(medCov * 100) + '%)' : '') +
          ', not the whole 30-day wear — windowing lives here at the fusion layer.';
      }
      cards.push(
        findingCard(
          'Autonomic ⟷ glycemic',
          '#FFB84D',
          '<div class="fc-big">' + (ag.r != null ? ag.r : '—') + '<span class="fc-unit"> ' + esc(_agUnit(ag)) + '</span></div>',
          ag.note + _agPopulation(ag) + wnote + ' Closes the reserved handshake both nodes stub (GlucoDex.glucose_autonomic_correlation ↔ ECGDex.glucoseCorrelation).',
          ['ECGDex', 'GlucoDex'],
          'auto_glycemic'
        )
      );
    }
    var hv = fusion.hrv;
    if (hv) {
      hv.blocks.forEach(function (b) {
        cards.push(
          findingCard(
            'HRV consensus · ' + b.window,
            hrvConsensusTone(b.qc),
            hrvConsensusBig(b.divergencePct),
            b.note + ' Sources: ' + b.nodes.join(', ') + '.',
            b.nodes,
            /* ONE TIER DOWN while a source is compared across sites (§\ud83c\udfab: the grade follows the
               premise, and the premise here is the axis's calibration site). */
            b.axisCaveats ? 'hrv_consensus_cross_site' : 'hrv_consensus'
          )
        );
        if (b.tch) {
          // reference-free per-sensor error (three-cornered hat) — §5
          cards.push(
            findingCard(
              (b.tch.pseudo ? 'Per-sensor error (pseudo-TCH) · ' : 'Per-sensor error (TCH) · ') + b.window,
              '#8FB8FF',
              tchBars(b),
              tchNote(b),
              Object.keys(b.tch.sigma2),
              b.tch.pseudo ? 'tch_error_pseudo' : 'tch_error'
            )
          );
        }
        if (b.tchHR) {
          // HR-hat — reference-free per-sensor HR error (ECG+PPG+Oxy) — FU-II §3
          cards.push(
            findingCard(
              (b.tchHR.pseudo ? 'Per-sensor HR error (pseudo-TCH) · ' : 'Per-sensor HR error (TCH) · ') + b.window,
              '#8FB8FF',
              tchBars(b, 'hr'),
              tchNote(b, 'hr'),
              Object.keys(b.tchHR.sigma2),
              b.tchHR.pseudo ? 'tch_error_pseudo' : 'tch_error'
            )
          );
        }
      });
    }
    var pb = fusion.periodicBreathing;
    if (pb && pb.blocks) {
      pb.blocks.forEach(function (b) {
        cards.push(
          findingCard(
            'Periodic breathing · ' + b.window,
            '#FFB84D',
            // ∅ F4 (Tern batch 93) — the same dash the KPI prints; see the comment on that tile.
            '<div class="fc-big">' + (b.nObservers != null ? b.nObservers : '—') + '<span class="fc-unit"> signals agree</span></div>',
            b.note,
            b.observerNodes,
            'periodic_breathing'
          )
        );
      });
    }
    /* ∅ F1 (Tern batch 93) — EVERY GRADED FINDING EARNS A CARD. This function built its cards
       from five fusion BLOCKS and never read `fusion.findings`, so `staging_disagreement` and
       `sleep_wake_unreconciled` reached the table at the foot of the page and nowhere else. Worse,
       the empty state below then declared "no findings" over a fusion that held one. The loop runs
       over every finding whose type no block above draws, and `TYPE_EV` already grades both. */
    var BLOCK_DRAWN_TYPES = {
      confirmed_apnea_event: 1,
      glucose_autonomic_correlation: 1,
      periodic_breathing: 1
    };
    (fusion.findings || []).forEach(function (f) {
      if (!f || BLOCK_DRAWN_TYPES[f.type]) return;
      cards.push(
        findingCard(
          FINDING_TITLE[f.type] || String(f.type),
          '#FFB84D',
          '<div class="fc-big">' + (f.tMs != null ? D.fmtClock(f.tMs) : '—') + '<span class="fc-unit"> ' + (f.tMs != null ? 'wall clock' : 'no stamp') + '</span></div>',
          f.note || '',
          f.nodes,
          TYPE_EV[f.type] || ''
        )
      );
    });
    if (!cards.length) {
      /* ∅ A2 (Tern batch 73) — "A CLEAN NIGHT" IS A FINDING, and this branch had measured
         nothing. An empty list over hundreds of events says the rules found nothing. Over zero
         events it says nothing reached them, and the old copy offered a clean night as the first
         reading of both. `window.nEventsInWindow` is the count the fusion examined. */
      var nIn = fusion.window ? fusion.window.nEventsInWindow : null;
      box.innerHTML =
        nIn === 0
          ? emptyState(
              '◈',
              'No events to fuse in the overlap',
              'The overlap window holds 0 events, so the fusion rules scored nothing. Load a night whose nodes recorded events inside one shared window.'
            )
          : emptyState(
              '◈',
              'No findings across ' + (nIn == null ? 'the overlap' : nIn + ' events in the overlap'),
              nIn == null
                ? 'The fusion rules ran across the overlap and nothing crossed threshold. The window carries no bounds, so this view cannot count what it examined.'
                : 'The fusion rules ran across the overlap and nothing crossed threshold, so these signals do not corroborate each other.'
            );
      return;
    }
    var lg = window.MetricRegistry && MetricRegistry.legend ? '<div class="fc-legend">' + MetricRegistry.legend({}) + '</div>' : '';
    box.innerHTML = lg + cards.join('');
  }
  /* §∅ — A BLOCK THAT COMPARED NOTHING IS NOT AN AGREEMENT. `integrator-dsp.js` publishes
     `divergencePct: null` with `qc: 'incomparable'` when no metric is shared by the two sources, and
     a bare `+ '%'` printed that absence as "null%" under the agreement hue. `0` is a measured
     divergence on this axis; a block that compared nothing is not. Both halves are pure, so both
     test lanes pin them with no DOM. */
  function hrvConsensusTone(qc) {
    return qc === 'incomparable' || qc === 'low-quality' || qc === 'one-device' ? '#9AA4B2' : qc === 'divergent' ? '#FF6B7A' : '#39D98A';
  }
  function hrvConsensusBig(pct) {
    return '<div class="fc-big">' + (pct != null ? pct + '%' : '\u2014') + '<span class="fc-unit"> max divergence</span></div>';
  }
  /* ∅ N1 — the union of the nodes the findings themselves name, in first-seen order. An
     empty list draws no tag, which is the honest face of a card that counts no finding. */
  function _findingNodes(findings) {
    var seen = {},
      out = [];
    (findings || []).forEach(function (f) {
      (f.nodes || []).forEach(function (n) {
        if (n == null || seen[n]) return;
        seen[n] = 1;
        out.push(n);
      });
    });
    return out;
  }
  /* ∅ N1 — a readable title for a finding type the five blocks do not carry. The map holds the
     two types `integrator-dsp.js` publishes with no block; the fallback prints the type itself
     rather than invent a name for one this file has never seen. */
  var FINDING_TITLE = {
    staging_disagreement: 'Staging disagreement',
    sleep_wake_unreconciled: 'Sleep and wake unreconciled'
  };
  /* ∅ N1 — the three posture sources `labelPositionalApnea` can report, each named as the
     node that carries the sensor. A source this map does not hold draws no tag. */
  var _POSTURE_TAG = {
    'chest-acc': 'ECGDex (ACC)',
    'motion-acc': 'MotionDex (IMU)',
    'limb-acc': 'PpgDex (ACC)'
  };
  /* The rate in each position (#29778). An absent rate prints a dash, never a 0. */
  function _posRateOf(g) {
    return g && g.perHour != null ? String(g.perHour) : '—';
  }
  function _posRatePair(groups) {
    return groups ? _posRateOf(groups.supine) + ' / ' + _posRateOf(groups.other) : '—';
  }
  function _posRatioText(p) {
    if (p.rateRatioLo == null) return 'ratio not measured';
    var range = p.rateRatioHi != null ? '95 % range ' + p.rateRatioLo + ' to ' + p.rateRatioHi : '95 % range from ' + p.rateRatioLo + ', no upper limit';
    return (p.rateRatio != null ? 'ratio ' + p.rateRatio + ', ' : '') + range;
  }
  function _posRateDetail(p) {
    var g = p.byBodyPosition || p.bySensorDirection;
    if (!g) return '';
    var one = function (name, x) {
      return x.events || x.hours ? name + ' ' + x.events + ' events in ' + x.hours + ' h' : '';
    };
    var parts = [
      one(p.byBodyPosition ? 'back' : 'sensor face up', g.supine),
      one(p.byBodyPosition ? 'side or front' : 'sensor on its side or face down', g.other),
      one(p.byBodyPosition ? 'upright (not compared)' : 'sensor upright', g.upright),
      one('direction not named', g.notNamed),
      p.eventsNoPosition || p.hoursNoPosition ? 'no position ' + p.eventsNoPosition + ' events in ' + p.hoursNoPosition + ' h' : ''
    ].filter(Boolean);
    return (
      (p.rateRatioLo != null ? ' Rate on the back over the other rate: ' + _posRatioText(p) + ' (spread of the events ' + p.eventSpread + ').' : '') +
      (parts.length ? ' Counts: ' + parts.join(' · ') + '.' : '') +
      (p.supineRate != null ? ' Share of the events that are supine: ' + Math.round(p.supineRate * 100) + '%. It decides nothing.' : '')
    );
  }
  /* IC-1b F1 (Tern batch 206, report 258) — THE CARD PRINTED A DASH AND THE WORD "directional".
     A reader could not tell which of the three absences the fusion met, and the prose note carried
     that distinction in a form no consumer can read. `fuseAutonomicGlycemic` publishes a `reason`
     token now, and these are its words. An unknown token prints itself, never a default phrase. */
  var IC_AG_REASON = {
    'no-glucose-cv': 'no glucose CV',
    'no-autonomic-slope': 'no autonomic slope',
    'no-paired-slope-and-cv': 'no night carried both',
    'no-spread': 'one value is the same on each night'
  };
  function _agUnit(ag) {
    if (ag.r != null) return 'r';
    if (ag.reason === 'too-few-nights') return 'too few nights: ' + ag.nNights + ' of 3';
    return IC_AG_REASON[ag.reason] || ag.reason || 'reason not stated';
  }
  /* The populations the two arms ran over. A count with no population is the shape CLAUDE.md §∅
     asks a reader to flag, and `n` alone named only the Pearson denominator. */
  function _agPopulation(ag) {
    if (ag.nPairs == null) return '';
    return (
      ' Measured over ' +
      ag.nPairs +
      (ag.nPairs === 1 ? ' overlapping pair of files: ' : ' overlapping pairs of files: ') +
      ag.nSlope +
      ' carried an autonomic slope, ' +
      ag.nGlucose +
      ' a glucose CV. ' +
      ag.nNights +
      (ag.nNights === 1 ? ' night' : ' nights') +
      ' had both.'
    );
  }
  /* IC-1b F2 (Tern batch 206, report 258) — A CARD OVER NO FINDING CANNOT CARRY A GRADE. The disc
     printed unconditionally, so a card counting 0 confirmed events still showed an evidence tier for
     findings that do not exist. `_findingNodes` already makes such a card name nobody (∅ N1). The
     tier is a fact about the metric, so the registry entry stays right; what is absent is the finding
     to grade. The card prints that in words, the way IC-1 229 F1 rules for an unstated tier, because
     §🎫 reads an unbadged number as a bug of wrong-unit severity. `nFindings` is the LAST parameter
     and optional, so every existing caller keeps its disc unchanged. */
  function findingCard(title, color, big, note, nodes, evKey, nFindings) {
    var tags = (nodes || [])
      .map(function (n) {
        var base = n.split(' ')[0];
        return '<span class="fc-tag" style="--c:' + D.nodeColor(base) + '">' + esc(n) + '</span>';
      })
      .join('');
    var badge =
      nFindings === 0
        ? '<span class="ev-none" title="The card counts no finding, so there is nothing here to grade. The metric keeps its stated tier.">no finding to grade</span>'
        : evKey
          ? evBadge(evKey)
          : '';
    return (
      '<div class="finding-card chart-card" style="--card-accent:' +
      color +
      '">' +
      '<div class="fc-head"><h4>' +
      esc(title) +
      (badge ? '<span class="ev-corner">' + badge + '</span>' : '') +
      '</h4><div class="fc-tags">' +
      tags +
      '</div></div>' +
      big +
      '<p class="fc-note">' +
      esc(note) +
      '</p></div>'
    );
  }
  /* three-cornered-hat card body — per-sensor σ bars (noisiest first, culprit flagged)
     + inverse-variance reconciled level. which: undefined/'rmssd' → block.tch (RMSSD, ms);
     'hr' → block.tchHR (HR-hat, bpm). (INTEGRATOR-THREE-CORNERED-HAT §5 / FU-II §3) */
  /* A NODE NAME IS NOT A SENSOR (owner ruling 2026-09-13: the site is part of a recording's
     identity). Two optical recordings of one night both read `PpgDex`, so a reader of the node chips
     or the timeline lanes could not tell a forehead headband from a wrist strap, and a Muse night
     carried no name anywhere on the fused page. The site now rides the label when the EXPORT carried
     one. A record whose site came from the Integrator's own `|| 'wrist'` default
     (`siteSource: 'integrator-default'`) keeps the bare node name: that default exists to protect the
     dedupe rule, and an inference of this layer is not an observation to print. */
  function nodeLabel(r) {
    var site = D.siteIdent ? D.siteIdent(r) : null;
    return site ? r.node + ' \u00B7 ' + site : r.node;
  }
  /* ∅ F1 (Tern batch 188, #12607) — THE RECONCILED MEAN NAMES ITS POPULATION. The hat weighs only
     the series-bearing corners, while the card above lists every source in the block, so one figure
     read as an average of four values when it averaged three. Pure and exported, so the card text is
     pinned with no DOM. An unreported count draws no phrase at all, rather than a fabricated
     "over N of N"; an empty exclusion list draws none either. */
  function reconciledSub(rm, t) {
    // the hat gives equal weights when it cannot tell the sensors apart
    var untested = t && t.culpritReason === 'separation-not-testable';
    var out =
      t && t.weightsBasis === 'equal' ? (untested ? 'equal weights, the data cannot test if the sensors are separable' : 'equal weights, the sensors are not separable') : 'inverse-variance weighted';
    if (!rm) return out;
    if (rm.weightedMeanN != null && rm.weightedMeanOf != null) out += ', over ' + rm.weightedMeanN + ' of ' + rm.weightedMeanOf + ' sources';
    if (rm.weightedMeanExcluded && rm.weightedMeanExcluded.length)
      out +=
        '; no weight for ' +
        rm.weightedMeanExcluded
          .map(function (x) {
            return x.node + ' (' + x.reason + ')';
          })
          .join(', ');
    return out;
  }
  function tchBars(b, which) {
    var isHR = which === 'hr',
      t = isHR ? b.tchHR : b.tch;
    if (!t || !t.sigma2) return '';
    var keys = Object.keys(t.sigma2),
      sig = {},
      max = 0;
    /* ∅ F3 (Tern batch 93) — `Math.sqrt(null)` IS 0, AND 0 IS A LEGAL SIGMA. A sensor whose
       variance the hat could not solve therefore read as the most precise one in the night, and it
       also owned the bar scale. The square root now runs only over a finite, non-negative variance.
       An absent sigma stays null, it sets no `max`, it draws no bar, and it sorts last. */
    keys.forEach(function (k) {
      var v = t.sigma2[k];
      var s = t.sigma && t.sigma[k] != null ? t.sigma[k] : typeof v === 'number' && isFinite(v) && v >= 0 ? Math.sqrt(v) : null;
      sig[k] = s;
      if (s != null && s > max) max = s;
    });
    keys.sort(function (a, c) {
      if (sig[a] == null) return sig[c] == null ? 0 : 1;
      if (sig[c] == null) return -1;
      return sig[c] - sig[a];
    });
    var rows = keys
      .map(function (k) {
        // ∅ F3 — a null sigma draws no bar at all, rather than a floored 4 % that reads as a figure.
        var pct = sig[k] != null && max > 0 ? Math.max(4, Math.round((sig[k] / max) * 100)) : 0;
        var base = k.split(' ')[0],
          isC = k === t.culprit;
        return (
          '<div class="tch-row' +
          (isC ? ' tch-culprit' : '') +
          '">' +
          '<span class="tch-node" style="--c:' +
          D.nodeColor(base) +
          '">' +
          esc(k) +
          (isC ? ' \u25B2' : '') +
          '</span>' +
          '<span class="tch-bar"><i style="width:' +
          pct +
          '%;background:' +
          D.nodeColor(base) +
          '"></i></span>' +
          '<span class="tch-val mono">\u03C3\u2009' +
          (t.unresolved && t.unresolved.indexOf(k) >= 0 ? 'not resolved' : sig[k] != null ? sig[k].toFixed(1) : '\u2014') +
          '</span></div>'
        );
      })
      .join('');
    var wm = isHR
      ? b.hrReconciled != null
        ? '<div class="tch-recon">Reconciled HR <b class="mono">' + b.hrReconciled + ' bpm</b> <span class="tch-recon-sub">' + reconciledSub(null, t) + '</span></div>'
        : ''
      : b.rmssd && b.rmssd.weightedMean != null
        ? '<div class="tch-recon">Reconciled RMSSD <b class="mono">' + b.rmssd.weightedMean + ' ms</b> <span class="tch-recon-sub">' + reconciledSub(b.rmssd, t) + '</span></div>'
        : '';
    return '<div class="tch-block">' + rows + '</div>' + wm + tchGridNote(t) + tchTauSpark(b, which);
  }
  /* Which sensors were compared on windows that do not open together. The hat pairs each sensor's
     5-min window with the nearest common one, and a file computed on its own can stand up to 150 s
     from it. Nothing to say when every sensor stands on the common grid. A night with no common window
     says so with its reason: the 5-min values are then paired by clock time alone. */
  var TCH_NO_WINDOW = {
    'window-lost-in-scrub': 'the export lost its computed window when it was shared. Export the night again.',
    'leg-states-no-window': 'a sensor file states no computed window. The 5-min values are paired by clock time.',
    'no-overlap': 'the computed windows share no time.'
  };
  function tchGridNote(t) {
    if (t && t.commonWindowReason) return '<div class="tch-recon tch-recon-sub">No common window for the sensors: ' + esc(TCH_NO_WINDOW[t.commonWindowReason] || t.commonWindowReason) + '</div>';
    var off = t && t.gridOffsetSec;
    if (!off) return '';
    var far = Object.keys(off).filter(function (k) {
      return off[k] != null && Math.abs(off[k]) >= 1;
    });
    if (!far.length) return '';
    return (
      '<div class="tch-recon tch-recon-sub">5-min windows do not open together: ' +
      far
        .map(function (k) {
          return esc(k) + ' ' + (off[k] > 0 ? '+' : '\u2212') + Math.round(Math.abs(off[k])) + '\u2009s';
        })
        .join(', ') +
      '</div>'
    );
  }
  /* τ-curve sparkline — per-sensor Allan deviation vs averaging time (§3). One
     node-coloured polyline per sensor on a shared y-scale; lower = steadier at that
     timescale. Null points (short series / negative split) break the line into
     segments; a lone finite point renders as a dot. */
  function tchTauSpark(b, which) {
    var _t = which === 'hr' ? b.tchHR : b.tch;
    var a = _t && _t.allan;
    if (!a || !a.adev) return '';
    var nodes = Object.keys(a.adev),
      taus = a.tausMin || a.taus || [];
    if (!taus.length) return '';
    var maxV = 0,
      any = false;
    nodes.forEach(function (k) {
      (a.adev[k] || []).forEach(function (v) {
        if (v != null && isFinite(v)) {
          any = true;
          if (v > maxV) maxV = v;
        }
      });
    });
    if (!any || maxV <= 0) return '';
    var W = 240,
      H = 54,
      padL = 6,
      padR = 6,
      padT = 8,
      padB = 16,
      iw = W - padL - padR,
      ih = H - padT - padB,
      n = taus.length;
    var xAt = function (i) {
      return padL + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
    };
    var yAt = function (v) {
      return padT + (1 - v / maxV) * ih;
    };
    var lines = nodes
      .map(function (k) {
        var base = k.split(' ')[0],
          col = D.nodeColor(base),
          segs = [],
          cur = [];
        (a.adev[k] || []).forEach(function (v, i) {
          if (v != null && isFinite(v)) {
            cur.push(xAt(i).toFixed(1) + ',' + yAt(v).toFixed(1));
          } else if (cur.length) {
            segs.push(cur);
            cur = [];
          }
        });
        if (cur.length) segs.push(cur);
        return segs
          .map(function (pts) {
            if (pts.length > 1) return '<polyline points="' + pts.join(' ') + '" fill="none" stroke="' + col + '" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" opacity="0.9"/>';
            var xy = pts[0].split(',');
            return '<circle cx="' + xy[0] + '" cy="' + xy[1] + '" r="1.8" fill="' + col + '"/>';
          })
          .join('');
      })
      .join('');
    var xlabs = taus
      .map(function (t, i) {
        return '<text x="' + xAt(i).toFixed(1) + '" y="' + (H - 4) + '" text-anchor="middle" class="tch-tau-lab">' + t + 'm</text>';
      })
      .join('');
    return (
      '<div class="tch-tau"><div class="tch-tau-cap">Allan deviation vs averaging time \u2014 lower = steadier at that timescale</div>' +
      '<svg viewBox="0 0 ' +
      W +
      ' ' +
      H +
      '" class="tch-tau-svg" role="img" aria-label="Per-sensor Allan deviation across averaging times">' +
      lines +
      xlabs +
      '</svg></div>'
    );
  }
  // two significant digits below 10: a good heart-rate sensor has σ² well under 1 bpm², and that is not 0
  function _sig2(v) {
    return v >= 10 ? Math.round(v) : +v.toPrecision(2);
  }
  function tchNote(b, which) {
    var isHR = which === 'hr',
      t = isHR ? b.tchHR : b.tch;
    if (!t) return '';
    var u = isHR ? 'bpm' : 'ms';
    var nn = Object.keys(t.sigma2).length;
    return (
      (t.culprit != null
        ? t.culprit + ' carries the largest error variance (\u03C3\u00B2\u2248' + _sig2(t.sigma2[t.culprit]) + ' ' + u + '\u00B2)'
        : t.culpritReason === 'separation-not-testable'
          ? 'The data cannot test if the three sensors are separable at n = ' + t.n + ', so no sensor is named'
          : 'The three sensors are not separable at n = ' + t.n + ': the sensor with the largest error variance is not separate from both others, so no sensor is named') +
      ' across ' +
      nn +
      ' co-recorded sites over ' +
      t.n +
      ' epochs' +
      (t.rho ? ' (common-mode \u03C1=' + t.rho + ', ' + t.method + ')' : ' (' + t.method + ')') +
      '. Reference-free three-cornered hat \u2014 estimates precision, not trueness; a bias shared by all three is invisible.' +
      (t.quietOrderUncertain
        ? ' Trust the culprit and its \u03C3\u00B2; the two quieter sensors (' +
          (t.quietSensors || []).join(', ') +
          ') are both low and their relative order is uncertain (reference-free TCH determines quiet sensors poorly).'
        : '')
    );
  }

  /* ── full findings table ─────────────────────────────────────────────── */
  function renderTable(fusion) {
    var box = $('findTable');
    if (!box) return;
    var rows = fusion && fusion.findings ? fusion.findings : [];
    if (!rows.length) {
      box.innerHTML = emptyState('≣', 'Nothing to tabulate yet', 'Confirmed findings are listed here with their wall-clock time, type, confidence and source events.');
      return;
    }
    var body = rows
      .map(function (f) {
        return (
          '<tr><td class="mono">' +
          (f.tMs != null ? D.fmtDateTime(f.tMs) : '—') +
          '</td>' +
          '<td>' +
          evBadge(TYPE_EV[f.type] || '') +
          '<span class="tbl-type" style="--c:' +
          (f.type === 'confirmed_apnea_event' ? 'var(--red)' : 'var(--amber)') +
          '">' +
          esc(f.type) +
          '</span></td>' +
          '<td class="mono">' +
          (f.conf != null ? f.conf.toFixed(2) : '—') +
          '</td>' +
          '<td>' +
          (f.nodes || []).map(esc).join(' + ') +
          '</td>' +
          '<td class="tbl-note">' +
          esc(f.note || '') +
          '</td></tr>'
        );
      })
      .join('');
    box.innerHTML =
      '<table class="data-table"><thead><tr><th>Wall clock</th><th>Type</th><th>Conf <small>(not a probability)</small></th><th>Nodes</th><th>Note</th></tr></thead><tbody>' +
      body +
      '</tbody></table>';
  }

  /* ── per-pair overlap report ─────────────────────────────────────────── */
  function renderPairs(fusion) {
    var box = $('pairs');
    if (!box) return;
    var ps = fusion && fusion.pairs ? fusion.pairs : [];
    if (!ps.length) {
      box.innerHTML = emptyState('⇄', 'Nothing to compare yet', 'Load 2 or more dated nodes to see how their recording windows overlap, pair by pair.');
      return;
    }
    box.innerHTML = ps
      .map(function (p) {
        var ov = p.overlap;
        /* M1 — a pair is built from DATED records only, so a null window here means one thing: the
           input declared no end. The card says that, and the overlap row reads "unknown" rather than
           "none", which would claim a measurement nobody made. */
        var aw = p.aWin ? D.fmtDayShort(p.aWin.startMs) + ' ' + D.fmtClock(p.aWin.startMs) + '–' + D.fmtClock(p.aWin.endMs) : 'end unknown';
        var bw = p.bWin ? D.fmtDayShort(p.bWin.startMs) + ' ' + D.fmtClock(p.bWin.startMs) + '–' + D.fmtClock(p.bWin.endMs) : 'end unknown';
        var ovUnknown = !p.aWin || !p.bWin;
        return (
          '<div class="pair-card chart-card" style="--card-accent:' +
          (ov ? '#3DE0D0' : '#FFB84D') +
          '">' +
          '<div class="pair-head"><span class="pair-dot" style="background:' +
          D.nodeColor(p.an) +
          '"></span>' +
          esc(p.a) +
          '<span class="pair-vs">vs</span><span class="pair-dot" style="background:' +
          D.nodeColor(p.bn) +
          '"></span>' +
          esc(p.b) +
          '</div>' +
          '<div class="pair-rows"><div><span>' +
          esc(p.an) +
          '</span><b class="mono">' +
          aw +
          '</b></div>' +
          '<div><span>' +
          esc(p.bn) +
          '</span><b class="mono">' +
          bw +
          '</b></div>' +
          '<div class="pair-ov ' +
          (ov && !p.sameNode ? 'ok' : 'no') +
          '"><span>' +
          mrBadge('measured', "Overlap of the two recordings' windows on the shared clock — a counted quantity.") +
          'Overlap</span><b class="mono">' +
          (ov
            ? (ov.overlapMin == null ? 'length unknown' : _fmtMin(ov.overlapMin)) + (p.sameNode ? ' · one node, two files' : '') + (ov.basis === 'utc-instant' ? ' · UTC-aligned' : '')
            : ovUnknown
              ? 'unknown'
              : 'none') +
          '</b></div></div>' +
          '</div>'
        );
      })
      .join('');
  }

  /* ── INTEGRATOR-COMPARATORS A1: breathing rate, source by source ──────────
     The tier of each source is the tier its OWN node gives its rate (a tier is a node fact). A test
     holds this map to the four registries. A comparison with the reference carries the tier of the
     surrogate, which is the weaker of the two. */
  var RESP_EV = {
    CPAPDex: { evidence: 'measured', cite: 'The breathing rate that the PAP device reports from its own flow sensor.' },
    ECGDex: { evidence: 'emerging', cite: 'Breathing rate from the beat intervals of the chest ECG (respiratory sinus arrhythmia).' },
    MotionDex: { evidence: 'emerging', cite: 'Breathing rate from the movement of the chest or the belly (accelerometer).' },
    PpgDex: { evidence: 'experimental', cite: 'Breathing rate from the pulse intervals of an optical sensor (respiratory sinus arrhythmia).' }
  };
  /* The words of the reason tokens. A token this map does not hold prints itself. */
  var RESP_WHY = {
    'no-resp-rate-in-export': 'the export states no breathing rate',
    'no-periodicity': 'the chest movement holds no periodic breathing in the measured band',
    'slower-period': 'the chest movement repeats more slowly than the measured band',
    'low-confidence': 'the tracker was not sure of a breathing rate in any window',
    'too-few-chest-rows': 'the chest recording has too few rows',
    'chest-stamps-absent': 'too few chest rows have a time stamp',
    'chest-stamps-not-increasing': 'the chest time stamps do not go forward',
    'chest-rate-too-low': 'the chest recording has fewer than 4 rows in each second',
    'span-shorter-than-window': 'the chest recording is shorter than one minute',
    'no-recorded-window': 'no minute of the chest recording is complete enough',
    'no-windows': 'the chest recording has no complete window',
    'counter-lost-time': 'the sensor counter lost part of the recording',
    'no-respiratory-effort': 'the chest shows no breathing movement',
    'no-rate-series-in-export': 'the export has one rate for the night and no series. Export the night again.',
    'no-reference': 'No PAP rate is on this night, so no source has a reference.',
    'reference-has-no-series': 'The PAP export has one rate for the night and no series. Export the night again to compare over time.',
    'too-few-pairs': 'too few common windows for a bias',
    'no-common-window': 'no common window with the reference'
  };
  function _respWhy(k) {
    return RESP_WHY[k] || k;
  }
  function _evBadge(map, node) {
    var e = map[node];
    return e ? mrBadge(e.evidence, e.cite) : '';
  }
  function _respBadge(node) {
    return _evBadge(RESP_EV, node);
  }
  function _signed(v) {
    // The sign is the sign of the PRINTED figure: a bias under 0.05 prints 0.0 and takes none.
    var r = Math.round(v * 10) / 10;
    return (r > 0 ? '+' : r < 0 ? '\u2212' : '') + Math.abs(r).toFixed(1);
  }
  function _respLegend(nodes, map) {
    return (
      '<div class="tl-legend">' +
      nodes
        .map(function (n) {
          return '<span class="tl-leg">' + _evBadge(map || RESP_EV, n) + '<i class="tl-leg-dot" style="background:' + D.nodeColor(n) + '"></i>' + esc(n) + '</span>';
        })
        .join('') +
      '</div>'
    );
  }
  function _respTable(b) {
    var night = b.night || {},
      serOf = {},
      pairOf = {};
    (night.series || []).forEach(function (s) {
      serOf[s.node] = s;
    });
    (night.pairs || []).forEach(function (p) {
      pairOf[p.node] = p;
    });
    var rows = b.sources
      .map(function (s) {
        var ser = serOf[s.node],
          pr = pairOf[s.node],
          isRef = b.reference && b.reference.node === s.node;
        var span = ser ? ser.n + ' of ' + ser.of + ' windows \u00B7 ' + _fmtMin(ser.coveredMin) : 'no series';
        var vs = isRef ? 'reference' : pr && pr.biasBrpm != null ? _signed(pr.biasBrpm) + ' (' + _signed(pr.loaLowBrpm) + ' to ' + _signed(pr.loaHighBrpm) + ')' : pr ? _respWhy(pr.reason) : '\u2014';
        return (
          '<tr><td style="white-space:nowrap">' +
          _respBadge(s.node) +
          '<span style="color:' +
          D.nodeColor(s.node) +
          '">' +
          esc(s.node) +
          '</span></td><td class="mono">' +
          s.brpm.toFixed(1) +
          '</td><td class="mono">' +
          esc(span) +
          '</td><td class="mono">' +
          esc(vs) +
          '</td><td class="mono">' +
          (pr ? pr.n : '\u2014') +
          '</td><td class="tbl-note">' +
          esc(s.method || 'method not stated') +
          '</td></tr>'
        );
      })
      .join('');
    /* ∅ A node that could have answered and did not has a row of its own, with its reason. */
    rows += (b.absentSources || [])
      .map(function (a) {
        return (
          '<tr><td>' +
          esc(a.node) +
          '</td><td class="mono">\u2014</td><td class="mono">\u2014</td><td class="mono">\u2014</td><td class="mono">\u2014</td><td class="tbl-note">absent: ' +
          esc(_respWhy(a.reason)) +
          '</td></tr>'
        );
      })
      .join('');
    return (
      '<div class="tl-scroll"><table class="data-table"><thead><tr><th>Source</th><th>Rate, br/min</th><th>Covered</th><th>Bias against the PAP (95 % limits)</th><th>Pairs</th><th>Method</th></tr></thead><tbody>' +
      rows +
      '</tbody></table></div>'
    );
  }
  /* One axis scale over a list of values, padded, in whole breaths. Null when there is no value. */
  function _respScale(vals, low) {
    if (!vals.length) return null;
    var lo = low != null ? low : Math.floor(D.minOf(vals)) - 1,
      hi = Math.ceil(D.maxOf(vals)) + 1;
    return { lo: lo, hi: hi, step: Math.max(1, Math.ceil((hi - lo) / 5)) };
  }
  function _respYAxis(sc, yAt, x0, x1) {
    var out = '';
    for (var v = Math.ceil(sc.lo / sc.step) * sc.step; v <= sc.hi; v += sc.step) {
      out +=
        '<line x1="' +
        x0 +
        '" x2="' +
        x1 +
        '" y1="' +
        yAt(v).toFixed(1) +
        '" y2="' +
        yAt(v).toFixed(1) +
        '" stroke="rgba(255,255,255,.07)"/>' +
        '<text class="tl-axis-lbl" x="' +
        (x0 - 6) +
        '" y="' +
        (yAt(v) + 3).toFixed(1) +
        '" text-anchor="end">' +
        v +
        '</text>';
    }
    return out;
  }
  /* The night graph. A null cell breaks the line: nothing is drawn over a window that gave no rate. */
  /* `low` is the low end of the axis for a value that cannot be under it, such as the size of a difference. */
  function _rateNightSvg(night, key, label, low) {
    var ser = (night && night.series) || [],
      vals = [],
      t0 = Infinity,
      t1 = -Infinity;
    ser.forEach(function (s) {
      s.cells.forEach(function (c) {
        if (c[key] == null) return;
        vals.push(c[key]);
        if (c.tMs < t0) t0 = c.tMs;
        if (c.tMs > t1) t1 = c.tMs;
      });
    });
    var sc = _respScale(vals, low);
    if (!sc) return '';
    var W = 960,
      H = 220,
      x0 = 40,
      x1 = W - 24,
      yT = 10,
      yB = H - 24,
      cellMs = night.cellSec * 1000;
    var xAt = function (t) {
      return x0 + ((t - t0) / (t1 + cellMs - t0)) * (x1 - x0);
    };
    var yAt = function (v) {
      return yB - ((v - sc.lo) / (sc.hi - sc.lo)) * (yB - yT);
    };
    var marks = ser
      .map(function (s) {
        var col = D.nodeColor(s.node),
          segs = [],
          cur = null,
          prev = null;
        s.cells.forEach(function (c) {
          if (c[key] == null) {
            cur = null;
            return;
          }
          // Two cells more than one and a half windows apart are not neighbours: a gap stays a gap.
          if (!cur || c.tMs - prev > cellMs * 1.5) segs.push((cur = []));
          cur.push(xAt(c.tMs + cellMs / 2).toFixed(1) + ',' + yAt(c[key]).toFixed(1));
          prev = c.tMs;
        });
        return segs
          .map(function (p) {
            if (p.length > 1) return '<polyline points="' + p.join(' ') + '" fill="none" stroke="' + col + '" stroke-width="1.6" stroke-linejoin="round"/>';
            var xy = p[0].split(',');
            return '<circle cx="' + xy[0] + '" cy="' + xy[1] + '" r="2" fill="' + col + '"/>';
          })
          .join('');
      })
      .join('');
    var hours = '',
      hStep = 3600000 * Math.max(1, Math.ceil((t1 + cellMs - t0) / 3600000 / 10));
    for (var h = Math.ceil(t0 / hStep) * hStep; h <= t1 + cellMs; h += hStep)
      hours += '<text class="tl-axis-lbl" x="' + xAt(h).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' + D.fmtClock(h) + '</text>';
    return '<div class="tl-scroll"><svg class="tl-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(label) + '">' + _respYAxis(sc, yAt, x0, x1) + hours + marks + '</svg></div>';
  }
  function respNightSvg(night) {
    return _rateNightSvg(night, 'brpm', 'Breathing rate of each source over the night, in breaths a minute');
  }
  /* Bland-Altman against the PAP: the mean of the pair across, the difference up. A pair set too small
     for a bias draws its points and no line. */
  function respBlandAltmanSvg(night) {
    var pairs = ((night && night.pairs) || []).filter(function (p) {
      return p.pts.length;
    });
    if (!pairs.length) return '';
    var xs = [],
      ys = [0];
    pairs.forEach(function (p) {
      p.pts.forEach(function (q) {
        xs.push(q.ref + q.diff / 2);
        ys.push(q.diff);
      });
      if (p.loaLowBrpm != null) ys.push(p.loaLowBrpm, p.loaHighBrpm);
    });
    var sx = _respScale(xs),
      sy = _respScale(ys);
    if (!sx || !sy) return '';
    var W = 960,
      H = 260,
      x0 = 40,
      x1 = W - 24,
      yT = 10,
      yB = H - 34;
    var xAt = function (v) {
      return x0 + ((v - sx.lo) / (sx.hi - sx.lo)) * (x1 - x0);
    };
    var yAt = function (v) {
      return yB - ((v - sy.lo) / (sy.hi - sy.lo)) * (yB - yT);
    };
    var hline = function (v, col, dash) {
      return (
        '<line x1="' + x0 + '" x2="' + x1 + '" y1="' + yAt(v).toFixed(1) + '" y2="' + yAt(v).toFixed(1) + '" stroke="' + col + '" stroke-width="1.3"' + (dash ? ' stroke-dasharray="5 4"' : '') + '/>'
      );
    };
    var marks = pairs
      .map(function (p) {
        var col = D.nodeColor(p.node);
        return (
          p.pts
            .map(function (q) {
              return '<circle cx="' + xAt(q.ref + q.diff / 2).toFixed(1) + '" cy="' + yAt(q.diff).toFixed(1) + '" r="2.4" fill="' + col + '" fill-opacity=".55"/>';
            })
            .join('') + (p.biasBrpm != null ? hline(p.biasBrpm, col, false) + hline(p.loaLowBrpm, col, true) + hline(p.loaHighBrpm, col, true) : '')
        );
      })
      .join('');
    var xl = '';
    for (var v = Math.ceil(sx.lo / sx.step) * sx.step; v <= sx.hi; v += sx.step)
      xl += '<text class="tl-axis-lbl" x="' + xAt(v).toFixed(1) + '" y="' + (H - 18) + '" text-anchor="middle">' + v + '</text>';
    return (
      '<div class="tl-scroll"><svg class="tl-svg" viewBox="0 0 ' +
      W +
      ' ' +
      H +
      '" role="img" aria-label="Difference of each source from the PAP rate against the mean of the two, in breaths a minute">' +
      _respYAxis(sy, yAt, x0, x1) +
      hline(0, 'rgba(255,255,255,.28)', false) +
      xl +
      '<text class="tl-axis-lbl" x="' +
      (x0 + x1) / 2 +
      '" y="' +
      (H - 4) +
      '" text-anchor="middle">mean of the source and the PAP, br/min</text>' +
      marks +
      '</svg></div>'
    );
  }
  /* What the reader must know before the figures: the clock under them, and each series that is absent. */
  function respNotes(b) {
    var night = b.night || {},
      out = [];
    var loose = (night.series || []).filter(function (s) {
      return b.reference && s.node === b.reference.node && s.clock === 'as-recorded';
    });
    if ((night.pairs || []).length && loose.length)
      out.push('No clock offset was measured or fitted for the PAP on this night. Its windows can stand minutes away from the other sources, so read the limits with caution.');
    if (night.pairsReason) out.push(_respWhy(night.pairsReason));
    (night.noSeries || []).forEach(function (s) {
      out.push(s.node + ': ' + _respWhy(s.reason));
    });
    return out;
  }
  function respCompareHtml(b) {
    if (!b) return emptyState('\u2248', 'No breathing rate to compare', 'Load two or more nodes that state a breathing rate for the same night: CPAPDex, ECGDex, MotionDex or PpgDex.');
    var night = b.night || {},
      svg = respNightSvg(night),
      ba = respBlandAltmanSvg(night);
    var nodesOf = function (l) {
      return l.map(function (x) {
        return x.node;
      });
    };
    return (
      '<div class="chart-card pair-card">' +
      _respTable(b) +
      respNotes(b)
        .map(function (n) {
          return '<p class="fc-note">' + esc(n) + '</p>';
        })
        .join('') +
      (svg ? '<h4>Rate over the night, 5-minute windows</h4>' + _respLegend(nodesOf(night.series)) + svg : '') +
      (ba
        ? '<h4>Difference from the PAP rate</h4>' +
          _respLegend(
            nodesOf(
              night.pairs.filter(function (p) {
                return p.pts.length;
              })
            )
          ) +
          ba +
          '<p class="fc-note">Solid line: bias. Dashed lines: 95 % limits of agreement. Neighbouring windows are not independent, so the limits describe this night only.</p>'
        : '') +
      '</div>'
    );
  }
  /* ── INTEGRATOR-COMPARATORS A2: heart rate, source by source ──────────────
     No source is the reference, so the table of pairs has no right side. The tier of each source is the
     tier that its own node gives its heart rate, and a test holds this map to the four registries. All
     four are measured, so a pair is measured too. */
  var HR_EV = {
    ECGDex: { evidence: 'measured', cite: 'Heart rate from the beats of the chest ECG.' },
    PpgDex: { evidence: 'measured', cite: 'Heart rate from the pulse intervals of an optical sensor.' },
    OxyDex: { evidence: 'measured', cite: 'Pulse rate that the ring reports each second.' },
    CPAPDex: { evidence: 'measured', cite: 'Pulse rate that the oximeter on the PAP machine reports.' }
  };
  var HR_WHY = {
    'no-hr-series-in-export': 'the export has no heart rate over the night. Export the night again.',
    'no-oximeter-pulse': 'no oximeter on the PAP machine gave a pulse',
    'multi-night-export-has-no-series': 'an export of several nights has no pulse series. Export one night.',
    'hr-series-has-no-clock': 'the heart rate series states no clock',
    'hr-series-slower-than-one-cell': 'the heart rate series has less than one sample in two minutes',
    'no-dated-hr-window': 'no dated window has a heart rate',
    'too-few-pairs': 'too few common windows for a bias',
    'no-common-window': 'no common window',
    'another-file-of-this-node': 'not compared: another file of this node has more windows, or the same number',
    'another-night': 'not compared: from another night'
  };
  var HR_STAT = { 'rate-of-mean': 'rate of the mean interval', 'mean-rate': 'mean of the rates' };
  function _hrWhy(k) {
    return HR_WHY[k] || k;
  }
  function _hrSourceTable(h) {
    var rows = h.sources
      .map(function (s, i) {
        var ser = h.series[i];
        return (
          '<tr><td style="white-space:nowrap">' +
          _evBadge(HR_EV, s.node) +
          '<span style="color:' +
          D.nodeColor(s.node) +
          '">' +
          esc(s.node) +
          '</span></td><td class="mono">' +
          (s.bpm != null ? s.bpm.toFixed(1) : '\u2014') +
          '</td><td class="mono">' +
          esc(ser.n + ' of ' + ser.of + ' windows \u00B7 ' + _fmtMin(ser.coveredMin)) +
          '</td><td class="tbl-note">' +
          esc(HR_STAT[s.stat] || s.stat) +
          '</td></tr>'
        );
      })
      .join('');
    rows += (h.absentSources || [])
      .map(function (a) {
        return '<tr><td>' + esc(a.node) + '</td><td class="mono">\u2014</td><td class="mono">\u2014</td><td class="tbl-note">absent: ' + esc(_hrWhy(a.reason)) + '</td></tr>';
      })
      .join('');
    rows += (h.leftOut || [])
      .map(function (a) {
        var who = a.node + (a.site ? ' (' + a.site + ')' : '') + ', start ' + D.fmtDateTime(a.startMs);
        return '<tr><td>' + esc(who) + '</td><td class="mono">\u2014</td><td class="mono">\u2014</td><td class="tbl-note">' + esc(_hrWhy(a.reason)) + '</td></tr>';
      })
      .join('');
    return '<div class="tl-scroll"><table class="data-table"><thead><tr><th>Source</th><th>Mean rate, bpm</th><th>Covered</th><th>Statistic</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
  }
  function _hrPairTable(h) {
    var rows = h.pairs
      .map(function (p) {
        var ok = p.biasBpm != null;
        return (
          '<tr><td style="white-space:nowrap">' +
          (ok ? _evBadge(HR_EV, p.a) : '') +
          esc(p.a + ' \u2212 ' + p.b) +
          '</td><td class="mono">' +
          esc(ok ? _signed(p.biasBpm) : _hrWhy(p.reason)) +
          '</td><td class="mono">' +
          esc(ok ? _signed(p.loaLowBpm) + ' to ' + _signed(p.loaHighBpm) : '\u2014') +
          '</td><td class="mono">' +
          p.n +
          '</td></tr>'
        );
      })
      .join('');
    return '<div class="tl-scroll"><table class="data-table"><thead><tr><th>Pair</th><th>Bias, bpm</th><th>95 % limits, bpm</th><th>Pairs</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
  }
  function hrNotes(h) {
    var out = ['No source is the reference here. A bias says that two sources differ, and not which one is wrong.'];
    var scored = h.pairs.filter(function (p) {
      return p.n;
    });
    var loose = h.series.some(function (s) {
      return s.node === 'CPAPDex' && s.clock === 'as-recorded';
    });
    if (loose) out.push('No clock offset was measured or fitted for the PAP on this night. Its windows can stand minutes away from the other sources.');
    if (
      scored.some(function (p) {
        return !p.sameStat;
      })
    )
      out.push('Two of the sources summarise a window in different ways. That alone can give a bias of a few tenths of a beat.');
    var shift = scored.reduce(function (m, p) {
      return Math.max(m, p.maxShiftSec);
    }, 0);
    if (shift) out.push('The windows of two sources start at different times. The largest shift in a pair is ' + shift + ' s.');
    var open = scored.filter(function (p) {
      return !p.overlapVerified;
    });
    if (open.length) out.push('The common time of ' + open.length + ' of ' + scored.length + ' pairs is not verified, because a source declares no window.');
    return out;
  }
  function hrCompareHtml(h) {
    if (!h) return emptyState('\u2248', 'No heart rate to compare', 'Load two or more nodes that state a heart rate over the same night: ECGDex, PpgDex, OxyDex or CPAPDex.');
    var svg = _rateNightSvg(h, 'bpm', 'Heart rate of each source over the night, in beats a minute');
    return (
      '<div class="chart-card pair-card">' +
      _hrSourceTable(h) +
      '<h4>Each pair of sources</h4>' +
      _hrPairTable(h) +
      hrNotes(h)
        .map(function (n) {
          return '<p class="fc-note">' + esc(n) + '</p>';
        })
        .join('') +
      (svg
        ? '<h4>Rate over the night, 5-minute windows</h4>' +
          _respLegend(
            h.series.map(function (s) {
              return s.node;
            }),
            HR_EV
          ) +
          svg
        : '') +
      '<p class="fc-note">Neighbouring windows are not independent, so the limits describe this night only.</p>' +
      '</div>'
    );
  }
  function renderHrCompare(fusion) {
    var box = $('hrCompare');
    if (box) box.innerHTML = hrCompareHtml(fusion && fusion.heartRate);
  }

  /* ── INTEGRATOR-COMPARATORS A3: beat intervals of the chest strap ─────────
     Two tiers. `ECGDex` grades each value that comes from the fitted match of the two interval series,
     and `night` grades the whole-record figures, which use no match. The first is the tier of
     `absMs` in ecgdex-registry.js, and a test holds the two together: this page does not carry
     that registry. */
  var BI_EV = {
    ECGDex: { evidence: 'experimental', cite: 'Difference between the ECG and firmware beat intervals, each minute at the match with the smallest difference. No published method supports it.' },
    night: { evidence: 'measured', cite: 'Beat intervals from the chest ECG, against the intervals that the strap firmware wrote.' }
  };
  var BI_WHY = {
    'no-firmware-intervals': 'the ECG file came with no firmware interval file (_RR.txt)',
    'no-finite-firmware-interval': 'the firmware file holds no usable interval',
    'no-interval-series-in-export': 'the export has no intervals over the night. Export the night again.',
    'no-dated-interval-window': 'the export gives no date for the window',
    'no-window-in-export': 'the export holds no window',
    'interval-mask-absent': 'the export does not say which ECG intervals are measured',
    'windows-refused-for-different-reasons': 'the windows have different reasons, listed below',
    'no-reason': 'the export gave no reason',
    'no-interval-on-either-side': 'the ECG gave no measured interval, and the firmware wrote none',
    'clock-seam': 'the clock of the recording jumps',
    'blanking-run': 'the ECG signal is blank',
    'non-finite-samples': 'the ECG holds samples that are not numbers',
    'no-beats': 'the ECG holds no beat',
    'too-few-beats': 'the ECG holds too few beats',
    'low-sqi': 'the ECG quality is too low',
    'zero-span': 'the ECG holds a flat stretch of zeros',
    'no-firmware-interval': 'the firmware wrote no interval',
    'no-measured-interval': 'the ECG gave no measured interval',
    'too-few-pairs': 'too few matched intervals'
  };
  function _biWhy(k) {
    return BI_WHY[k] || k;
  }
  function _biRow(name, val, tier) {
    return '<tr><td style="white-space:nowrap">' + (val == null ? '' : _evBadge(BI_EV, tier || 'ECGDex')) + esc(name) + '</td><td class="mono">' + esc(val == null ? '\u2014' : val) + '</td></tr>';
  }
  function _biRecord(b) {
    var n = b.night || {},
      ms = function (v) {
        return v == null ? null : v.toFixed(1) + ' ms';
      },
      pct = function (v) {
        return v == null ? null : _signed(v) + ' %';
      };
    var svg = b.scored
      ? _rateNightSvg({ cellSec: b.cellSec, series: [{ node: b.node, cells: b.cells }] }, 'absMs', 'Typical difference between the ECG and firmware beat intervals over the night, in milliseconds', 0)
      : '';
    var gone = Object.keys(b.refused).map(function (k) {
      return b.refused[k] + ' \u00D7 ' + _biWhy(k);
    });
    return (
      (b.reason ? '<p class="fc-note">No comparison over the night: ' + esc(_biWhy(b.reason)) + '</p>' : '') +
      (b.night
        ? '<div class="tl-scroll"><table class="data-table"><thead><tr><th>ECG against firmware</th><th>Value</th></tr></thead><tbody>' +
          _biRow('Typical difference of one interval', ms(b.medianAbsMs)) +
          _biRow('Worst 5-minute window', ms(b.worstAbsMs)) +
          _biRow('The same fit against other beats', b.wrongAbsMs == null ? null : ms(b.wrongAbsMs) + (b.nWrong < b.scored ? ' (' + b.nWrong + ' of ' + b.scored + ' windows)' : '')) +
          _biRow('Signed difference', b.medianDiffMs == null ? null : _signed(b.medianDiffMs) + ' ms') +
          _biRow('Mean interval', pct(n.dMeanPct), 'night') +
          _biRow('RMSSD', pct(n.dRmssdPct), 'night') +
          _biRow('SDNN', pct(n.dSdnnPct), 'night') +
          _biRow('Intervals, ECG and firmware', n.nSelf == null || n.nFirmware == null ? null : n.nSelf + ' and ' + n.nFirmware, 'night') +
          _biRow('Windows compared', b.windows ? b.scored + ' of ' + b.windows : null, 'night') +
          '</tbody></table></div>'
        : '') +
      (gone.length ? '<p class="fc-note">Windows with no value: ' + esc(gone.join('. ')) + '.</p>' : '') +
      (svg ? '<h4>Typical difference over the night, 5-minute windows</h4>' + _respLegend([b.node], BI_EV) + svg : '') +
      (b.scored
        ? '<p class="fc-note">' +
          (b.wrongAbsMs == null
            ? 'No window had enough matched firmware intervals from 5 minutes away, or the file holds none there. The card cannot say what a wrong match gives.'
            : 'The same fit against firmware intervals from 5 minutes away gives ' + esc(ms(b.wrongAbsMs)) + '. Those are other beats, so a typical difference near that value shows no agreement.') +
          '</p>'
        : '') +
      (n.sampleMs ? '<p class="fc-note">One ECG sample lasts ' + esc(n.sampleMs.toFixed(1)) + ' ms. A difference under one sample is not a disagreement.</p>' : '')
    );
  }
  function beatIntervalHtml(c) {
    if (!c || !c.records.length) return emptyState('\u2248', 'No beat intervals to compare', 'Load an ECGDex export of a chest strap night that includes its firmware interval file.');
    return (
      '<div class="chart-card pair-card">' +
      c.records.map(_biRecord).join('') +
      '<p class="fc-note">The firmware reads the same electrode as the ECG. Agreement shows that the two detectors find the same beats. It does not show that both are right.</p>' +
      '<p class="fc-note">Each minute uses the match with the smallest difference, so the true difference can be larger.</p>' +
      '</div>'
    );
  }
  function renderBeatIntervals(fusion) {
    var box = $('beatIntervals');
    if (box) box.innerHTML = beatIntervalHtml(fusion && fusion.beatIntervals);
  }

  /* ── INTEGRATOR-COMPARATORS A4: sleep and posture, source against source ──
     Each tier is the one that the node gives its own answer. An agreement takes the weaker tier of its two. */
  var CLS_EV = {
    'ecg-network': { evidence: 'experimental', cite: 'ECGDex: the built-in stage network over the beat series.' },
    'eeg-network': { evidence: 'experimental', cite: 'EEGDex: the built-in stage network over the EEG.' },
    ring: { evidence: 'heuristic', cite: 'OxyDex: motion and pulse rate, two states. It reads still wake as asleep.' },
    'chest-motion': { evidence: 'heuristic', cite: 'ECGDex: the motion of the chest accelerometer votes wake or still. The vote ranks the windows of one night. It is not a sleep stager.' },
    'ecg-posture': { evidence: 'experimental', cite: 'ECGDex: gravity direction on the chest strap. The posture name is a convention.' },
    'motion-posture': { evidence: 'experimental', cite: 'MotionDex: gravity direction on the accelerometer. The posture name is a convention.' }
  };
  var CLS_NAME = {
    'ecg-network': 'ECG stage network',
    'eeg-network': 'EEG stage network',
    ring: 'Ring motion and pulse',
    'chest-motion': 'Chest motion vote',
    'ecg-posture': 'ECGDex posture',
    'motion-posture': 'MotionDex posture'
  };
  var CLS_WHY = {
    'node-not-loaded': 'no export of this app is loaded',
    'no-date': 'its export has no date',
    'another-night': 'its export is from another night',
    'no-series-in-export': 'its export has no series over the night',
    'no-stage-series-in-export': 'its export has no sleep series. Export the night again.',
    'no-motion-vote-in-export': 'its export has no motion vote. Export the night again.',
    'no-posture-series-in-export': 'its export has no posture series. Export the night again.',
    'no-dated-window': 'its windows have no date',
    'old-axis-rule': 'the file has the old axis rule, which can exchange side and upright. Export the night again.',
    'no-window-with-a-class': 'no window has an answer',
    'no-accelerometer': 'the ECG file came with no accelerometer data',
    'no-motion-range': 'too few windows moved, or most of them did, so the accelerometer cannot vote',
    'low-acc-coverage': 'too few accelerometer rows',
    'stage-net-refused': 'the network gave no stage',
    'too-few-windows': 'too few shared windows',
    'one-class-only': 'one source gave the same answer all night',
    'one-source': 'only one source is loaded'
  };
  var CLS_ORDER = { sleep: ['wake', 'sleep'], posture: ['upright', 'lateral', 'prone', 'supine'] };
  var CLS_LABEL = { wake: 'Awake', sleep: 'Asleep', upright: 'Upright', lateral: 'Side', prone: 'Front', supine: 'Back' };
  function _clsWhy(k) {
    return CLS_WHY[k] || k;
  }
  function _clsNamed(id) {
    return _evBadge(CLS_EV, id) + esc(CLS_NAME[id] || id);
  }
  function _clsWeakest(ids) {
    return (
      ids.filter(function (id) {
        return CLS_EV[id] && CLS_EV[id].evidence === 'heuristic';
      })[0] || ids[0]
    );
  }
  function _clsPairNamed(p) {
    return _evBadge(CLS_EV, _clsWeakest([p.a, p.b])) + esc(CLS_NAME[p.a] || p.a) + ' and ' + esc(CLS_NAME[p.b] || p.b);
  }
  /* One lane for each source, one row in the lane for each class. A window with no answer stays empty. */
  function _clsLanes(sources, order, cellSec, label) {
    var W = 900,
      L = 200,
      R = 12,
      ROW = 15,
      GAP = 16,
      laneH = order.length * ROW,
      H = 8 + sources.length * (laneH + GAP) + 16,
      cellMs = cellSec * 1000,
      ts = [];
    sources.forEach(function (s) {
      s.cells.forEach(function (c) {
        ts.push(c.tMs);
      });
    });
    var t0 = ts.reduce(function (a, b) {
        return Math.min(a, b);
      }, Infinity),
      t1 =
        ts.reduce(function (a, b) {
          return Math.max(a, b);
        }, -Infinity) + cellMs;
    var xAt = function (t) {
      return L + ((t - t0) / (t1 - t0)) * (W - L - R);
    };
    var body = sources
      .map(function (s, i) {
        var y0 = 8 + i * (laneH + GAP),
          col = D.nodeColor(s.node);
        return (
          '<rect x="' +
          L +
          '" y="' +
          y0 +
          '" width="' +
          (W - L - R) +
          '" height="' +
          laneH +
          '" fill="currentColor" fill-opacity="0.05"/>' +
          order
            .map(function (c, j) {
              return '<text class="tl-axis-lbl" x="' + (L - 6) + '" y="' + (y0 + j * ROW + 11) + '" text-anchor="end">' + esc(CLS_LABEL[c]) + '</text>';
            })
            .join('') +
          '<text class="tl-axis-lbl" x="2" y="' +
          (y0 + laneH / 2 + 4) +
          '">' +
          esc(CLS_NAME[s.id]) +
          '</text>' +
          s.cells
            .map(function (c) {
              var j = order.indexOf(c.cls);
              if (j < 0) return '';
              return (
                '<rect x="' +
                xAt(c.tMs).toFixed(1) +
                '" y="' +
                (y0 + j * ROW) +
                '" width="' +
                Math.max(1, xAt(c.tMs + cellMs) - xAt(c.tMs)).toFixed(1) +
                '" height="' +
                (ROW - 1) +
                '" fill="' +
                col +
                '"/>'
              );
            })
            .join('')
        );
      })
      .join('');
    var hours = '',
      step = 3600000 * Math.max(1, Math.ceil((t1 - t0) / 3600000 / 10));
    for (var h = Math.ceil(t0 / step) * step; h <= t1; h += step)
      hours += '<text class="tl-axis-lbl" x="' + xAt(h).toFixed(1) + '" y="' + (H - 4) + '" text-anchor="middle">' + D.fmtClock(h) + '</text>';
    return '<div class="tl-scroll"><svg class="tl-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(label) + '">' + body + hours + '</svg></div>';
  }
  /* An old file has windows on the side or upright, and it cannot say which. They count in the whole of the share
     of the back, and the shares of these two are not known. */
  function clsOldAxis(s) {
    return (s.cells || []).filter(function (c) {
      return c.reason === 'old-axis-rule';
    }).length;
  }
  function _clsSourceTable(c, order) {
    return (
      '<div class="tl-scroll"><table class="data-table"><thead><tr><th>Source</th>' +
      order
        .map(function (k) {
          return '<th>' + esc(CLS_LABEL[k]) + '</th>';
        })
        .join('') +
      '<th>5-minute windows</th></tr></thead><tbody>' +
      c.sources
        .map(function (s) {
          return (
            '<tr><td style="white-space:nowrap">' +
            _clsNamed(s.id) +
            '</td>' +
            order
              .map(function (k) {
                var had = s.counts[k] || 0, // absence-ok: a class that a scored source never named is a measured zero
                  old = clsOldAxis(s);
                if (old && (k === 'lateral' || k === 'upright')) return '<td>\u2014 old axis rule</td>';
                return '<td class="mono">' + esc(s.scored ? Math.round((100 * had) / (s.scored + old)) + ' %' : '\u2014') + '</td>';
              })
              .join('') +
            '<td class="mono">' +
            esc(s.scored + ' of ' + s.windows) +
            '</td></tr>'
          );
        })
        .join('') +
      c.absentSources
        .map(function (s) {
          return '<tr><td style="white-space:nowrap">' + esc(CLS_NAME[s.id]) + '</td><td colspan="' + (order.length + 1) + '">\u2014 ' + esc(_clsWhy(s.reason)) + '</td></tr>';
        })
        .join('') +
      '</tbody></table></div>'
    );
  }
  function _clsPairTable(pairs, head) {
    if (!pairs.length) return '';
    return (
      '<div class="tl-scroll"><table class="data-table"><thead><tr><th>' +
      esc(head) +
      '</th><th>Same answer</th><th>Beyond chance (\u03BA)</th><th>Shared windows</th></tr></thead><tbody>' +
      pairs
        .map(function (p) {
          return (
            '<tr><td>' +
            _clsPairNamed(p) +
            (p.overlapVerified ? '' : ' (overlap not verified)') +
            '</td><td class="mono">' +
            esc(p.agreePct == null ? '\u2014 ' + _clsWhy(p.reason) : p.agreePct + ' %') +
            '</td><td class="mono">' +
            esc(p.kappa == null ? '\u2014 ' + _clsWhy(p.kappaReason) : p.kappa.toFixed(2) + (p.kappaFew ? ' (few windows)' : '')) +
            '</td><td class="mono">' +
            esc(p.n) +
            '</td></tr>'
          );
        })
        .join('') +
      '</tbody></table></div>'
    );
  }
  function sleepSourcesHtml(c) {
    if (!c || !c.sources.length) return emptyState('\u263E', 'No sleep sources to compare', 'Load ECGDex, EEGDex or OxyDex exports of one night.');
    var t = c.together;
    return (
      '<div class="chart-card pair-card">' +
      _clsSourceTable(c, CLS_ORDER.sleep) +
      _clsPairTable(c.pairs, 'Asleep or awake') +
      _clsPairTable(c.stagePairs, 'Awake, REM or non-REM') +
      (t.pct == null
        ? ''
        : '<p class="fc-note">' +
          _evBadge(CLS_EV, _clsWeakest(t.ids)) +
          esc(
            t.ids
              .map(function (id) {
                return CLS_NAME[id];
              })
              .join(', ')
          ) +
          ' give the same answer in ' +
          esc(t.pct) +
          ' % of the ' +
          esc(t.n) +
          ' windows that all of them scored. The chest motion vote is not in this share.</p>') +
      '<h4>Asleep or awake over the night, 5-minute windows</h4>' +
      _clsSourceLegend(c.sources) +
      _clsLanes(c.sources, CLS_ORDER.sleep, c.cellSec, 'Asleep or awake over the night, one lane for each source') +
      '<p class="fc-note">A night is mostly sleep, so two sources can agree often by chance. The \u03BA value takes that chance out: 0 is chance, and 1 is full agreement. Below 48 shared windows (4 h) the table says "few windows", because the value can then change much by chance.</p>' +
      '<p class="fc-note">No source here is a sleep laboratory. Agreement does not show that a source is right. The ring and the motion vote both read still wake as sleep.</p>' +
      (c.sources.some(function (s) {
        return s.id === 'chest-motion';
      })
        ? '<p class="fc-note">The chest motion vote marks the windows that move most in this night. From about 5 % to 50 % of the windows read awake on every night, so its count is not time awake. A window between the two limits has no vote, so its pairs hold only the windows with a clear vote.</p>'
        : '') +
      '</div>'
    );
  }
  function _clsSourceLegend(sources) {
    return (
      '<div class="tl-legend">' +
      sources
        .map(function (s) {
          return '<span class="tl-leg">' + _evBadge(CLS_EV, s.id) + '<i class="tl-leg-dot" style="background:' + D.nodeColor(s.node) + '"></i>' + esc(CLS_NAME[s.id]) + '</span>';
        })
        .join('') +
      '</div>'
    );
  }
  function postureHtml(c) {
    if (!c || !c.sources.length) return emptyState('\u21BB', 'No posture to compare', 'Load an ECGDex export with accelerometer data and a MotionDex export of the same night.');
    var mo = c.sources.filter(function (s) {
      return s.id === 'motion-posture';
    })[0];
    var where = !mo
      ? ''
      : mo.stream === 'chestAcc'
        ? 'Both apps read the accelerometer of the chest strap. Agreement compares two methods, not two sensors.'
        : mo.stream === 'acc'
          ? 'MotionDex read the accelerometer of the arm. An arm can turn when the body does not.'
          : 'The MotionDex export does not say which accelerometer it read.';
    return (
      '<div class="chart-card pair-card">' +
      _clsSourceTable(c, CLS_ORDER.posture) +
      _clsPairTable(c.pairs, 'Posture') +
      '<h4>Posture over the night, 5-minute windows</h4>' +
      _clsSourceLegend(c.sources) +
      _clsLanes(c.sources, CLS_ORDER.posture, c.cellSec, 'Posture over the night, one lane for each source') +
      (where ? '<p class="fc-note">' + esc(where) + '</p>' : '') +
      '<p class="fc-note">No app tells the left side from the right side, so both count as one posture here. Upright and side need the chest strap.</p>' +
      '</div>'
    );
  }
  function renderSleepSources(fusion) {
    var box = $('sleepSources');
    if (box) box.innerHTML = sleepSourcesHtml(fusion && fusion.sleepSources);
  }
  function renderPosture(fusion) {
    var box = $('postureCompare');
    if (box) box.innerHTML = postureHtml(fusion && fusion.posture);
  }

  function renderRespCompare(fusion) {
    var box = $('respCompare');
    if (box) box.innerHTML = respCompareHtml(fusion && fusion.respiration);
  }

  function renderAll(recs, fusion, warns) {
    renderChips.lastRecs = recs;
    renderHero(fusion);
    var hero = $('hero');
    if (hero) hero.innerHTML += _endNotes(recs);
    renderKPIs(fusion);
    renderTimeline(recs, fusion);
    renderFindings(fusion);
    renderTable(fusion);
    renderPairs(fusion);
    renderHrCompare(fusion);
    renderBeatIntervals(fusion);
    renderSleepSources(fusion);
    renderPosture(fusion);
    renderRespCompare(fusion);
    renderWarnings(warns || []);
    var exb = $('exportBar');
    if (exb) exb.classList.toggle('show', recs.length > 0);
    if (window.IntegratorLook) window.IntegratorLook.draw(recs, fusion);
  }

  window.IntegratorRender = {
    bindNav,
    showView,
    renderChips,
    renderAll,
    renderWarnings,
    tickGeom,
    pickTickAt,
    tipAnchor,
    hrvConsensusTone,
    hrvConsensusBig,
    reconciledSub,
    tchBars,
    tchNote,
    apneaGapText: _apneaGapText,
    posRatePair: _posRatePair,
    ahiText: _ahiText,
    FINDING_EVIDENCE,
    HR_STAT,
    why: { bi: _biWhy, cls: _clsWhy },
    posRateDetail: _posRateDetail,
    ahiGrade: _ahiGrade,
    leftOutText: _leftOutText,
    chipDrops: _chipDrops,
    endText: _endText,
    endNotes: _endNotes,
    deviceAhiStop: _deviceAhiStop,
    deviceAhiWhy: _deviceAhiWhy,
    deviceAhiNights: _deviceAhiNights,
    deviceAhiGrade: _deviceAhiGrade,
    deviceAhiTile: _deviceAhiTile,
    recordingCount: _recordingCount,
    confirmedEventsTile: _confirmedEventsTile,
    coverageSub: _coverageSub,
    tchGridNote,
    respCompareHtml,
    hrCompareHtml,
    HR_EV,
    beatIntervalHtml,
    sleepSourcesHtml,
    postureHtml,
    clsOldAxis,
    CLS_EV,
    BI_EV,
    respNightSvg,
    respBlandAltmanSvg,
    RESP_EV
  };
})();
