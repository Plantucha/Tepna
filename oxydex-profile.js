/* ════ OxyDex · PROFILE — OXYProfile (oxydex-profile.js) ──────────────────────────────────────────────────
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   localStorage-backed user profile (UP) and every personalization formula:
   upLoad/upFromDOM, HRmax/BMI/BSA/IBW/MAP/BMR/BAP/pop-avg/
   ideal-weight/Karvonen, profileDerivedUpdate/profileAutoDetectUpdate/
   recomputeFromProfile, the ANS-age hero, plus the inline-handler entrypoints
   toggleProfile/openProfile. Runs initProfile() at load.
   Plain global script — shares page scope with the other oxydex-*.js files,
   exactly as in the original single-script monolith. No behavior change.
   Load order: oxydex-util → oxydex-profile → oxydex-dsp → oxydex-render → oxydex-app.
   ════════════════════════════════════════════════════════════════════════ */

// ══════════════════════════════════════════════════════════════════
//  USER PROFILE — localStorage-backed, personalizes all formulas
// ══════════════════════════════════════════════════════════════════
/* One default age, the one of the shared profile (`DEFAULT_AGE` in dex-profile.js). */
const UP_DEFAULT_AGE = 42;
// `let`, NOT `var` (ESM-MIGRATION deep-3): in the CLASSIC co-load realms (the suite's OxyDex
// worker rig, orchestrators, test runners) a top-level `var` creates a NON-configurable window
// property, which the defineProperty proxy below cannot redefine ("Cannot redefine property:
// UP"). `let` is a lexical binding — classic bare readers still resolve it via the scope chain,
// and the proxy cleanly adds the window property that MODULE-mode consumers fall through to.
let UP = {
  age: UP_DEFAULT_AGE,
  sex: 'male',
  weight: 90,
  height: 175,
  sbp: 120,
  dbp: 80,
  vo2GT: 0,
  hrmaxOverride: 0,
  hrRestOverride: 0,
  elevation: null, // metres above sea level, or null = NOT MEASURED (§∅); adjusts SpO₂ normal thresholds
  cpap: 'no' // CPAP/BiPAP therapy — reframes apnea read as residual on therapy
};
// ESM-MIGRATION deep-3: profile is now an ES module, so this `let` is module-scoped — but
// oxydex-dsp (18 sites) and oxydex-render (6) read/derive from UP as a bare global, and this
// file REASSIGNS it on save. Proxy the window property to the in-module binding (same pattern
// as pulsedex-app's welltoryData and oxydex-dsp's allNights).
Object.defineProperty(window, 'UP', {
  configurable: true,
  get: function () {
    return UP;
  },
  set: function (v) {
    UP = v;
  }
});

/* §∅ / DEEP-AUDIT §19 — WHO GAVE THE NUMBER. `UP` holds OxyDex's own defaults (age 42, sex male)
   until something overwrites them, and `UP` itself cannot say which of the two happened. The shared
   engine can (`DexProfile.resolve(f).origin`), so it is the first source; this flag is the fallback for
   the legacy `oxydex_profile` localStorage path, where a key's PRESENCE is what the reader gave.
   Captions read `upGivenBy()` — never the value — so no surface calls a population default `entered`
   (residue 2026-11-29-the-population-average-caption-calls-a-default-age-entered). */
let _upGiven = { age: false, sex: false };

function upGivenBy(field) {
  if (window.DexProfile && typeof window.DexProfile.resolve === 'function') {
    try {
      return window.DexProfile.resolve(field).origin === 'you' ? 'entered' : 'default';
    } catch {}
  }
  return _upGiven[field] ? 'entered' : 'default';
}

function upLoad() {
  _upClassOk = null;
  _upGiven = { age: false, sex: false };
  // Persistence delegated to the shared DexProfile engine (key `tepna_profile`,
  // PROFILE-UNIFY-BRIEF). UP stays the runtime source of truth so EVERY OxyDex
  // formula / auto-detect / export is byte-identical — only the storage backend
  // changes. Override fields keep their `0 = not set` semantics via the manual layer.
  if (window.DexProfile) {
    try {
      DexProfile.migrate();
      // Pristine = no real identity data in the shared record yet. Keep OxyDex's own
      // defaults (the age is the shared one, 42); adopt the shared record only once it holds real data.
      if (DexProfile.isPristine()) return;
      var p = DexProfile.get(),
        man = DexProfile.getRecord().manual || {};
      if (p.age != null) UP.age = p.age;
      UP.sex = p.sex === 'F' ? 'female' : 'male';
      if (p.weight != null) UP.weight = p.weight;
      if (p.height != null) UP.height = p.height;
      if (p.sbp != null) UP.sbp = p.sbp;
      if (p.dbp != null) UP.dbp = p.dbp;
      UP.vo2GT = man.vo2 > 0 ? man.vo2 : 0;
      UP.hrmaxOverride = man.hrMax > 0 ? man.hrMax : 0;
      UP.hrRestOverride = man.hrRest > 0 ? man.hrRest : 0;
      UP.elevation = p.elevation != null && isFinite(p.elevation) ? p.elevation : null; // §∅ — absent stays absent
      UP.cpap = p.cpap || 'no';
    } catch {}
    return;
  }
  try {
    var raw = localStorage.getItem('oxydex_profile') || localStorage.getItem('o2ring_profile');
    if (raw) {
      var p2 = JSON.parse(raw);
      for (var k in p2) if (p2.hasOwnProperty(k)) UP[k] = p2[k];
      // Legacy records carry only what the reader saved, so a present key IS an entry.
      _upGiven = { age: p2 && p2.age != null, sex: p2 && p2.sex != null };
    }
  } catch {}
}

/* The page has no form left to read: OxyDex's profile moved to the shared DexProfile panel, and
   OxyDex.src.html carries none of the eleven `prof*` ids this reads. Its one live consumer is the
   node-lane seam `env.OxyUpFromDOM` (tests/run-tests.mjs), which the §∅ group "OxyDex profile · an
   unentered setting or unmeasured term is not a number" uses to pin that an EMPTY elevation field
   reads as null and never 0 m — the fix `tools/absence-ledger.mjs` records against this function.
   Deleting it would delete that §∅ assertion with it, so it stays and the suppression names why. */
// biome-ignore lint/correctness/noUnusedVariables: the node-lane seam env.OxyUpFromDOM (tests/run-tests.mjs) calls it — the §∅ empty-elevation pin
function upFromDOM() {
  var age = parseInt(gv('profAge'), 10) || UP_DEFAULT_AGE;
  var sex = gv('profSex') || 'male';
  var wt = parseFloat(gv('profWeight')) || 90;
  var ht = parseFloat(gv('profHeight')) || 175;
  var sbp = parseInt(gv('profSBP'), 10) || 120;
  var dbp = parseInt(gv('profDBP'), 10) || 80;
  var vo2 = parseFloat(gv('profVO2')) || 0;
  var hrm = parseInt(gv('profHRmax'), 10) || 0;
  var hrr = parseInt(gv('profHRrest'), 10) || 0;
  // ∅ an empty elevation is NOT ENTERED (null), never sea level — upLoad and upToDOM already keep it null
  var _elv = parseInt(gv('profElevation'), 10);
  var elv = isFinite(_elv) ? _elv : null;
  var cpap = gv('profCPAP') || 'no';
  UP = { age: age, sex: sex, weight: wt, height: ht, sbp: sbp, dbp: dbp, vo2GT: vo2, hrmaxOverride: hrm, hrRestOverride: hrr, elevation: elv, cpap: cpap };
}

/* ── The limits of the mean and the lowest SpO₂, and the one grade of each ──
   Each place of the page that colors one of these two numbers asks `oxySpo2Grade`, so one number has one color.
   · Mean: 95 and 92. Both limits fall with altitude, by 1.8 points for each 1000 m, up to 2590 m.
   · Lowest: 90 and 85, up to 490 m. They do not fall, because no source gives a fall for the lowest value.
   · Above those altitudes no source gives a limit, so the number has no color and the page says why.
   The source is Latshang 2013, Sleep 36(12):1969-1976, doi:10.5665/sleep.3242: 51 healthy men with a median age of
   24 who live below 800 m, in their first nights at each altitude. The median of the night mean was 96 % at 490 m,
   94 % at 1630 m, and 90 % then 91 % at 2590 m. The study gives no lowest value. The size of the fall is near to
   those medians; it is not a formula of the study.
   §∅ — no altitude in the profile gives no fall, and `upElevState()` keeps that apart from "at sea level". */
var OXY_SPO2_MEAN_TOP_M = 2590; // the highest place of the study
var OXY_SPO2_MIN_TOP_M = 490; // its low place
function upElevState() {
  return UP.elevation == null || !isFinite(UP.elevation) ? 'unmeasured' : 'measured';
}
/* The fall of the two limits of the mean, in points. `null` above the highest place of the study. */
function upSpo2Adj() {
  if (upElevState() === 'unmeasured') return 0; // not measured ⇒ nothing to adjust by
  if (UP.elevation > OXY_SPO2_MEAN_TOP_M) return null;
  /* Tern #23910 (Lark #23865) — the floor is 0. An elevation of −400 m rounded to −1 and raised each limit by 1 %. */
  return Math.max(0, Math.round((UP.elevation / 1000) * 1.8));
}
/* `kind` is 'mean' or 'min'. The answer is null where no source gives a limit. */
function oxySpo2Limits(kind) {
  if (kind === 'min') return upElevState() === 'measured' && UP.elevation > OXY_SPO2_MIN_TOP_M ? null : { good: 90, warn: 85 };
  var adj = upSpo2Adj();
  return adj == null ? null : { good: 95 - adj, warn: 92 - adj };
}
/* 'good', 'warn' or 'bad'. '' gives no color: no value, no limit at this altitude, or a person below 18. */
function oxySpo2Grade(kind, v) {
  var lim = oxySpo2Limits(kind);
  if (!lim || v == null || !isFinite(v) || !upClassOk()) return '';
  return v >= lim.good ? 'good' : v >= lim.warn ? 'warn' : 'bad';
}
/* The short reason beside a number: the limits moved, or there is none. '' when the limits of the low land apply. */
function oxySpo2Why(kind) {
  if (!upClassOk()) return '';
  if (!oxySpo2Limits(kind)) return 'no color: no source gives a limit at ' + UP.elevation + ' m';
  var adj = kind === 'min' ? 0 : upSpo2Adj();
  return adj ? 'limits ' + adj + ' points lower at ' + UP.elevation + ' m' : '';
}
/* The text under a number, with the reason after it. */
function oxySpo2Note(kind, text) {
  var why = oxySpo2Why(kind);
  return why ? text + ' · ' + why : text;
}

/* The note beside the SpO₂ numbers (DEEP-AUDIT-II #43): a limit that the altitude of the profile moves or removes is
   visible where it grades a number. '' when neither number changes. */
function spo2ElevNote() {
  if (!oxySpo2Why('mean') && !oxySpo2Why('min')) return '';
  var lim = oxySpo2Limits('mean');
  var said = [lim ? 'The good range of the mean SpO₂ starts at ' + lim.good + '%, and not at 95%.' : 'The mean SpO₂ has no color, because no source gives a limit at this altitude.'];
  if (!oxySpo2Limits('min')) said.push('The lowest SpO₂ has no color, because no source gives a limit at this altitude.');
  return (
    '<div class="srb-note mt-sm">Altitude ' +
    UP.elevation +
    ' m. ' +
    said.join(' ') +
    ' <span class="cite-note">Source: Latshang 2013. It measured 51 healthy young men who live below 800 m, in their first nights at each altitude up to 2590 m. ' +
    'A person who lives at a high place can have a higher value.</span></div>'
  );
}

function upHRmax() {
  return UP.hrmaxOverride > 0 ? UP.hrmaxOverride : Math.round(208 - 0.7 * UP.age);
}

/* ∅ THE NINE BODY-DERIVED FORMULAS WENT WITH THE PANEL THAT NEVER PAINTED THEM — 2026-11-29,
   DEEP-AUDIT-II §13.3, board #9970. `upHRmaxSource` · `upBMI` · `upBMILabel` · `upBSA` · `upIBW` ·
   `upMAP` · `upBMR` · `upBAP` · `upVO2abs` had ONE consumer each: a `pd_*` tile or a `profile*Sub`
   sublabel in `profileDerivedUpdate`, writing to an id that exists in no `.src.html` and in no built
   page. Biome's noUnusedVariables is the proof of absence — with the 22 dead writes gone, all nine
   errored as unused, and nothing else in the tree named them.
   THREE OF THEM PUBLISHED A POPULATION DEFAULT AS A MEASUREMENT: MAP, pulse pressure and the Baevsky
   AP read `UP.sbp`/`UP.dbp`/`UP.age` with no origin test, beside BMI/BSA/IBW/BMR tiles that refused a
   missing term — the §∅ defect #6157 fixed in HRVDex. Here no reader could see them.
   THE SURFACE IS NOT LOST: the shared panel OxyDex mounts at `#dexProfilePanel` renders BMI, IBW, MAP
   and pulse pressure from `DexProfile.derive()` (`dex-profile.js`), and it refuses each card until the
   wearer has ENTERED the terms it needs (`_profDerivable`, gated in the body-term group of
   `tests/dex-tests.js`). These were its dead node-local twins. Absolute VO₂ in L/min is the one
   number no surviving surface computes; nothing ever displayed it, so adding it back is a new
   surface, not a repair. `upHRmax`, `upVO2category`, `upIdealWt`, `upPopAvg` and `upSpo2Adj` stay —
   each has a live consumer. */
/* The limits that a beta blocker, atrial fibrillation or an age below 18 puts on a number (the table of the
   shared profile, board #29280). `null` = no shared profile, so no limit. */
function upLimits() {
  if (!window.DexProfile || typeof window.DexProfile.limits !== 'function') return null;
  try {
    return window.DexProfile.limits();
  } catch {
    return null;
  }
}

/* False when the profile says that the person is below 18. The answer is kept until the profile is read again,
   because each tile of each night asks for it. */
var _upClassOk = null;
function upClassOk() {
  if (_upClassOk == null) {
    var L = upLimits();
    _upClassOk = !(L && L.oximetry && !L.oximetry.classOk);
  }
  return _upClassOk;
}

function upVO2category(vo2rel) {
  // ACSM norms by age group and sex (ACSM's Guidelines for Exercise Testing, 11th ed)
  if (!vo2rel) return null;
  var age = UP.age || UP_DEFAULT_AGE,
    sex = UP.sex || 'male';
  /* The band depends on two facts that the profile can hold as defaults. The tier stays (reduced
     knowledge annotates), and the printed label names each fact that nobody entered. */
  var assumed = [];
  if (upGivenBy('sex') !== 'entered') assumed.push('sex');
  if (upGivenBy('age') !== 'entered') assumed.push('age');
  var tier = function (cat, pct) {
    return { cat: cat, pct: pct, assumed: assumed, label: cat + ' (' + pct + (assumed.length ? ' · ' + assumed.join(' and ') + ' assumed' : '') + ')' };
  };
  // Thresholds: [Poor, Fair, Good, Excellent, Superior] upper bounds
  var t;
  if (sex === 'female') {
    if (age < 30) t = [28, 34, 40, 46, 52];
    else if (age < 40) t = [27, 32, 38, 44, 50];
    else if (age < 50) t = [25, 30, 35, 41, 47];
    else if (age < 60) t = [23, 28, 32, 37, 42];
    else t = [20, 24, 28, 33, 37];
  } else {
    if (age < 30) t = [33, 39, 45, 52, 58];
    else if (age < 40) t = [31, 37, 43, 49, 55];
    else if (age < 50) t = [28, 34, 39, 45, 52];
    else if (age < 60) t = [25, 31, 36, 41, 48];
    else t = [21, 27, 32, 37, 44];
  }
  if (vo2rel < t[0]) return tier('Poor', '<10th');
  if (vo2rel < t[1]) return tier('Fair', '10–25th');
  if (vo2rel < t[2]) return tier('Good', '25–50th');
  if (vo2rel < t[3]) return tier('Excellent', '50–75th');
  if (vo2rel < t[4]) return tier('Superior', '75–90th');
  return tier('Elite', '>90th');
}

function upPopAvg() {
  // CDC/WHO approximate weight & height by age/sex
  if (UP.sex === 'male') {
    return { wt: +(86 + (UP.age - 40) * 0.1).toFixed(1), ht: 175.7 };
  } else {
    return { wt: +(74 + (UP.age - 40) * 0.1).toFixed(1), ht: 161.8 };
  }
}

function upIdealWt() {
  // BMI 22.5
  if (!(UP.height > 0)) return null; // 22.5·0² was a published 0.0 kg "ideal"
  var h = UP.height / 100;
  return +(22.5 * h * h).toFixed(1);
}

function upKarvonenZone(lo, hi, hrRest, hrMax) {
  var hrr = hrMax - hrRest;
  return { low: Math.round(hrr * lo + hrRest), high: Math.round(hrr * hi + hrRest) };
}

/* ∅ The resting HR the Karvonen zones use, and WHERE it came from: a manual entry, the nocturnal p5 + 8 from loaded
   nights, or the age regression. One decision, read by the zone chips AND the HRrest sublabel, so a detected value
   outside 30–80 can no longer feed the chips the estimate while the sublabel quotes the detected figure. */
function upRestingHR() {
  if (UP.hrRestOverride && UP.hrRestOverride > 30 && UP.hrRestOverride < 100) return { hrRest: UP.hrRestOverride, source: 'manual' };
  if (window._upHRrest && window._upHRrest > 30 && window._upHRrest < 80) return { hrRest: window._upHRrest, source: 'data' };
  return { hrRest: Math.round(Math.max(45, Math.min(80, 71 - 0.25 * (UP.age || UP_DEFAULT_AGE)))), source: 'estimate' }; // literature: ~71-0.25×age
}
// a zone chip's text, given the resting HR's SOURCE: an estimate is marked ≈ so the bpm range never reads as measured
function upZoneChipText(zn, z, hrm, source) {
  return (source === 'estimate' ? '≈ ' : '') + zn.low + '–' + (z.lo === 0.9 ? hrm + '+' : zn.high) + ' bpm';
}
// the caveat the data-driven HRrest sublabel carries when the zones could not use the detected value
function upHRrestCaveat(rest) {
  return rest && rest.source === 'estimate' ? ' · outside 30–80 bpm, so the zones use the age estimate' : '';
}

function profileDerivedUpdate() {
  var hrm = upHRmax();
  /* ∅ NO DERIVED-TILE PANEL IN OXYDEX — and no reader ever saw one. This function used to write 11
     `pd_*` tiles here and 9 `profile*Sub` sublabels below. NO `pd_*` OR `profile*Sub` ID EXISTS, in
     `OxyDex.src.html` or in any built page (`#profileDerived` is empty, and the ids are absent from
     the whole tracked history), so every one of those writes painted nothing. Three of them — MAP,
     pulse pressure and the Baevsky AP — concatenated `UP.sbp`/`UP.dbp`/`UP.age` with NO origin test,
     while the BMI/BSA/IBW/BMR tiles beside them refused a missing term; that is the §∅ defect HRVDex
     fixed in #6157, except that here the numbers reached no reader. The removal is therefore a
     dead-write removal, not a refusal. The shared DexProfile panel (`#dexProfilePanel`) owns the
     per-field sublabels now, and it marks each field's origin itself.
     An id-resolution test pins the absence, so a write to an id the shell does not carry cannot
     return. The body formulas (`upBMI`…`upBAP`) keep their §∅ refusals and their tests; they have no
     caller left in this file. */

  // Karvonen zones — use UP.hrRest if auto-detected, else estimate
  // HRrest priority: 1) manual entry, 2) derived from user's nocturnal data, 3) age-adjusted population estimate
  var _rest = upRestingHR();
  var hrRest = _rest.hrRest;
  var _lim = upLimits();
  var zones = [
    { id: 'pz1', lo: 0.5, hi: 0.6, label: 'Z1' },
    { id: 'pz2', lo: 0.6, hi: 0.7, label: 'Z2' },
    { id: 'pz3', lo: 0.7, hi: 0.8, label: 'Z3' },
    { id: 'pz4', lo: 0.8, hi: 0.9, label: 'Z4' },
    { id: 'pz5', lo: 0.9, hi: 1.0, label: 'Z5' }
  ];
  zones.forEach(function (z) {
    var zn = upKarvonenZone(z.lo, z.hi, hrRest, hrm);
    var el = document.getElementById(z.id);
    if (el && _lim && _lim.zones.action === 'refuse') {
      el.textContent = '— not shown';
      el.title = _lim.zones.text;
    } else if (el) {
      el.textContent = upZoneChipText(zn, z, hrm, _rest.source);
      el.title = upHRrestCaveat(_rest) ? 'Resting HR estimated from age (71 − 0.25 × age) — enter it, or load nights, for measured zones' : '';
    }
  });

  // Weight/height hint
  var pop = upPopAvg();
  var ideal = upIdealWt();
  var wh = document.getElementById('profileWtHtHint');
  // Below 18 the average and the target weight are those of an adult, and the age here is a placeholder.
  if (wh && _lim && !_lim.body.classOk) wh.textContent = _lim.body.text;
  else if (wh)
    wh.innerHTML =
      '📊 Pop avg (' +
      escapeHTML(UP.sex) +
      ' · ' +
      upGivenBy('sex') +
      ', age ' +
      escapeHTML(UP.age) +
      ' · ' +
      upGivenBy('age') +
      '): ' +
      pop.wt +
      ' kg / ' +
      pop.ht +
      ' cm' +
      ' &nbsp;·&nbsp; 🎯 Ideal wt (BMI 22.5): ' +
      (ideal == null ? '— (enter height)' : ideal + ' kg') +
      ' &nbsp;·&nbsp; Updates when age or sex changes';
}

/* PFN-1 (Shrike 348 A3) · ONE VOCABULARY FOR A POOL. Every pooled pill names the nights it read
   against the nights it was handed, so a reader never reads a median of six as a median of ten.
   `Number.isFinite`, never the global: `isFinite(null)` is TRUE, so a null count would print. */
function oxyPoolPhrase(nPool, nTotal) {
  if (!Number.isFinite(nPool) || !Number.isFinite(nTotal)) return null;
  return nPool + ' of ' + nTotal + ' night' + (nTotal === 1 ? '' : 's');
}

/* PFN-1 (Shrike 348) · THE POOLS AND THEIR SENTENCES ARE PURE, SO THE SUITE CAN READ THEM. This
   half used to sit inside `profileAutoDetectUpdate`, which writes a DOM node and a realm global,
   so headless the pills existed only as a string nobody could ask for. `oxyAutoDetect` answers the
   pills and every pooled number beside its population; `profileAutoDetectUpdate` renders them. */
function oxyAutoDetect(allNights) {
  if (!allNights || !allNights.length) return null;

  var hrFloors = [],
    dayMs = [];
  var hrMins = [],
    hrMaxes = [],
    rmssdVals = [];
  // ANS-age component arrays (ansAges/c1s/c2s/c3s) REMOVED 2026-06-23 (DEX-METRIC-REMOVAL-AUDIT 🔴)

  allNights.forEach(function (n) {
    if (!n) return;
    /* ONE PARSER, AND A DATE THAT IS NOT A DATE NEVER ENTERS (residue
       2026-11-12-oxydex-profile-span-reads-a-date-string-with-new-date). `n.date` is date-only
       ('YYYY-MM-DD'), and `parseTimestamp` requires a time component, so midnight is named
       explicitly — the same cure as `_sortKey` in `integrator-longitudinal.js`. The old line
       pushed every `n.date` unconditionally, so an undated night reached `new Date` and the span
       printed NaN; an unparseable date is absent from the span now, never a number inside it (∅).
       Clock Contract §2 rule 4 bans `new Date(str)`: it read the DMY pair 10/06/2026 and
       05/07/2026 as MDY and reported 152 days over a true 25. */
    var dStr = String(n.date == null ? '' : n.date);
    if (/^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
      var dParsed = DexClock.parseTimestamp(dStr + ' 00:00:00');
      if (dParsed) dayMs.push(dParsed.tMs);
    }
    // Nocturnal p5 HR floor — more robust than absolute minHr
    // p5 is pre-computed in n.hrv.hrFloor during CSV parsing
    if (n.hrv && n.hrv.hrFloor > 30 && n.hrv.hrFloor < 80) hrFloors.push(n.hrv.hrFloor);
    /* PFN-1 (Shrike 348 B1) · ONE ABSENT STAT ERASED THE WHOLE PILL. These pushed `n.stats.minHr`
       unfiltered, so one night with no minimum put `undefined` in the array, `Math.min` answered
       NaN, and the falsy guard at the pill dropped the range for every night. A night that measured
       no extreme is absent from the pool, and the pill names how many nights it read. */
    if (n.stats) {
      if (typeof n.stats.minHr === 'number' && Number.isFinite(n.stats.minHr)) hrMins.push(n.stats.minHr);
      if (typeof n.stats.maxHr === 'number' && Number.isFinite(n.stats.maxHr)) hrMaxes.push(n.stats.maxHr);
    }
    // morning-% counter REMOVED (DSP-NITS-2026-07-03 §2): n.date is date-only ('YYYY-MM-DD', no 'T'),
    // so the old split('T')[1] guard was always false and morningPct was permanently 0 — and OxyDex
    // never surfaced it. hrvdex-profile.js is the working twin if a morning-% pill is ever wanted
    // (derive the hour from t0Ms via getUTCHours(), Clock Contract §5 — never string-split a date).
    if (n.hrv) {
      var rmssd = n.hrv.rmssd;
      if (rmssd != null && isFinite(rmssd)) rmssdVals.push(rmssd);
      // ANS-age 3-metric composite (C1 RMSSD·25% · C2 SDNN·40% · C3 HR-floor·35%) REMOVED
      // 2026-06-23 (DEX-METRIC-REMOVAL-AUDIT 🔴): a population age-regression dressed as a
      // personal "autonomic age" — indefensible single-number framing, no validation.
    }
  });

  var n = allNights.length;
  /* A SPAN NOBODY COULD MEASURE IS NULL, NOT 0 (residue 2026-11-11). This started at 0, and the
     caption printed `?` for anything falsy — so a single night and two recordings on ONE date read
     the same, although the second really does span zero days. Null now means unmeasurable and 0
     means measured-and-zero (∅). */
  /* A SPAN RUNS EARLIEST TO LATEST, NOT FIRST TO LAST (residue 2026-11-12). The nights arrive in
     list order, so indexing [0] and [length-1] read 2 days over a true 25 once one night sat out
     of order. Min and max answer whatever the order is. */
  var span = null;
  var spanDated = dayMs.length;
  if (spanDated > 1) {
    var lo = dayMs[0],
      hi = dayMs[0];
    for (var di = 1; di < spanDated; di++) {
      if (dayMs[di] < lo) lo = dayMs[di];
      if (dayMs[di] > hi) hi = dayMs[di];
    }
    span = Math.round((hi - lo) / 86400000);
  }

  // Median nocturnal p5 across all nights
  var hrFloorMed = hrFloors.length
    ? Math.round(
        hrFloors.sort(function (a, b) {
          return a - b;
        })[Math.floor(hrFloors.length / 2)]
      )
    : null;

  // Awake resting HR estimate:
  //   = nocturnal_p5 + 8
  // The +8 offset is a population mean (sleep HR is ~8 bpm below awake resting HR).
  // Athletes with strong autonomic tone typically show a larger dip (+12–15 bpm),
  // so the +8 estimate will underestimate awake resting HR for trained individuals.
  // Rule of thumb: if user's actual awake resting HR is known, always prefer manual entry.
  var hrRestEst = hrFloorMed ? hrFloorMed + 8 : null;

  var hrMin = hrMins.length ? Math.min.apply(null, hrMins) : null;
  var hrMax = hrMaxes.length ? Math.max.apply(null, hrMaxes) : null;
  // ANS age (ansAge / _ansBreakdown median) REMOVED 2026-06-23 (DEX-METRIC-REMOVAL-AUDIT 🔴).

  /* PFN-1 (Shrike 348 A3) · THE VO2 MEDIAN NOW SURFACES ITS POPULATION. The median reached the
     profile panel through `prefillFrom`, which carries a value and no count, so the panel named
     neither how many nights estimated a VO2 nor how many did not. The pool moved up here to sit
     beside the other pills, and the prefill below reads the same number it always did. */
  var vo2Nights = allNights.filter(function (nt) {
    return nt && nt.vo2est && Number.isFinite(nt.vo2est.vo2est) && nt.vo2est.vo2est > 0;
  });
  var vo2Med = null;
  if (vo2Nights.length) {
    var vo2s = vo2Nights
      .map(function (nt) {
        return nt.vo2est.vo2est;
      })
      .sort(function (a, b) {
        return a - b;
      });
    vo2Med = +vo2s[Math.floor(vo2s.length / 2)].toFixed(1);
  }

  // Build auto-detect text
  var parts = [];
  /* A PLURAL IS NOT A COUNT (residue 2026-11-11). One night read `1 measurements over ? days`: the
     noun never agreed with its number, and an unmeasurable span printed a sentinel inside the
     phrase. One measurement names no span, because a span needs two. */
  /* REDUCED COVERAGE ANNOTATES (CLAUDE.md §∅, owner ruling 2026-09-17). Some nights carrying no
     usable date is coverage, not a seam, so the span stands and names how many dates it read. */
  var spanPhrase = span == null ? ' over an unrecorded span' : span === 0 ? ' within one day' : ' over ' + span + ' days';
  if (span != null && spanDated < n) spanPhrase += ' (span over ' + spanDated + ' dated)';
  parts.push(n === 1 ? '1 measurement' : n + ' measurements' + spanPhrase);
  /* PFN-1 (Shrike 348 A3, B2) · A POOLED FIGURE NAMES ITS POPULATION. The pill printed the median
     of the admitted nights with no count, inside a sentence whose only number was the night total —
     so six measured nights read as ten. The pool is the nights whose HR floor sits in 30-80. */
  if (hrFloorMed) parts.push('Resting HR: ' + hrFloorMed + ' bpm (nocturnal p5, median of ' + oxyPoolPhrase(hrFloors.length, n) + ')');
  // ANS-age auto-detect pill REMOVED 2026-06-23 (DEX-METRIC-REMOVAL-AUDIT 🔴).
  if (vo2Med != null) parts.push('VO₂max: ' + vo2Med + ' mL/kg/min (median of ' + oxyPoolPhrase(vo2Nights.length, n) + ')');
  if (hrMin && hrMax) parts.push('HR range: ' + hrMin + '–' + hrMax + ' bpm (over ' + oxyPoolPhrase(Math.min(hrMins.length, hrMaxes.length), n) + ')');

  return {
    parts: parts,
    n: n,
    span: span,
    spanDated: spanDated,
    hrFloorMed: hrFloorMed,
    hrFloorNights: hrFloors.length,
    hrRestEst: hrRestEst,
    hrMin: hrMin,
    hrMax: hrMax,
    hrExtremeNights: Math.min(hrMins.length, hrMaxes.length),
    vo2Med: vo2Med,
    vo2Nights: vo2Nights.length
  };
}

function profileAutoDetectUpdate(allNights) {
  // Called after renderAll with the nights array — auto-fills from data
  var d = oxyAutoDetect(allNights);
  if (!d) return;
  var parts = d.parts;
  var hrFloorMed = d.hrFloorMed;
  var hrRestEst = d.hrRestEst;
  var vo2Med = d.vo2Med;

  // Store detected floor for Karvonen fallback
  if (hrFloorMed) window._upHRrest = hrRestEst;

  /* ANS-age exposure (window._ansAgeAvg / _ansAgeLast) REMOVED 2026-06-23
     (DEX-METRIC-REMOVAL-AUDIT 🔴): projections now use chronological age only. Kept as
     explicit null so any stray reader sees "no ANS age". */
  window._ansAgeAvg = null;
  window._ansAgeLast = null;

  var el = document.getElementById('profileAutoText');
  if (el)
    el.innerHTML = parts
      .map(function (p) {
        return '<span class="auto-pill">' + p + '</span>';
      })
      .join('');

  // ANS-age sublabel + "Projected ANS Age" hero footer REMOVED 2026-06-23
  // (DEX-METRIC-REMOVAL-AUDIT 🔴): a population age-regression shown as a personal age.

  // Auto-fill HR rest (p5 + 8) if user hasn't manually set it
  // Detected resting HR → shared DETECTED tier (NOT manual identity). window._upHRrest
  // (set above) still feeds the Karvonen zones; the unified panel shows it as "detected".
  // `_floor` lets the panel name the rate of the night beside the awake estimate. A load with no
  // pulse clears it, so the floor of an earlier file does not stay.
  if (window.DexProfile) {
    try {
      window.DexProfile.setDetected(hrRestEst ? { hrRest: hrRestEst, _floor: hrFloorMed } : {});
      if (hrRestEst) window.DexProfile.prefillFrom({ hrRest: hrRestEst });
    } catch {}
  }

  // HRV/oximetry→SBP/DBP autofill REMOVED 2026-06-23 (DEX-METRIC-REMOVAL-AUDIT 🔴):
  // cuffless BP from signals is indefensible (bpProj is already hard-null in dsp).
  // prof_sbp/prof_dbp stay USER-ENTERED cuff inputs only.

  // Auto-fill VO2 from the median night estimate into the shared DETECTED tier. The panel shows the
  // origin itself; the `profileVo2Sub` sublabel this block used to write resolved to no element.
  if (vo2Med != null && window.DexProfile) {
    try {
      window.DexProfile.prefillFrom({ vo2: vo2Med });
    } catch {}
  }

  // The panel drew itself before the load. Without this step it keeps the typical values on the screen.
  if (window._oxyPanel) window._oxyPanel.refresh();

  profileDerivedUpdate();
  // No upSave: auto-detected values live in the DETECTED tier (prefillFrom above), never
  // persisted as manual. Only explicit panel edits write manual identity (no leak).
}

function recomputeFromProfile() {
  // Re-run VO2max and Karvonen zones for every loaded night using current UP profile.
  // Called when profile changes (age, HRmax override, HRrest override).
  // Does NOT re-parse raw CSV — uses stored night stats + current UP values.
  var B = window.OxyDex._bare,
    _given = upGivenBy('age') === 'entered',
    _age = UP.age || UP_DEFAULT_AGE;
  Object.values(allNights).forEach(function (n) {
    try {
      // A refusal of the last profile leaves, and the lines below make a new record from the resting rate.
      if (n.vo2est && n.vo2est.absentReason === 'profile-limit') n.vo2est = n.vo2est.hrRest != null ? { hrRest: n.vo2est.hrRest } : null;
      // ── VO2max (Uth-Sørensen: HRmax/HRrest * 15) ───────────────
      var _hm = B.oxyHrMaxOf(_age, !_given),
        hrMax = _hm.v;
      var hrRest = UP.hrRestOverride && UP.hrRestOverride > 30 && UP.hrRestOverride < 100 ? UP.hrRestOverride : n.vo2est ? n.vo2est.hrRest : n.hrv ? n.hrv.hrFloor : null;
      if (hrRest && hrRest > 30 && hrRest < 80 && hrMax > 100) {
        // ∅ no RMSSD ⇒ no adjustment term (null), distinguishable from a measured 0.0; the estimate is the base alone
        var _rmssdAdj = n.hrv && n.hrv.rmssd != null ? +Math.max(-3, Math.min(3, (n.hrv.rmssd - 1.4) * 1.05)).toFixed(1) : null;
        var _newBase = +(15.3 * (hrMax / hrRest)).toFixed(1);
        var _newVo2 = _rmssdAdj != null ? +(_newBase + _rmssdAdj).toFixed(1) : _newBase;
        if (!n.vo2est) n.vo2est = {};
        /* §∅ THE RANGE AND THE SEE COME FROM ONE NUMBER. This block built the range from a literal
           10.8 and left `see` unwritten, so on a night with no earlier `vo2est` the card printed a
           ±10.8 range beside "±0 SEE". The width is now read from the result's own `see` where the DSP
           wrote one, which keeps a trained-athlete 5.4, and falls back to the general-population SEE
           the DSP cites (Uth 2004) — the same number the old literal used. It is then WRITTEN back, so
           the printed range and the printed SEE cannot disagree. */
        var _see = typeof n.vo2est.see === 'number' && isFinite(n.vo2est.see) ? n.vo2est.see : 10.8;
        n.vo2est.see = _see;
        n.vo2est.hrRest = hrRest;
        n.vo2est.hrMax = hrMax;
        n.vo2est.hrMaxSource = _hm.source;
        n.vo2est.ageAssumed = !_given;
        n.vo2est.rmssdAdj = _rmssdAdj;
        n.vo2est.vo2est = _newVo2;
        n.vo2est.vo2Low = +(_newVo2 - _see).toFixed(1);
        n.vo2est.vo2High = +(_newVo2 + _see).toFixed(1);
        var _vc = upVO2category(_newVo2);
        if (_vc) {
          n.vo2est.vo2Category = _vc.label;
          n.vo2est.label = _vc.label; // one table for both texts
          n.vo2est.vo2Pct = _vc.pct;
          n.vo2est.vo2Assumed = _vc.assumed;
        }
      } else if (n.vo2est && n.vo2est.vo2est == null) n.vo2est = null;
      n.vo2est = B.oxyLimitVo2(n.vo2est);
      // ── Karvonen zones + readiness (pass null rows — guard allows it now) ──
      var newKarv = B.computeKarvonenZones(null, n.hrv, n.vo2est, n.odi4, n.hypDose, n.sleepArch, n.stageProxy, _age, n.stats ? n.stats.durationMin : null, _given);
      if (newKarv) n.karv = newKarv;
    } catch {}
  });
}

function toggleProfile() {
  var body = document.getElementById('profileBody');
  var btn = document.getElementById('profileToggleBtn');
  if (!body || !btn) return;
  var isOpen = body.dataset.open !== 'false';
  body.dataset.open = isOpen ? 'false' : 'true';
  body.style.display = isOpen ? 'none' : 'block'; // explicit 'block', not '' (avoids CSS override)
  btn.textContent = isOpen ? '▼ expand' : '▲ collapse';
  btn.setAttribute('aria-expanded', isOpen ? 'false' : 'true');
}

function openProfile() {
  var body = document.getElementById('profileBody');
  var btn = document.getElementById('profileToggleBtn');
  if (!body || !btn) return;
  body.dataset.open = 'true';
  body.style.display = 'block'; // explicit 'block' overrides any CSS display:none
  btn.textContent = '▲ collapse';
  btn.setAttribute('aria-expanded', 'true');
  var panel = document.getElementById('userProfilePanel');
  if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ── Init on page load ──
(function initProfile() {
  upLoad();
  profileDerivedUpdate();
  if (window.DexProfile && window.DexProfile.renderPanel) {
    window._oxyPanel = window.DexProfile.renderPanel({
      node: 'oxydex',
      mount: 'dexProfilePanel',
      onChange: function () {
        upLoad(); // adopt the now-non-pristine shared record into UP
        profileDerivedUpdate(); // refresh the Karvonen zones and the pop-avg hint — all this function paints
        if (window.allNights && Object.keys(window.allNights).length > 0) {
          clearTimeout(window._profRenderTimer);
          window._profRenderTimer = setTimeout(function () {
            try {
              recomputeFromProfile();
              renderAll();
            } catch {}
          }, 350);
        }
      }
    });
  }
})();

// ESM-MIGRATION deep-3: publish the cross-file surface (dsp's upVO2category reach-in,
// the SpO₂ grade that render and fusion call, render's profileAutoDetectUpdate call, the app/data-act profile controls).
Object.assign(window, {
  upClassOk,
  oxyPoolPhrase,
  oxyAutoDetect,
  oxySpo2Limits,
  oxySpo2Grade,
  oxySpo2Note,
  spo2ElevNote,
  upVO2category,
  profileAutoDetectUpdate,
  toggleProfile,
  openProfile
});
// FOLLOWUPS-II item 3: the hooks that this file gives to the DSP (no longer reached bare).
/* The page loads this file BEFORE oxydex-dsp.js, so `window.OxyDex` did not exist here and the hook was never
   installed: the VO₂ class read "Unknown" until a profile edit. The set therefore stands on the window, and
   oxydex-app.js, the last script of the page, installs it. A lane that loads the DSP first installs it here. */
window.oxyProfileHooks = {
  upVO2category,
  profileLimits: upLimits,
  ageGiven: function () {
    return upGivenBy('age') === 'entered';
  }
};
if (window.OxyDex && window.OxyDex.setHooks) window.OxyDex.setHooks(window.oxyProfileHooks);
