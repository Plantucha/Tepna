/* ════ HRVDex · PROFILE & PERSONALIZATION (hrvdex-profile.js) ───────────────────────────────────────────────
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   User profile (localStorage), data-driven inference, population norms,
   age-norm application, the ANS-age card, and the profile-panel toggle.
   Plain global script — shares page scope with the other hrvdex-*.js files,
   exactly as in the original single-script monolith. No behavior change.
   Load order: hrvdex-dsp → hrvdex-render → hrvdex-profile → hrvdex-app.
   ════════════════════════════════════════════════════════════════════════ */

/* ===== DERIVED METRICS ===== */

// ══════════════════════════════════════════════════════════════════
// USER PROFILE — persisted in localStorage
// ══════════════════════════════════════════════════════════════════
const PROFILE_KEYS = ['prof_age', 'prof_sex', 'prof_weight', 'prof_height', 'prof_sbp', 'prof_dbp', 'prof_vo2gt', 'prof_hrmax', 'prof_hrrest', 'prof_elev'];
// Storage is unified onto the shared DexProfile engine (key `tepna_profile`,
// PROFILE-UNIFY-BRIEF). The DOM stays the runtime source of truth; only the
// persistence backend changes. `_hrvLoading` suppresses persistence during load
// so merely opening HRVDex never writes its HTML defaults into the shared record.
let _hrvLoading = false;
let _hrvProfileSig = null; // the profile that the derived columns were last computed over
const DXP = () => window.DexProfile;

// ══════════════════════════════════════════════════════════════════
// INFER PROFILE FROM LOADED DATA
// ══════════════════════════════════════════════════════════════════

/* The resting heart rate that a set of rows carries, and the VO₂ estimate over it.
   A resting heart rate needs a reading at rest: a morning reading, or an all-night record. The median
   of any other readings used to print as "Resting HR", so four afternoon rows at 95 bpm stored a
   resting heart rate of 95 (board #23031, item 7). Fewer than three such rows give null.
   The order for the estimate is the wearer's entry, then these rows, then the stored detected value.
   The stored value came first before, so each file took the heart rate of the file before it
   (item 3). `prefillFrom` keeps the newest recording, and this order agrees with that. */
function _hrvRestInfer(rows) {
  const atRest = rows.filter((r) => window.HRVDex._bare._hrvAtRest(r) && r._hr > 30 && r._hr < 120);
  const hrs = atRest.map((r) => r._hr).sort((a, b) => a - b);
  const nGenerated = atRest.filter((r) => r._synthetic === true).length;
  // An even count has two middle values, and its median is their mean. The rounding takes off the
  // float noise only: 58.3 and 58.4 give 58.35.
  const mid = Math.floor(hrs.length / 2);
  const median = hrs.length % 2 ? hrs[mid] : Math.round(((hrs[mid - 1] + hrs[mid]) / 2) * 1e6) / 1e6;
  const restingHR = hrs.length >= 3 ? median : null;

  const p = getProfile();
  // `ageKnown` false means a population age. The estimate then never reaches the shared record.
  const _ageKnown = p.ageKnown === true;
  const tanaka = 208 - 0.7 * (_ageKnown && p.age > 0 ? p.age : 40);
  const stored = p.hrrest_manual > 0 ? p.hrrest_manual : null;
  const rest = p.hrrest_entered > 0 ? p.hrrest_entered : restingHR != null ? restingHR : stored;
  /* §∅ — `null + 45` is 45, so an absent resting HR would wave through any manual HRmax over 45. */
  const hrmaxUsed = p.hrmax_manual >= 140 && rest != null && p.hrmax_manual > rest + 45 ? p.hrmax_manual : tanaka;
  // §∅ — an ABSENT elevation corrects nothing, so the factor is 1. It mirrors `_altFR` in hrvdex-dsp.js.
  const altF = p.elev == null || !isFinite(p.elev) || p.elev <= 1500 ? 1 : Math.max(0.55, 1 - ((p.elev - 1500) / 300) * 0.01);
  /* §∅ — Uth-Sørensen divides by the resting HR. With none, the quotient is undefined. Refuse. */
  const vo2Est = rest > 0 ? Math.round(15.3 * (hrmaxUsed / rest) * altF * 10) / 10 : null;
  return { hrs, nGenerated, restingHR, vo2Est, vo2OnDefaultAge: _vo2RestsOnDefaultAge(_ageKnown, hrmaxUsed, tanaka) };
}

function inferFromData() {
  if (!allRows || allRows.length < 3) return;

  // What the page shows reads every row. What the shared profile keeps reads the measured rows only.
  const seen = _hrvRestInfer(allRows);
  const { restingHR, vo2Est } = seen;

  // Max HR observed in ALL rows (lower bound for HRmax)
  const _hrAll = allRows.map((r) => r._hr).filter((v) => v > 0);
  /* ∅ — NO USABLE HEART RATE MEANS NO OBSERVED MAXIMUM. The `: 0` arm printed "Max HR observed:
     0 bpm" under a banner headed "Auto-detected from your data", so a dataset carrying no heart rate at
     all reported a measured maximum of zero. */
  const hrMax = _hrAll.length ? _hrAll.reduce((a, b) => Math.max(a, b), -Infinity) : null;

  // ANS AGE composite REMOVED 2026-06-23 (DEX-METRIC-REMOVAL-AUDIT 🔴): age is not inferred from HRV.
  renderANSAgeCard();

  // HRV→BP derivation REMOVED 2026-06-22 (DEX-SUITE-EXTERNAL-REVIEW-v2 §🔴): prof_sbp / prof_dbp
  // remain USER-ENTERED cuff values, and they are never filled from HRV.
  // Detected physiology → shared DETECTED tier (cross-node handoff). A generated row is not the
  // wearer, so it writes nothing there (board #23041, item 4). `prefillFrom` skips a null.
  if (DXP()) {
    const own = allRows.some((r) => r._synthetic === true) ? _hrvRestInfer(allRows.filter((r) => r._synthetic !== true)) : seen;
    try {
      DXP().prefillFrom({ hrRest: own.restingHR, vo2: own.vo2OnDefaultAge ? null : own.vo2Est });
    } catch {}
    // The panel drew its hints before this load. A field that the user filled is in the record, so it keeps its value.
    if (window._hrvPanel && window._hrvPanel.refresh) window._hrvPanel.refresh();
  }
  /* ⚠️ NO READER — measured 2026-09-05, repo-wide: `_projVO2` occurs at exactly three sites and all
     three are WRITES or comments in this file (:89, :520, :524). The live refresh at :524 is real and
     is NOT the gap; what is missing is anything that READS the global. `renderANSAgeCard()` recomputes
     from the profile rather than reading it. Kept, not deleted — a devtools console or a surface this
     scan does not cover may read it, and "unreferenced by name" is not "unreachable"
     (residue 2026-09-05-hrvdex-profile-globals-unread). */
  window._projVO2 = vo2Est;

  // Date range info
  /* PFN-1 (Shrike 346 A3) · A SPAN NOBODY COULD MEASURE IS NULL, AND THE BANNER NAMES WHAT IT READ.
     Two defects sat on these three lines. `.filter((d) => !isNaN(d))` kept an UNDATED row, because
     `_rowFromSeed` writes `_date: null` and `isNaN(null)` is FALSE — the global coerces, and
     `+null` is 0. The `(a, b) => a - b` sort then read that null as the epoch, so one undated row
     among dated ones did not answer 0: it answered a span near 20000 days. Under two dated rows the
     span answered a measured `0`, which is the one thing it was not, and the banner paired it with
     `allRows.length` described as measurements — twelve undated rows read `12 measurements over
     0 days`. The vocabulary below is `oxydex-profile.js`'s (`:410`-`:418`), not a second one:
     null is unmeasurable, 0 is measured-and-zero, and reduced coverage ANNOTATES (owner ruling
     2026-09-17) by naming the dated count beside the span. */
  const _span = hrvDaySpan(allRows);
  const morningPct = allRows.length ? Math.round((allRows.filter((r) => r._date && r._date.getUTCHours() < 10).length / allRows.length) * 100) : 0;

  // ── Populate fields (only if not already user-modified) ────────────
  function setIfEmpty(id, val, isEstimate) {
    const el = document.getElementById(id);
    if (!el) return;
    // Auto-fill only if the field still holds its default / empty value. Checks the
    // DOM (loaded from the shared DexProfile record) rather than the retired per-key
    // localStorage, preserving the original "don't clobber a user entry" semantics.
    const defaultVals = { prof_age: '35', prof_weight: '75.0', prof_height: '175.0', prof_sbp: '120', prof_dbp: '78', prof_vo2gt: '0', prof_hrmax: '0' };
    const cur = (el.value == null ? '' : String(el.value)).trim();
    if (cur === '' || cur === defaultVals[id]) el.value = val;
  }

  // Fields we CAN infer (BP intentionally NOT inferred — see HRV→BP removal above)
  // The VO₂ ground truth is a test result that the wearer enters. No estimate fills it.
  setIfEmpty('prof_hrmax', 0, false); // keep 0 = auto (use Tanaka)

  // Age is NOT auto-filled from HRV anymore (ANS-age removed 2026-06-23,
  // DEX-METRIC-REMOVAL-AUDIT 🔴). The field keeps its neutral default; the user enters
  // their real chronological age. No HRV→age sublabel.
  // Auto-fill weight + height from population norms for this age/sex
  applyAgeNorms(false);

  // Show inference summary banner
  const banner = document.getElementById('inferBanner');
  if (banner) {
    const ev = (label) => (window.HrvRegistry ? window.HrvRegistry.badgeForLabel('Resting HR') + ' ' : '') + label;
    // The stored value and the JSON leave a generated row out, so each count here names its own.
    const gen = (n) => (n ? ', ' + n + ' generated' : '');
    const nGen = allRows.filter((r) => r._synthetic === true).length;
    const nGenHr = allRows.filter((r) => r._synthetic === true && r._hr > 0).length;
    const restN = seen.hrs.length + ' morning or all-night reading' + (seen.hrs.length === 1 ? '' : 's') + gen(seen.nGenerated) + (restingHR == null ? ', 3 needed' : '');
    banner.innerHTML = [
      '🔍 <strong>Auto-detected from your data</strong> &nbsp;·&nbsp;',
      hrvSpanPhrase(allRows.length, _span) + gen(nGen),
      ' &nbsp;·&nbsp; ' + morningPct + '% morning',
      ' &nbsp;·&nbsp; ' + ev('Resting HR: ') + '<strong>' + (restingHR != null ? restingHR + ' bpm' : 'not detected') + '</strong> (' + restN + ')',
      seen.hrs.length ? ' &nbsp;·&nbsp; ' + ev('Range of these: ') + '<strong>' + seen.hrs[0] + '–' + seen.hrs[seen.hrs.length - 1] + ' bpm</strong>' : '',
      ' &nbsp;·&nbsp; ' + ev('Max HR observed: ') + '<strong>' + (hrMax != null ? hrMax + ' bpm' : 'not detected') + '</strong> (n ' + _hrAll.length + gen(nGenHr) + ')',
      ' &nbsp;·&nbsp; Enter your own values in the profile to replace these'
    ].join('');
    banner.style.display = 'block';
  }

  updateProfile();
}

function renderANSAgeCard() {
  // ANS Age + Projected-BP card REMOVED 2026-06-21 (external-review WP-A): a population
  // age regression + cuffless BP from HRV. VO₂ remains in the metrics table. The card DOM
  // (#ansAgeProjGrid/#ansAgeCard) was deleted; this no-op tolerates the missing nodes so
  // legacy callers (computeDerived / profile updates) stay wired without error.
  var grid = document.getElementById('ansAgeProjGrid');
  if (grid) grid.style.display = 'none';
}

function loadProfile() {
  if (DXP()) {
    _hrvLoading = true;
    try {
      DXP().migrate();
      if (DXP().renderPanel && !window._hrvPanel) {
        window._hrvPanel = DXP().renderPanel({
          node: 'hrvdex',
          mount: 'dexProfilePanel',
          onChange: function () {
            updateProfile();
          }
        });
      }
      // While the shared record is pristine (no real identity yet) keep HRVDex's own
      // HTML defaults so a fresh-user render is unchanged; adopt once it holds data.
      if (!DXP().isPristine()) {
        const p = DXP().get(),
          man = DXP().getRecord().manual || {};
        const set = (id, v) => {
          const el = document.getElementById(id);
          if (el != null && v != null && v !== '') el.value = v;
        };
        set('prof_age', p.age);
        const sx = document.getElementById('prof_sex');
        if (sx) sx.value = p.sex === 'F' ? 'F' : 'M';
        set('prof_weight', p.weight);
        set('prof_height', p.height);
        set('prof_sbp', p.sbp);
        set('prof_dbp', p.dbp);
        set('prof_vo2gt', man.vo2 != null ? man.vo2 : '');
        set('prof_hrmax', man.hrMax != null ? man.hrMax : '');
        set('prof_hrrest', man.hrRest != null ? man.hrRest : '');
        set('prof_elev', p.elevation != null ? p.elevation : '');
      }
    } catch {}
    updateProfile();
    _hrvLoading = false;
    return;
  }
  PROFILE_KEYS.forEach((k) => {
    const el = document.getElementById(k);
    const saved = localStorage.getItem(k);
    if (el && saved !== null) el.value = saved;
  });
  updateProfile();
}

/* ∅ — WHETHER THE VO2 ESTIMATE RESTS ON AN AGE NOBODY ENTERED. `getProfile` substitutes a
   population age (35 at the cascade, 40 at the estimate) with no marker, so the Uth-Sorensen
   estimate below could rest on an invented number and still reach the shared DETECTED tier through
   `prefillFrom` (dex-profile.js:472), where another node resolves it as a measured fact. The age
   reaches the estimate through Tanaka ONLY: an entered HRmax that passes the plausibility guard
   replaces Tanaka, and the estimate then owes the age nothing. So this answers true only when the
   age is unknown AND Tanaka supplied HRmax. ABSENCE-SURVEY row 0db08d540800. */
function _vo2RestsOnDefaultAge(ageKnown, hrmaxUsed, tanaka) {
  return ageKnown !== true && hrmaxUsed === tanaka;
}
/* ∅ — ABSENCE-SURVEY row 0db08d540800, and the height finding relayed as board entry 7280. The
   derived panel below read `p.age`, `p.weight`, `p.height`, `p.sbp` and `p.dbp` straight, and each
   one carries a POPULATION default. So the card presented a stand-in as the wearer's own number.
   Worse, the two getProfile arms disagree about a TYPED zero. The DXP arm runs `n()`, which keeps a
   finite 0, so a 0 height made `75 / 0` render `Infinity (Obese)` and the Devine ideal weight
   −88 kg. The DOM arm runs `|| 175`, so the same entry silently became the population height.
   This predicate reports which numbers the wearer entered. The panel refuses the rest and names
   the reason. It takes the flags alone, so it stays pure and the suite can slice it out. */
function _profDerivable(k) {
  const kn = (f) => (k && k[f]) === true;
  return {
    age: kn('ageKnown'),
    sex: kn('sexKnown'),
    weight: kn('weightKnown'),
    height: kn('heightKnown'),
    bp: kn('sbpKnown') && kn('dbpKnown')
  };
}
function getProfile() {
  if (DXP()) {
    const p = DXP().get(),
      man = DXP().getRecord().manual || {};
    const n = (v, d) => {
      const x = parseFloat(v);
      return isFinite(x) ? x : d;
    };
    // Detected handoff into COMPUTE (PROFILE-HANDOFF-BRIEF §1): manual wins; else a value
    // DETECTED from a loaded recording (origin==='detected'); else 0 ⇒ node auto.
    const detOr0 = (field) => {
      const mv = n(man[field], 0);
      if (mv > 0) return mv;
      const r = DXP().resolve(field);
      return r.origin === 'detected' && r.v > 0 ? r.v : 0;
    };
    /* ∅ — A FLAG THAT READS THE RESOLVED NUMBER CANNOT SEE THE SUBSTITUTION. These five flags
       tested `n(p.sbp, 0) > 0`, and `DXP().get()` resolves every field, so `popDefaults` answered
       age 42, weight 89.8, height 176.5, sbp 120 and dbp 80 for a wearer who entered nothing and
       all five flags read TRUE. The panel gate below and `hrvdex-dsp.js` d_bap both read them, so a
       seven-term Baevsky adaptation potential over population numbers reached the wearer as a
       finding about them. Residue row 2026-11-28-hrvdex-baevsky-ap-from-population-defaults.
       The ORIGIN is the only honest source, and `resolve()` has carried it since day one: 'you' and
       'detected' are the wearer's own, 'pop' and 'none' are ours. The positive-value test stays
       beside it, because `n()` keeps a typed 0 and a 0 height still renders `75 / 0` as Infinity.
       So this predicate is strictly NARROWER than the one it replaces, and it refuses nothing the
       wearer measured. */
    const _entered = (field) => {
      let r;
      try {
        r = DXP().resolve(field);
      } catch {
        return false;
      }
      return (r.origin === 'you' || r.origin === 'detected') && n(r.v, 0) > 0;
    };
    return {
      age: n(p.age, 35),
      /* ∅ — `n(p.age, 35)` answers a population age for an absent one, and the consumer could not
         tell the two apart. This flag reports which it got. ABSENCE-SURVEY row 0db08d540800. */
      ageKnown: _entered('age'),
      sex: p.sex === 'F' ? 'F' : 'M',
      // An unset sex resolves to 'M', and only its origin tells that apart from an entered one.
      sexKnown: DXP().resolve('sex').origin === 'you',
      weight: n(p.weight, 75),
      height: n(p.height, 175),
      sbp: n(p.sbp, 120),
      dbp: n(p.dbp, 78),
      /* ∅ — the same marker the age already carries, for the four other population defaults above. */
      weightKnown: _entered('weight'),
      heightKnown: _entered('height'),
      sbpKnown: _entered('sbp'),
      dbpKnown: _entered('dbp'),
      /* A GROUND TRUTH IS ENTERED, NEVER DETECTED. The detected VO₂ is this app's own estimate, and it
         drew the "VO₂ Ground Truth" line and the delta against itself (board #23031, item 2). */
      vo2gt: Math.max(0, n(man.vo2, 0)),
      hrmax_manual: n(man.hrMax, 0) > 0 ? n(man.hrMax, 0) : 0,
      hrrest_entered: n(man.hrRest, 0) > 0 ? n(man.hrRest, 0) : null,
      hrrest_manual: detOr0('hrRest'),
      elev: p.elevation != null && isFinite(n(p.elevation, NaN)) ? n(p.elevation, 0) : null // §∅ — absent ≠ sea level
    };
  }
  const _elevRaw = parseFloat(document.getElementById('prof_elev')?.value);
  const _elevEntered = isFinite(_elevRaw) ? _elevRaw : null;
  return {
    age: parseFloat(document.getElementById('prof_age')?.value) || 35,
    /* ∅ — this arm runs only without the shared record, and the field already holds 35 as its own
       default, so a stored default and an entered 35 are indistinguishable here. The identity write
       the flag guards needs DXP() and is unreachable in this arm. */
    ageKnown: parseFloat(document.getElementById('prof_age')?.value) > 0,
    sex: document.getElementById('prof_sex')?.value || 'M',
    sexKnown: !!document.getElementById('prof_sex')?.value,
    weight: parseFloat(document.getElementById('prof_weight')?.value) || 75,
    height: parseFloat(document.getElementById('prof_height')?.value) || 175,
    sbp: parseFloat(document.getElementById('prof_sbp')?.value) || 120,
    dbp: parseFloat(document.getElementById('prof_dbp')?.value) || 78,
    /* ∅ — this arm coerces a typed 0 to the population value, because `0 || 75` is 75. So the
       substitution is invisible in the number itself and only these markers can report it. */
    weightKnown: parseFloat(document.getElementById('prof_weight')?.value) > 0,
    heightKnown: parseFloat(document.getElementById('prof_height')?.value) > 0,
    sbpKnown: parseFloat(document.getElementById('prof_sbp')?.value) > 0,
    dbpKnown: parseFloat(document.getElementById('prof_dbp')?.value) > 0,
    vo2gt: parseFloat(document.getElementById('prof_vo2gt')?.value) || 0,
    hrmax_manual: parseFloat(document.getElementById('prof_hrmax')?.value) || 0,
    hrrest_entered: parseFloat(document.getElementById('prof_hrrest')?.value) || null,
    hrrest_manual: parseFloat(document.getElementById('prof_hrrest')?.value) || 0,
    /* §∅ — 0 m IS A LEGAL ELEVATION, so `|| 0` writes a sea-level MEASUREMENT for an empty field and
       no consumer can tell the two apart. The DXP arm above already answers `null` here, and the two
       arms must not disagree about the same absence. Both readers of this field take null: the
       altitude factor in this file (two sites below) and `hrvdex-dsp.js` `_altFR` answer 1, which is
       what an elevation at or under 1500 m also answers, so no shipped number moves. */
    elev: _elevEntered
  };
}

// ══════════════════════════════════════════════════════════════════
// POPULATION NORMS — auto-fill weight/height from age+sex
// Source: US NHANES 2017-2020, WHO reference data
// ══════════════════════════════════════════════════════════════════
const POP_NORMS = {
  M: {
    18: { w: 79.8, h: 177.4 },
    30: { w: 85.6, h: 177.2 },
    40: { w: 89.4, h: 176.7 },
    50: { w: 91.4, h: 175.8 },
    60: { w: 87.9, h: 174.6 },
    70: { w: 82.1, h: 172.3 }
  },
  F: {
    18: { w: 68.2, h: 163.5 },
    30: { w: 73.4, h: 163.2 },
    40: { w: 76.8, h: 162.7 },
    50: { w: 78.3, h: 161.9 },
    60: { w: 76.1, h: 160.5 },
    70: { w: 71.4, h: 158.2 }
  }
};

function getAgeBand(age) {
  if (age < 30) return '18';
  if (age < 40) return '30';
  if (age < 50) return '40';
  if (age < 60) return '50';
  if (age < 70) return '60';
  return '70';
}

function applyAgeNorms(useIdeal) {
  /* "remember last choice" states an INTENT, not a mechanism: nothing reads `_useIdeal` back, so no
     later call recovers the choice from it (measured 2026-09-05 — one site, this write). */
  window._useIdeal = useIdeal;
  const p = getProfile();
  const band = getAgeBand(p.age);
  const norm = POP_NORMS[p.sex]?.[band];
  if (!norm) return;

  /* UNREACHABLE TAIL, deliberately kept. HRVDex.src.html has defined NO `prof_*` id since the
     unified DexProfile panel replaced the per-field form, so this guard always returns and every
     line below it is dead on the current surface (measured 2026-08-19,
     DEAD-FIELD-HINTS-FLEET-FOLLOWUPS option (b)). Kept rather than deleted because it is what makes
     the function safe if a per-field profile surface is ever restored — deleting it would trade a
     no-op for a crash. Do not "simplify" this away without re-checking the ids. */
  const weightEl = document.getElementById('prof_weight');
  const heightEl = document.getElementById('prof_height');
  if (!weightEl || !heightEl) return;

  // Height: always use population average (can't be "ideal")
  const h = norm.h;
  // Weight: population average OR ideal weight (BMI 22.5)
  const w = useIdeal ? Math.round(22.5 * (h / 100) ** 2 * 10) / 10 : norm.w;

  weightEl.value = w;
  heightEl.value = h;
  weightEl.style.borderColor = '';
  heightEl.style.borderColor = '';

  updateProfile();
}

/* HPD-1 — THE DERIVED PANEL IS NOW READABLE WITHOUT A DOM. Every figure below was computed
   inside `updateProfile`, which returns at `getElementById('profileDerived')` before it reaches
   any of them, so the headless lane could assert the §∅ gates only by regex over this file's own
   source. BPD-1 measured what a source pin cannot see: main's copy passed every shape leg while
   the producer published a population mean as the reader's own measurement. So the derivation and
   the row set move here, pure over the profile record and the heart rates the loaded rows carry,
   and `updateProfile` renders what this returns. The DOM lookup and its early return stay where
   they were, so nothing after them runs in a case where it did not run before.
   Board finding 13881 asked for one behavioural leg per derived figure; this is the seam it needs. */
function hrvDerivedRows(p, hrVals) {
  /* ∅ — which of the typed measurements the wearer actually entered. Every refusal below reads this
     and never the substituted number. See `_profDerivable` above for the row and the finding. */
  const _dv = _profDerivable(p);

  // Derived values
  const bmi = p.weight / (p.height / 100) ** 2;
  const bsa = Math.sqrt((p.height * p.weight) / 3600); // Mosteller formula
  const ibw = p.sex === 'M' ? 50 + 2.3 * (p.height / 2.54 - 60) : 45.5 + 2.3 * (p.height / 2.54 - 60);
  const tanaka = Math.round(208 - 0.7 * p.age); // Tanaka 2001 HRmax
  // Guard implausible manual HRmax (must clear resting by a wide margin & sit in range)
  /* §∅ — THE PLAUSIBILITY GUARD WAS LOOSENED BY ABSENCE. `_hr` is `numOrNull` in the DSP, and this
     mean summed `s + r._hr` over EVERY row while dividing by `allRows.length` — so each row without
     a heart rate contributed 0 to the numerator and 1 to the denominator, dragging the resting HR
     DOWN. A lower `_hrRest0` makes `hrmax_manual > _hrRest0 + 45` easier to clear, so an implausible
     manual HRmax was accepted and rendered at :505 WITHOUT its "⚠ entry low" warning. Absence made a
     validity check more permissive, which is the quiet direction — the same coercion that let a week
     of absent Stress sum to an AUC of 0 (#2969).
     The mean is now over the rows that carry a reading. When NONE does there is no basis for the
     relative test at all, so it is SKIPPED rather than run against a fabricated number: the absolute
     conditions (entered, ≥ 140) still apply, and a user's own entry is not overridden by Tanaka on
     the strength of a comparison nothing supported.
     ⚠️ NOT changed, and checked before leaving it: the old `: 60` was a THRESHOLD default on an empty
     dataset, not a published measurement — the `alignFirmwareRR` class. And `_rhrProj`/`vo2Proj`
     below, this value's only other consumer, writes `window._projVO2`, which has NO READER
     repo-wide (verified today; the comment at :89 measured the same on 2026-09-05). With `_hrRest0`
     null that branch simply does not run. */
  const _hrRestVals = (hrVals || []).filter((v) => Number.isFinite(v));
  const _hrRest0 = _hrRestVals.length ? Math.round(_hrRestVals.reduce((s, v) => s + v, 0) / _hrRestVals.length) : null;
  const hrmaxValid = p.hrmax_manual > 0 && p.hrmax_manual >= 140 && (_hrRest0 == null || p.hrmax_manual > _hrRest0 + 45);
  const hrmaxRejected = p.hrmax_manual > 0 && !hrmaxValid;
  const hrmax = hrmaxValid ? p.hrmax_manual : tanaka;
  const map_ = Math.round(p.dbp + (p.sbp - p.dbp) / 3);
  const pp = p.sbp - p.dbp;
  const bmr =
    p.sex === 'M'
      ? Math.round(10 * p.weight + 6.25 * p.height - 5 * p.age + 5) // Mifflin-St Jeor male
      : Math.round(10 * p.weight + 6.25 * p.height - 5 * p.age - 161); // female

  /* HR Training Zones (Karvonen: needs HRrest — the MEAN of the rows that carry one).
     §∅ — the same coercion as the plausibility guard above, found by the guard's own test: this
     summed `s + r._hr` over EVERY row and divided by `allRows.length`, so each row without a heart
     rate pushed the resting HR down and every Karvonen boundary with it.
     ⚠️ The comment here used to say "median"; the code has always computed a MEAN. Corrected to
     describe what it does rather than changing the statistic, which would be a behaviour change
     beyond this fix — `inferFromData` separately computes a filtered MEDIAN of morning readings, so
     the file carries two different resting-HR definitions and only one of them said so. */
  const hrRest = _hrRestVals.length ? Math.round(_hrRestVals.reduce((s, v) => s + v, 0) / _hrRestVals.length) : null;
  const hrr = hrmax - hrRest; // HR Reserve
  const z1_lo = Math.round(hrRest + 0.5 * hrr),
    z1_hi = Math.round(hrRest + 0.6 * hrr);
  const z2_lo = Math.round(hrRest + 0.6 * hrr),
    z2_hi = Math.round(hrRest + 0.7 * hrr);
  const z3_lo = Math.round(hrRest + 0.7 * hrr),
    z3_hi = Math.round(hrRest + 0.8 * hrr);
  const z4_lo = Math.round(hrRest + 0.8 * hrr),
    z4_hi = Math.round(hrRest + 0.9 * hrr);
  const z5_lo = Math.round(hrRest + 0.9 * hrr);

  // VO2max absolute (L/min)
  /* §∅ — `0 × weight / 1000` printed "0.00 L/min" for an unset VO₂. The FORMULA hint beside it
     already guarded on `p.vo2gt > 0`; the VALUE did not, so the card explained that no ground
     truth was entered while stating one. */
  const vo2_abs = p.vo2gt > 0 ? ((p.vo2gt * p.weight) / 1000).toFixed(2) + ' L/min' : '—';

  // Use shared calcVo2Cat() — no duplicate table needed
  /* ∅ — the card names the absent band, in place of a category over invented cut points. */
  const _vo2Cat = p.vo2gt > 0 ? calcVo2Cat(p.vo2gt, p.age, p.sex) : null;
  const vo2CatStr = p.vo2gt > 0 ? (_vo2Cat != null ? _vo2Cat : 'no ACSM band (age ' + p.age + ' ' + p.sex + ')') : '(enter VO₂ GT)';

  // Full Baevsky AP (requires SBP+DBP)
  // BAP = 0.011×HR + 0.014×SBP + 0.008×DBP + 0.014×age + 0.009×weight - 0.009×height - 0.27
  // The same formula and source as `d_bap` in hrvdex-dsp.js.
  /* §∅ — A NULL RESTING HR IS NOT A RESTING HR OF ZERO. `hrRest` refuses below when no loaded row
     carries a heart rate, and `0.011 * null` is 0, so the card published a Baevsky AP whose first
     term had silently dropped out, and cited a Baevsky regression beside it. The Karvonen zone
     table further down already refuses on this same null; this term did not. */
  const bap_full = hrRest != null ? (0.011 * hrRest + 0.014 * p.sbp + 0.008 * p.dbp + 0.014 * p.age + 0.009 * p.weight - 0.009 * p.height - 0.27).toFixed(3) : null;

  // Percentile rank VO2max vs population (approximate from meta-analysis lookup)
  function vo2Percentile(vo2, age, sex) {
    // Cooper Institute data by age band (male)
    const mPerc = {
      '20-29': [
        [31, 5],
        [37, 20],
        [42, 40],
        [49, 60],
        [55, 80],
        [62, 95]
      ],
      '30-39': [
        [29, 5],
        [35, 20],
        [40, 40],
        [46, 60],
        [52, 80],
        [59, 95]
      ],
      '40-49': [
        [25, 5],
        [31, 20],
        [36, 40],
        [42, 60],
        [49, 80],
        [56, 95]
      ],
      '50-59': [
        [22, 5],
        [27, 20],
        [31, 40],
        [37, 60],
        [44, 80],
        [51, 95]
      ],
      '60-69': [
        [18, 5],
        [23, 20],
        [27, 40],
        [32, 60],
        [38, 80],
        [45, 95]
      ]
    };
    const fPerc = {
      '20-29': [
        [26, 5],
        [31, 20],
        [36, 40],
        [41, 60],
        [48, 80],
        [55, 95]
      ],
      '30-39': [
        [24, 5],
        [29, 20],
        [33, 40],
        [39, 60],
        [45, 80],
        [52, 95]
      ],
      '40-49': [
        [21, 5],
        [25, 20],
        [29, 40],
        [34, 60],
        [40, 80],
        [47, 95]
      ],
      '50-59': [
        [18, 5],
        [22, 20],
        [26, 40],
        [30, 60],
        [37, 80],
        [44, 95]
      ],
      '60-69': [
        [15, 5],
        [19, 20],
        [22, 40],
        [27, 60],
        [34, 80],
        [40, 95]
      ]
    };
    /* §∅ — AN UNSET VO₂ WAS RANKED, NOT REFUSED. `p.vo2gt` is 0 when no ground truth was entered and
       none was detected — a documented PROTOCOL value from `detOr0` ("else 0 ⇒ node auto"), not a
       measurement. This function had no unset branch: 0 sits below the first Cooper point, so the
       interpolation loop never matched and the tail `: 1` published the **1st percentile** — the
       worst possible fitness ranking, derived from no data at all.
       The protocol 0 is deliberate and is NOT changed here; what was wrong is a display layer that
       turned it into a reported number. `vo2CatStr` one line from the other site already refuses
       with "(enter VO₂ GT)", so the idiom was in the file. */
    if (!(vo2 > 0) || !isFinite(vo2)) return null;
    const bin = age < 30 ? '20-29' : age < 40 ? '30-39' : age < 50 ? '40-49' : age < 60 ? '50-59' : '60-69';
    const table = sex === 'M' ? mPerc : fPerc;
    const pts = table[bin] || table['40-49'];
    for (let j = 0; j < pts.length - 1; j++) {
      if (vo2 >= pts[j][0] && vo2 < pts[j + 1][0]) {
        const frac = (vo2 - pts[j][0]) / (pts[j + 1][0] - pts[j][0]);
        return Math.round(pts[j][1] + frac * (pts[j + 1][1] - pts[j][1]));
      }
    }
    return vo2 >= pts[pts.length - 1][0] ? 99 : 1;
  }
  const vo2Perc = vo2Percentile(p.vo2gt, p.age, p.sex);
  const bmiCat = bmi < 18.5 ? 'Underweight' : bmi < 25 ? 'Normal' : bmi < 30 ? 'Overweight' : 'Obese';
  const _inch = (p.height / 2.54).toFixed(0);
  /* ∅ — the refusal text each card shows in place of a number nobody entered. It names the input,
     so the reader learns WHICH measurement the panel waits for. */
  const _ab = (what) => 'no ' + what + ' entered';
  const _bapOk = bap_full != null && _dv.age && _dv.bp && _dv.height && _dv.weight;
  // Altitude factor for the VO₂ projection below. The lbl_* field hints that used to
  // render here were removed 2026-08-19: HRVDex.src.html defines no lbl_ id at all, so
  // every write was a guarded no-op (DEAD-FIELD-HINTS-FLEET-2026-08-19-BRIEF.md).
  // §∅ — the same explicit absent-elevation guard as `_altF` above; an absent elevation answers 1.
  const altFactor = p.elev == null || !isFinite(p.elev) ? 1 : p.elev <= 1500 ? 1 : Math.max(0.55, 1 - ((p.elev - 1500) / 300) * 0.01);
  const groups = [
    {
      label: 'Body composition',
      items: [
        {
          label: 'BMI',
          value: _dv.height && _dv.weight ? bmi.toFixed(1) + ' (' + bmiCat + ')' : '—',
          formula: _dv.height && _dv.weight ? 'kg ÷ m² = ' + p.weight + ' ÷ ' + (p.height / 100).toFixed(2) + '²' : _ab('height or weight')
        },
        {
          label: 'IBW',
          value: _dv.height && _dv.sex ? ibw.toFixed(1) + ' kg' : '—',
          formula: _dv.height && _dv.sex ? 'Devine: ' + (p.sex === 'M' ? '50' : '45.5') + ' + 2.3·(' + _inch + 'in−60)' : _ab(_dv.height ? 'sex' : 'height')
        },
        {
          label: 'BSA',
          value: _dv.height && _dv.weight ? bsa.toFixed(2) + ' m²' : '—',
          formula: _dv.height && _dv.weight ? 'Mosteller: √(' + p.height + '·' + p.weight + '/3600)' : _ab('height or weight')
        },
        {
          label: 'BMR',
          value: _dv.height && _dv.weight && _dv.age && _dv.sex ? bmr + ' kcal' : '—',
          formula: _dv.height && _dv.weight && _dv.age ? (_dv.sex ? 'Mifflin: 10·w+6.25·h−5·a' + (p.sex === 'M' ? '+5' : '−161') : _ab('sex')) : _ab('height, weight or age')
        }
      ]
    },
    {
      label: 'Cardiovascular',
      items: [
        {
          label: 'HRmax',
          value: hrmaxValid || _dv.age ? hrmax + ' bpm' : '—',
          formula: hrmaxRejected
            ? _dv.age
              ? '⚠ entry low → Tanaka 208−0.7·' + p.age
              : '⚠ entry low, and ' + _ab('age')
            : hrmaxValid
              ? 'your entry'
              : _dv.age
                ? 'Tanaka: 208−0.7·' + p.age
                : _ab('age')
        },
        { label: 'MAP', value: _dv.bp ? map_ + ' mmHg' : '—', formula: _dv.bp ? 'DBP + ⅓(SBP−DBP)' : _ab('blood pressure') },
        { label: 'Pulse pressure', value: _dv.bp ? pp + ' mmHg' : '—', formula: _dv.bp ? 'SBP − DBP = ' + p.sbp + '−' + p.dbp : _ab('blood pressure') },
        {
          label: 'BAP (full)',
          value: _bapOk ? bap_full : '—',
          formula: _bapOk ? 'Baevsky regression (Konstantinova 2019)' : bap_full == null ? 'no resting HR measured' : _ab('age, blood pressure or a body measurement')
        }
      ]
    },
    {
      label: 'Respiratory / fitness',
      items: [
        {
          label: 'VO₂ absolute',
          value: _dv.weight ? vo2_abs : '—',
          formula: p.vo2gt > 0 ? (_dv.weight ? 'VO₂·weight/1000 = ' + p.vo2gt + '·' + p.weight + '/1000' : _ab('weight')) : 'enter VO₂max ground truth'
        },
        { label: 'VO₂ category', value: _dv.age && _dv.sex ? vo2CatStr : '—', formula: _dv.age ? (_dv.sex ? 'ACSM age·sex norms' : _ab('sex')) : _ab('age') },
        {
          label: 'VO₂ percentile',
          value: _dv.age && _dv.sex && vo2Perc != null ? '~' + vo2Perc + 'th' : '—',
          formula:
            _dv.age && !_dv.sex
              ? _ab('sex')
              : _dv.age
                ? 'Cooper bands (' + (p.age < 30 ? '20s' : p.age < 40 ? '30s' : p.age < 50 ? '40s' : p.age < 60 ? '50s' : '60+') + ' ' + (p.sex === 'M' ? 'M' : 'F') + ')'
                : _ab('age')
        }
      ]
    }
  ];
  /* The scalars travel beside the rows because the zone table and the VO₂ projection in
     `updateProfile` read them, and because a leg that asserts a printed string learns nothing about
     the number behind it. `hrRestN` is the count the Karvonen caption states (PFN-1). */
  return {
    groups,
    _dv,
    bmi,
    bmiCat,
    bsa,
    ibw,
    tanaka,
    hrmax,
    hrmaxValid,
    hrmaxRejected,
    map_,
    pp,
    bmr,
    hrRest,
    hrRestN: _hrRestVals.length,
    hrr,
    z1_lo,
    z1_hi,
    z2_lo,
    z2_hi,
    z3_lo,
    z3_hi,
    z4_lo,
    z4_hi,
    z5_lo,
    vo2_abs,
    vo2CatStr,
    vo2Perc,
    bapFull: bap_full,
    bapOk: _bapOk,
    altFactor
  };
}

function updateProfile() {
  // Persist to the shared DexProfile record (key `tepna_profile`) — identity unified
  // across the suite. Override fields keep `0 = auto` (stored only when set).
  // Skipped during load (`_hrvLoading`) so HTML defaults never contaminate the record.
  if (DXP()) {
    /* `prof_age` is absent from HRVDex.src.html (unified panel, 2026-08-19) so this branch does
       not run on the current surface; the DexProfile record is written by the panel itself. Guard
       kept for the restored-surface case — see applyAgeNorms above. */
    if (!_hrvLoading && document.getElementById('prof_age'))
      try {
        const g = (id) => {
          const e = document.getElementById(id);
          return e ? e.value : '';
        };
        const num = (v) => {
          const n = parseFloat(v);
          return isFinite(n) ? n : null;
        };
        DXP().setManual('age', num(g('prof_age')));
        DXP().setManual('sex', g('prof_sex'));
        DXP().setManual('weight', num(g('prof_weight')));
        DXP().setManual('height', num(g('prof_height')));
        DXP().setManual('sbp', num(g('prof_sbp')));
        DXP().setManual('dbp', num(g('prof_dbp')));
        DXP().setManual('vo2', num(g('prof_vo2gt')) > 0 ? num(g('prof_vo2gt')) : null);
        DXP().setManual('hrMax', num(g('prof_hrmax')) > 0 ? num(g('prof_hrmax')) : null);
        DXP().setManual('hrRest', num(g('prof_hrrest')) > 0 ? num(g('prof_hrrest')) : null);
        DXP().setManual('elevation', num(g('prof_elev')));
      } catch {}
  } else {
    PROFILE_KEYS.forEach((k) => {
      const el = document.getElementById(k);
      if (el) localStorage.setItem(k, el.value);
    });
  }

  const p = getProfile();
  /* The resting heart rates the loaded rows carry. The mean, the plausibility guard it feeds and
     every §∅ refusal live in `hrvDerivedRows` above; this arm only reads the realm global. */
  const _hrVals = typeof allRows !== 'undefined' && allRows ? allRows.map((r) => r._hr) : [];
  const D = hrvDerivedRows(p, _hrVals);
  const _dv = D._dv;
  const _hrRest0 = D.hrRest;
  const hrRest = D.hrRest;
  const hrmax = D.hrmax;
  const altFactor = D.altFactor;
  /* The Karvonen boundaries and the caption's own n, which the zone table below prints. */
  const { hrRestN, z1_lo, z1_hi, z2_lo, z2_hi, z3_lo, z3_hi, z4_lo, z4_hi, z5_lo } = D;

  // Render derived — O2Ring grouped structure
  const d = document.getElementById('profileDerived');
  if (!d) return;
  const di = (label, val, f) => `<div class="prof-derived-item"><b>${label}</b> ${val}${f ? `<span class="pdi-formula">${f}</span>` : ''}</div>`;
  const grp = (label, items) => `<div class="pd-group"><span class="pd-group-label">${label}</span><div class="pd-group-grid">${items}</div></div>`;
  d.innerHTML = D.groups.map((g) => grp(g.label, g.items.map((it) => di(it.label, it.value, it.formula)).join(''))).join('');

  /* 🔴 THE COMMENT HERE WAS FALSE AND IS THE REASON THIS ROW EXISTS. It read "consumed by VO₂
     projection". No VO₂ projection reads it: the projection below uses the LOCAL `altFactor`, which
     `hrvDerivedRows` returns beside the rows,
     and `_hrvProfileAlt` occurs repo-wide at exactly three sites — this line plus its inlined copies in
     `HRVDex.html` and `docs/HRVDex.html`. A comment asserting a consumer is what stops the next reader
     from checking, which is the one failure a producing file cannot see about itself. */
  window._hrvProfileAlt = altFactor;

  // Recompute the VO₂ projection live (inferFromData only runs at load, so
  // changing HRmax / Resting HR / Elevation must refresh _projVO2 + the hint here)
  const _rhrProj = p.hrrest_manual > 0 ? p.hrrest_manual : _hrRest0;
  if (_rhrProj > 0) {
    const vo2Proj = Math.round(15.3 * (hrmax / _rhrProj) * altFactor * 10) / 10;
    window._projVO2 = vo2Proj;
    if (typeof renderANSAgeCard === 'function' && typeof allRows !== 'undefined' && allRows.length) renderANSAgeCard();
  }

  // Populate HR zones separately
  /* `profileZones` is absent from HRVDex.src.html (2026-08-19), so the HR-zone table below never
     renders on the current surface. Guarded, not deleted — same reasoning as applyAgeNorms. */
  const pz = document.getElementById('profileZones');
  /* §∅ — with no measured resting HR there is no Heart Rate Reserve and therefore no zones: every
     boundary below derives from `hrRest`, so rendering them would publish five NaNs as training
     targets. The table is skipped rather than drawn empty. */
  if (pz && hrRest != null) {
    const zr = (label, lo, hi, cls) => `<div class="prof-zone-row ${cls}"><span class="prof-zone-label">${label}</span><span class="prof-zone-val">${lo}–${hi} bpm</span></div>`;
    /* PFN-1 (Shrike 346 B1) · FIVE BANDS REST ON ONE NUMBER, SO THE CAPTION NAMES IT AND ITS n.
       `hrRest` is the MEAN of the rows that carry a heart rate, and this file holds a SECOND
       resting-HR definition (the morning median at `:48`). The caption said neither, so a reader
       could not tell which statistic moved the bands, nor over how many rows. */
    const zCap = 'Karvonen HR Zones · HRrest ' + hrRest + ' bpm (mean of ' + hrRestN + ' row' + (hrRestN === 1 ? '' : 's') + ' carrying one)';
    document.getElementById('profileZones').innerHTML =
      '<div class="prof-zone-label-sm">' +
      zCap +
      '</div>' +
      zr('Z1 Recovery', z1_lo, z1_hi, 'zone-1') +
      zr('Z2 Aerobic', z2_lo, z2_hi, 'zone-2') +
      zr('Z3 Threshold', z3_lo, z3_hi, 'zone-3') +
      zr('Z4 Lactate', z4_lo, z4_hi, 'zone-4') +
      `<div class="prof-zone-row zone-5"><span class="prof-zone-label">Z5 Max</span><span class="prof-zone-val">${z5_lo}+ bpm</span></div>`;
  }

  /* The VO₂ and adaptation-potential columns read the profile, so a changed profile computes them
     again before the redraw. Without this they kept the old age and blood pressure until the next
     file load (board #23031, item 5). An unchanged profile computes nothing. */
  const _sig = JSON.stringify(p);
  const _changed = _sig !== _hrvProfileSig;
  _hrvProfileSig = _sig;
  if (typeof allRows !== 'undefined' && allRows.length > 0) {
    if (_changed) window.HRVDex._bare.computeDerived();
    if (typeof renderANSAgeCard === 'function') renderANSAgeCard();
    rerender();
  }
}

function calcVo2Cat(vo2, age, sex) {
  // age and sex passed from caller to avoid getProfile() DOM read per row
  const maleNorms = {
    '20-24': [37.1, 42.2, 46.2, 52.1],
    '25-29': [36.2, 40.0, 44.2, 49.4],
    '30-34': [34.6, 38.5, 42.4, 47.4],
    '35-39': [32.5, 36.7, 40.8, 45.4],
    '40-44': [31.1, 35.4, 38.9, 43.7],
    '45-49': [28.7, 32.3, 35.9, 40.5],
    '50-54': [26.1, 30.9, 33.8, 37.4],
    '55-59': [24.5, 28.0, 31.4, 34.3],
    '60-64': [23.3, 25.6, 27.8, 31.2],
    '65-69': [19.8, 22.7, 25.6, 27.9]
  };
  const femaleNorms = {
    '20-24': [31.0, 35.2, 38.6, 43.9],
    '25-29': [29.4, 33.4, 36.7, 41.0],
    '30-34': [27.7, 31.4, 34.4, 38.6],
    '35-39': [25.8, 29.5, 32.5, 37.7],
    '40-44': [24.5, 27.8, 30.9, 35.0],
    '45-49': [22.8, 26.2, 29.0, 32.3],
    '50-54': [20.8, 24.0, 26.7, 29.4],
    '55-59': [20.0, 22.0, 24.3, 26.6]
  };
  const ab =
    age < 25
      ? '20-24'
      : age < 30
        ? '25-29'
        : age < 35
          ? '30-34'
          : age < 40
            ? '35-39'
            : age < 45
              ? '40-44'
              : age < 50
                ? '45-49'
                : age < 55
                  ? '50-54'
                  : age < 60
                    ? '55-59'
                    : age < 65
                      ? '60-64'
                      : '65-69';
  /* ∅ — AN ABSENT ACSM BAND IS NOT A SET OF CUT POINTS. `femaleNorms` stops at '55-59', so every
     woman aged 60 or over fell on the invented [25, 30, 35, 40, 45] ladder and read a category computed
     from numbers no paper carries. The male table runs to '65-69', which is why the gap stayed hidden. */
  const t = (sex === 'M' ? maleNorms : femaleNorms)[ab];
  if (!t) return null;
  if (vo2 < t[0]) return 'Very Poor';
  if (vo2 < t[1]) return 'Poor';
  if (vo2 < t[2]) return 'Fair';
  if (vo2 < t[3]) return 'Good';
  // The table holds four cuts per band, so it has five tiers. One band used to hold a fifth cut,
  // and the same VO2 max then read 'Superior' at 44 and 'Excellent' at 45.
  return 'Excellent';
}

// ── Profile panel collapse toggle ─────────────────────────────
function toggleProfilePanel() {
  var body = document.getElementById('profileBody');
  var btn = document.getElementById('profileToggleBtn');
  var ad = document.getElementById('profileAutoDetect');
  var ib = document.getElementById('inferBanner');
  if (!body) return;
  var collapsed = body.style.display === 'none';
  body.style.display = collapsed ? '' : 'none';
  if (ad) ad.style.display = collapsed ? '' : 'none';
  /* The banner travels with the panel, and NOT by clearing the inline style: the `#inferBanner` CSS
     rule is `display:none`, so `''` would revert an expanded panel to a hidden banner. Expanding shows
     it only when `inferFromData()` has filled it — an empty strip would read as a summary of nothing. */
  if (ib) ib.style.display = collapsed ? (ib.innerHTML ? 'block' : 'none') : 'none';
  if (btn) btn.textContent = collapsed ? '▲ collapse' : '▼ expand';
}

// ESM-MIGRATION deep-3: profile is now an ES module — publish the cross-file surface
// (hrvdex-dsp's inferFromData/getProfile/calcVo2Cat reach-ins, hrvdex-app's loadProfile/
// toggleProfilePanel calls, and the updateProfile data-act wrapper).
/* PFN-1 (Shrike 346 A3) · THE SPAN AND ITS SENTENCE, BOTH PURE AND BOTH TESTABLE.
   `hrvDaySpan` answers `{ days, dated }`: `days` is null when fewer than two rows carry a date, so
   an unmeasurable span can never read as a measured one. It counts calendar days with both ends, as
   the store banner and the export do. `dated` is the population the span was taken over. The date predicate asks for a finite `getTime()`, never the global `isNaN`, which
   accepts a null (see the call site), and never `instanceof Date`, which answers false for a Date
   built in another realm — the headless suite builds one. `hrvSpanPhrase` is the only place the
   two numbers become words. One measurement names no span, because a span needs two. */
function hrvDaySpan(rows) {
  const ms = (rows || [])
    .map((r) => (r && r._date && typeof r._date.getTime === 'function' ? r._date.getTime() : NaN))
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b);
  return { days: ms.length > 1 ? window.HRVDex._bare._calendarSpanDays(ms[0], ms[ms.length - 1]) : null, dated: ms.length };
}
function hrvSpanPhrase(nRows, span) {
  const s = span || { days: null, dated: 0 };
  if (nRows === 1) return '1 measurement';
  const phrase = s.days == null ? ' over an unrecorded span' : s.days === 1 ? ' within one day' : ' over ' + s.days + ' days';
  const cover = s.days != null && s.dated < nRows ? ' (span over ' + s.dated + ' dated)' : '';
  return nRows + ' measurements' + phrase + cover;
}

Object.assign(window, {
  hrvDerivedRows,
  inferFromData,
  hrvDaySpan,
  hrvSpanPhrase,
  loadProfile,
  getProfile,
  updateProfile,
  calcVo2Cat,
  toggleProfilePanel
});
// FOLLOWUPS-II item 3: inject profile's compute-input hooks into the DSP (no longer reached bare).
if (window.HRVDex && window.HRVDex.setHooks) window.HRVDex.setHooks({ inferFromData, getProfile, calcVo2Cat });
