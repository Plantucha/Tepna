<!--
  how-to-collect/libre-cgm.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->

# How to collect — CGM (Abbott FreeStyle Libre / Lingo · Dexcom)

**Device:** Abbott **FreeStyle Libre** / **LibreLinkUp** / **Lingo**, or **Dexcom** (G6/G7/ONE).
**Signal:** continuous glucose (`cgm`) — one glucose reading every 5 to 15 min, by sensor and
export, an irregularly-sampled stream (per-sample `tsMs`, no `fs` — the cgm-style shape it shares with the Welltory HRV summary).
**Adapter:** `adapters/libre-cgm.js` → wraps GlucoDex's PURE `parseCSV` (the same parser `GlucoDex.html`
uses) and emits a `SignalFrame(cgm)`; GlucoDex's headless `compute()` then runs the real glycemic
pipeline (clean → core/variability/pattern metrics → `ganglior_events`).

## Abbott FreeStyle Libre (LibreView)
1. Open **LibreView** on the web at `libreview.com`. The Libre 3 app cannot export the raw data.
2. **Glucose History → Download Glucose Data** → save the CSV.
3. ⚠️ **Set the date and time form of the LibreView account before you export.** GlucoDex reads
   `YYYY-MM-DD HH:MM` and slash dates (`MM/DD/YYYY HH:MM`, `DD/MM/YYYY HH:MM`), in 24-hour time. It
   refuses a date such as `04-13-2026` or `13-04-2026`, and a time with AM or PM. The refusal names
   the reason `timestamp-column-not-found`. Year first is the safest choice, because it has one order.
4. The file has a **Date/Time** column and a **glucose** column in either **mg/dL** or **mmol/L** —
   `parseCSV` auto-detects the unit (median < 30 ⇒ mmol/L, normalised to mg/dL internally).

## Abbott Lingo
1. In the **Lingo** app, request a data export (or use the emailed CSV).
2. Lingo exports a `Time of Glucose Reading [...], Measurement(mg/dL)` CSV, **newest-first**, with a
   trailing **±HH:MM time-zone offset** on each stamp. Both are handled: GlucoDex sorts ascending by
   floating `tMs` and the Clock Contract captures the zone (`offsetMin`) while keeping display
   viewer-timezone-independent (`getUTC*`).
3. ⚠️ **Lingo clips readings to 55–200 mg/dL.** Values beyond the clip are simply ABSENT from the
   file, so time-below/above-range, LBGI/HBGI and severe-low/high UNDER-count. GlucoDex looks for
   a pile of readings at each bound (`detectClampSaturation`). Both bounds give `vendor:'lingo'`, and
   one bound gives `lingo-like`. GlucoDex then flags the metrics that the clip changes. It needs at
   least 3 readings at a bound, and 0.3 % of the file, so it can miss a rare clip.

## Dexcom (Clarity)
1. **Dexcom Clarity** (`clarity.dexcom.com`) → **Export → CSV**.
2. The file has a **`Timestamp (YYYY-MM-DDThh:mm:ss)`** column and a **`Glucose Value (mg/dL)`**
   column. That form has one day order.

## Day order of a slash date
GlucoDex reads the order from the file. One stamp with a day above 12 proves the order, and the order
then holds for the whole file. A file that proves both orders has no order, so GlucoDex refuses its
slash dates and counts them in `rowsDropped.dayOrder`. A file that proves neither reads **month first**,
and no setting changes that. A day-first file from the first 12 days of a month then reads as the wrong
dates. A year-first export has no such problem.

## Clock Contract
Timestamps become floating wall-clock `tMs` (`Date.UTC(components)`), read back only via `getUTC*`. A
zoned Lingo stamp and a zone-free local stamp for the same wall instant resolve to the SAME `tMs`. A
row with no parseable timestamp is dropped (never fabricated to "now"). Need ≥10 readings to be usable.

## Where it goes
Drop the CSV into the **Data Unifier** or **OverDex** → the file routes to `libre-cgm` → GlucoDex
computes a `ganglior.node-export` (CGM events onto the Ganglior bus), fusing with your RR / SpO₂ /
HRV nodes. Or open **`GlucoDex.html`** directly for the full GlucoScope / AGP / TIR dashboard. The
dashboard has a **mg/dL ⇄ mmol/L display switch** in the top bar — display-only; compute, storage and
the `ganglior.node-export` stay mg/dL.
