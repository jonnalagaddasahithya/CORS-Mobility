#!/usr/bin/env node
// gnsslog2rinex.js
//
// Converts a raw GNSS log recorded by the app (Google "GnssLogger" text format: Raw + Fix rows,
// written by android/.../gnss/RawGnssRecorder.kt) into a RINEX 3.03 observation file that RTKLIB
// (rnx2rtkp / RTKPOST) can process against CORS corrections.
//
// Usage:  node tools/gnss/gnsslog2rinex.js <gnss_log_YYYYMMDD_HHMMSS.txt> [out.obs]
//
// Writes:
//   <name>.obs              RINEX 3.03 observations (pseudorange C, carrier phase L, Doppler D, C/N0 S)
//   <name>_phone_fixes.csv  the phone's own positions during the walk (to compare against RTKLIB)
//
// Signals: GPS L1 C/A, GLONASS G1, Galileo E1, BeiDou B1I, QZSS L1 (plus L5/E5a if a phone has them).
// Formulas follow Google's GPS Measurement Tools / the GSA white paper "Using GNSS raw measurements
// on Android devices". Nanosecond times are handled as BigInt where they exceed 2^53.

'use strict';
const fs = require('fs');
const path = require('path');

const C = 299792458;
const NS_WEEK = 604800n * 1000000000n;
const NS_DAY = 86400n * 1000000000n;
const WEEK_NS = 604800e9;
const DAY_NS = 86400e9;
const GPS_EPOCH_MS = Date.UTC(1980, 0, 6);
const GLO_LEAP_NS = 18e9; // GPS - UTC leap seconds (since 2017)
const BDS_OFFSET_NS = 14e9; // BDT = GPST - 14 s

// GnssMeasurement.STATE_* bits
const ST = {
  CODE_LOCK: 1, TOW_DECODED: 8, MSEC_AMBIGUOUS: 16, GLO_TOD_DECODED: 128,
  GAL_E1C_2ND_CODE_LOCK: 2048, TOW_KNOWN: 16384, GLO_TOD_KNOWN: 32768,
};
// GnssMeasurement.ADR_STATE_* bits
const ADR = { VALID: 1, RESET: 2, CYCLE_SLIP: 4, HALF_CYCLE_RESOLVED: 8, HALF_CYCLE_REPORTED: 16 };
// GnssStatus.CONSTELLATION_* -> RINEX system letter
const SYS = { 1: 'G', 3: 'R', 4: 'J', 5: 'C', 6: 'E' };
const SYS_ORDER = ['G', 'R', 'E', 'C', 'J'];

function bandOf(sys, f) {
  if (!f) return sys === 'C' ? '2' : '1';
  const mhz = f / 1e6;
  if (sys === 'R') return mhz > 1500 ? '1' : '2';
  if (Math.abs(mhz - 1575.42) < 2) return '1';
  if (Math.abs(mhz - 1561.098) < 2) return '2'; // BeiDou B1I
  if (Math.abs(mhz - 1176.45) < 2) return '5'; // L5 / E5a / B2a
  if (Math.abs(mhz - 1207.14) < 2) return '7'; // E5b / B2b
  if (Math.abs(mhz - 1227.6) < 2) return '2'; // GPS L2
  return '1';
}

function defaultAttr(sys, band) {
  if (sys === 'C') return band === '5' ? 'P' : 'I';
  if (band === '5') return sys === 'E' ? 'Q' : 'Q';
  return 'C';
}

function satId(sys, svid) {
  let n = svid;
  if (sys === 'J') n = svid - 192;
  if (sys === 'R' && (svid < 1 || svid > 27)) return null; // FCN-only GLONASS ids (93-106): no slot number
  if (n < 1 || n > 99) return null;
  return sys + String(n).padStart(2, '0');
}

function num(s) {
  return s === undefined || s === '' ? NaN : Number(s);
}

function parse(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  let rawCols = null;
  let fixCols = null;
  const header = { model: '', hw: '', note: '' };
  const raws = [];
  const fixes = [];
  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith('#')) {
      const t = line.slice(1).trim();
      if (t.startsWith('Raw,')) rawCols = t.split(',');
      else if (t.startsWith('Fix,')) fixCols = t.split(',');
      else if (t.startsWith('Version:')) {
        header.model = (t.match(/Model: (.*?)(?: GNSS|$)/) || [])[1] || '';
        header.hw = (t.match(/GNSSHardwareModelName: (.*)$/) || [])[1] || '';
      } else if (t.startsWith('Note:')) header.note = t.slice(5).trim();
      continue;
    }
    const f = line.split(',');
    if (f[0] === 'Raw' && rawCols) {
      const o = {};
      rawCols.forEach((k, i) => (o[k] = f[i]));
      raws.push(o);
    } else if (f[0] === 'Fix' && fixCols) {
      const o = {};
      fixCols.forEach((k, i) => (o[k] = f[i]));
      fixes.push(o);
    }
  }
  if (!rawCols) throw new Error('No "# Raw," header line: is this a GnssLogger-format file?');
  return { header, raws, fixes };
}

/** One Raw row -> { epochKey, gps time, sat, code, C, L, D, S, lli } or null if unusable. */
function measurement(r, stats) {
  const sys = SYS[Number(r.ConstellationType)];
  if (!sys) return stats.skip('constellation'), null;
  const svid = Number(r.Svid);
  const sat = satId(sys, svid);
  if (!sat) return stats.skip('svid'), null;
  if (!r.FullBiasNanos) return stats.skip('no clock bias'), null;

  const state = Number(r.State);
  const f = num(r.CarrierFrequencyHz);
  const band = bandOf(sys, f);
  const freq = f || (sys === 'C' ? 1561.098e6 : 1575.42e6);
  const lambda = C / freq;
  const attr = r.CodeType && r.CodeType.length === 1 ? r.CodeType : defaultAttr(sys, band);
  const code = band + attr;

  // Receiver time of the epoch in GPS time (exact integer part as BigInt).
  const gpsNanosInt = BigInt(r.TimeNanos) - BigInt(r.FullBiasNanos);
  const bias = num(r.BiasNanos) || 0;
  const week = gpsNanosInt / NS_WEEK;
  const nanosInWeek = Number(gpsNanosInt - week * NS_WEEK) - bias;
  const nanosInDay = Number(gpsNanosInt % NS_DAY) - bias;
  const offset = num(r.TimeOffsetNanos) || 0;
  const tTx = num(r.ReceivedSvTimeNanos);

  // Pseudorange: valid only with code lock + known time of week (time of day for GLONASS).
  let C1 = NaN;
  const uncOk = num(r.ReceivedSvTimeUncertaintyNanos) <= 500;
  if ((state & ST.CODE_LOCK) && !(state & ST.MSEC_AMBIGUOUS) && uncOk) {
    let tRx = null;
    let period = WEEK_NS;
    if (sys === 'R') {
      if (state & (ST.GLO_TOD_DECODED | ST.GLO_TOD_KNOWN)) {
        tRx = (((nanosInDay + offset + 3 * 3600e9 - GLO_LEAP_NS) % DAY_NS) + DAY_NS) % DAY_NS;
        period = DAY_NS;
      }
    } else if (sys === 'C') {
      if (state & (ST.TOW_DECODED | ST.TOW_KNOWN)) tRx = nanosInWeek + offset - BDS_OFFSET_NS;
    } else if (state & (ST.TOW_DECODED | ST.TOW_KNOWN)) {
      tRx = nanosInWeek + offset;
    } else if (sys === 'E' && (state & ST.GAL_E1C_2ND_CODE_LOCK)) {
      tRx = (nanosInWeek + offset) % 1e8; // only the 100 ms E1C secondary code is known
      period = 1e8;
    }
    if (tRx !== null) {
      let pr = tRx - tTx;
      if (pr > period / 2) pr -= period;
      if (pr < -period / 2) pr += period;
      const meters = (pr * 1e-9) * C;
      if (meters > 1.5e7 && meters < 4.5e7) C1 = meters;
      else stats.skip('pseudorange out of range');
    } else stats.skip('time of week unknown');
  } else stats.skip('no code lock / ambiguous');

  // Carrier phase (cycles) from the accumulated delta range.
  const adrState = Number(r.AccumulatedDeltaRangeState) || 0;
  const adrM = num(r.AccumulatedDeltaRangeMeters);
  let L = NaN;
  let lli = 0;
  if ((adrState & ADR.VALID) && adrM && isFinite(adrM)) {
    L = adrM / lambda;
    if (adrState & (ADR.RESET | ADR.CYCLE_SLIP)) lli |= 1;
    if ((adrState & ADR.HALF_CYCLE_REPORTED) && !(adrState & ADR.HALF_CYCLE_RESOLVED)) lli |= 2;
  }
  const prr = num(r.PseudorangeRateMetersPerSecond);
  const D = isFinite(prr) ? -prr / lambda : NaN;
  const S = num(r.Cn0DbHz);

  if (!isFinite(C1) && !isFinite(L)) return null;
  const glonassFcn = sys === 'R' && f ? Math.round((f - 1602e6) / 562.5e3) : null;
  return {
    key: r.TimeNanos,
    week: Number(week),
    tow: nanosInWeek * 1e-9,
    disc: Number(r.HardwareClockDiscontinuityCount) || 0,
    sys, sat, code, C1, L, D, S, lli, glonassFcn,
  };
}

function gpsToDate(week, tow) {
  return new Date(GPS_EPOCH_MS + week * 604800000 + tow * 1000);
}

const hdr = (content, label) => content.padEnd(60).slice(0, 60) + label.padEnd(20) + '\n';
const f14 = (v) => (isFinite(v) ? v.toFixed(3).padStart(14) : ''.padStart(14));

function ecef(latDeg, lonDeg, h) {
  const a = 6378137.0;
  const e2 = 6.69437999014e-3;
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const N = a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
  return [(N + h) * Math.cos(lat) * Math.cos(lon), (N + h) * Math.cos(lat) * Math.sin(lon), (N * (1 - e2) + h) * Math.sin(lat)];
}

function main() {
  const input = process.argv[2];
  if (!input) {
    console.error('Usage: node tools/gnss/gnsslog2rinex.js <gnss_log_*.txt> [out.obs]');
    process.exit(2);
  }
  const base = input.replace(/\.txt$/i, '');
  const out = process.argv[3] || `${base}.obs`;
  const { header, raws, fixes } = parse(input);

  const skipped = {};
  const stats = { skip: (why) => (skipped[why] = (skipped[why] || 0) + 1) };

  // Group measurements into epochs, in time order.
  const epochs = new Map();
  for (const r of raws) {
    const m = measurement(r, stats);
    if (!m) continue;
    if (!epochs.has(m.key)) epochs.set(m.key, { week: m.week, tow: m.tow, disc: m.disc, sats: new Map() });
    const e = epochs.get(m.key);
    if (!e.sats.has(m.sat)) e.sats.set(m.sat, {});
    e.sats.get(m.sat)[m.code] = m;
  }
  const list = [...epochs.values()].filter((e) => e.sats.size > 0).sort((a, b) => a.week - b.week || a.tow - b.tow);
  if (!list.length) throw new Error('No usable measurements in the log');

  // Observation types per system, and GLONASS frequency channels.
  const codes = {};
  const glo = new Map();
  for (const e of list) {
    for (const [sat, sigs] of e.sats) {
      const sys = sat[0];
      codes[sys] = codes[sys] || new Set();
      for (const [code, m] of Object.entries(sigs)) {
        codes[sys].add(code);
        if (m.glonassFcn !== null && m.glonassFcn !== undefined) glo.set(sat, m.glonassFcn);
      }
    }
  }
  const obsTypes = {};
  for (const sys of SYS_ORDER) {
    if (!codes[sys]) continue;
    obsTypes[sys] = [...codes[sys]].sort().flatMap((c) => [`C${c}`, `L${c}`, `D${c}`, `S${c}`]);
  }

  // Approximate position from the phone's first fix.
  const firstFix = fixes.find((x) => x.LatitudeDegrees);
  const xyz = firstFix ? ecef(Number(firstFix.LatitudeDegrees), Number(firstFix.LongitudeDegrees), Number(firstFix.AltitudeMeters) || 0) : [0, 0, 0];

  const t0 = gpsToDate(list[0].week, list[0].tow);
  const now = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  let h = '';
  h += hdr(`${'3.03'.padStart(9)}${''.padEnd(11)}${'OBSERVATION DATA'.padEnd(20)}${'M (MIXED)'}`, 'RINEX VERSION / TYPE');
  h += hdr(`${'gnsslog2rinex'.padEnd(20)}${'CorsMobilityApp'.padEnd(20)}${now.toISOString().slice(0, 19).replace(/[-:T]/g, '').replace(/^(\d{8})(\d{6})$/, '$1 $2')} UTC`, 'PGM / RUN BY / DATE');
  if (header.note) h += hdr(header.note.slice(0, 60), 'COMMENT');
  h += hdr(path.basename(base).slice(0, 60), 'MARKER NAME');
  h += hdr('NON_GEODETIC', 'MARKER TYPE');
  h += hdr(`${'CorsMobility'.padEnd(20)}${'CorsMobility'.padEnd(40)}`, 'OBSERVER / AGENCY');
  h += hdr(`${'0'.padEnd(20)}${(header.hw || 'ANDROID').slice(0, 20).padEnd(20)}${(header.model || '').slice(0, 20)}`, 'REC # / TYPE / VERS');
  h += hdr(`${'0'.padEnd(20)}${'SMARTPHONE'.padEnd(20)}`, 'ANT # / TYPE');
  h += hdr(xyz.map((v) => v.toFixed(4).padStart(14)).join(''), 'APPROX POSITION XYZ');
  h += hdr([0, 0, 0].map((v) => v.toFixed(4).padStart(14)).join(''), 'ANTENNA: DELTA H/E/N');
  for (const sys of Object.keys(obsTypes)) {
    const t = obsTypes[sys];
    for (let i = 0; i < t.length; i += 13) {
      const head = i === 0 ? `${sys}  ${String(t.length).padStart(3)}` : ''.padEnd(6);
      h += hdr(head + t.slice(i, i + 13).map((x) => ` ${x}`).join(''), 'SYS / # / OBS TYPES');
    }
  }
  for (const sys of Object.keys(obsTypes)) {
    for (const c of [...codes[sys]].sort()) h += hdr(`${sys} L${c}  0.00000`, 'SYS / PHASE SHIFT');
  }
  if (glo.size) {
    const entries = [...glo.entries()].sort();
    for (let i = 0; i < entries.length; i += 8) {
      const head = i === 0 ? `${String(entries.length).padStart(3)} ` : ''.padEnd(4);
      h += hdr(head + entries.slice(i, i + 8).map(([s, k]) => `${s} ${String(k).padStart(2)} `).join(''), 'GLONASS SLOT / FRQ #');
    }
  }
  h += hdr(' C1C    0.000 C1P    0.000 C2C    0.000 C2P    0.000', 'GLONASS COD/PHS/BIS');
  h += hdr(
    `${String(t0.getUTCFullYear()).padStart(6)}${String(t0.getUTCMonth() + 1).padStart(6)}${String(t0.getUTCDate()).padStart(6)}` +
      `${String(t0.getUTCHours()).padStart(6)}${String(t0.getUTCMinutes()).padStart(6)}` +
      `${(t0.getUTCSeconds() + (list[0].tow % 1)).toFixed(7).padStart(13)}     GPS`,
    'TIME OF FIRST OBS',
  );
  h += hdr('', 'END OF HEADER');

  const lines = [h];
  let prevDisc = null;
  let nSats = 0;
  let nPhase = 0;
  for (const e of list) {
    const d = gpsToDate(e.week, Math.floor(e.tow));
    const sec = d.getUTCSeconds() + (e.tow - Math.floor(e.tow));
    const clockJump = prevDisc !== null && e.disc !== prevDisc;
    prevDisc = e.disc;
    const sats = [...e.sats.keys()].sort((a, b) => SYS_ORDER.indexOf(a[0]) - SYS_ORDER.indexOf(b[0]) || a.localeCompare(b));
    lines.push(
      `> ${d.getUTCFullYear()} ${p2(d.getUTCMonth() + 1)} ${p2(d.getUTCDate())} ${p2(d.getUTCHours())} ${p2(d.getUTCMinutes())}` +
        `${sec.toFixed(7).padStart(11)}  0${String(sats.length).padStart(3)}\n`,
    );
    for (const sat of sats) {
      const sigs = e.sats.get(sat);
      let row = sat;
      for (const t of obsTypes[sat[0]]) {
        const m = sigs[t.slice(1)];
        if (!m) {
          row += ''.padEnd(16);
          continue;
        }
        const v = t[0] === 'C' ? m.C1 : t[0] === 'L' ? m.L : t[0] === 'D' ? m.D : m.S;
        if (!isFinite(v)) {
          row += ''.padEnd(16);
          continue;
        }
        let lli = ' ';
        if (t[0] === 'L') {
          const l = m.lli | (clockJump ? 1 : 0);
          lli = l ? String(l) : ' ';
          nPhase++;
        }
        const ssi = isFinite(m.S) ? String(Math.max(1, Math.min(9, Math.floor(m.S / 6)))) : ' ';
        row += f14(v) + lli + ssi;
      }
      lines.push(row.trimEnd() + '\n');
      nSats++;
    }
  }
  fs.writeFileSync(out, lines.join(''));

  const fixCsv = ['unix_ms,latitude,longitude,altitude_m,accuracy_m,speed_mps'];
  for (const x of fixes) {
    fixCsv.push([x.UnixTimeMillis, x.LatitudeDegrees, x.LongitudeDegrees, x.AltitudeMeters, x.AccuracyMeters, x.SpeedMps].join(','));
  }
  const fixFile = `${base}_phone_fixes.csv`;
  fs.writeFileSync(fixFile, fixCsv.join('\n') + '\n');

  const dur = (list[list.length - 1].week - list[0].week) * 604800 + (list[list.length - 1].tow - list[0].tow);
  console.log(`RINEX 3.03 written: ${out}`);
  console.log(`  ${list.length} epochs over ${Math.round(dur)} s, ${(nSats / list.length).toFixed(1)} satellites/epoch`);
  console.log(`  systems: ${Object.entries(obsTypes).map(([s, t]) => `${s}(${[...codes[s]].join('/')})`).join(' ')}`);
  console.log(`  carrier-phase observations: ${nPhase} (${((100 * nPhase) / Math.max(1, nSats)).toFixed(0)}% of satellite rows)`);
  console.log(`  phone fixes: ${fixes.length} -> ${fixFile}`);
  if (Object.keys(skipped).length) console.log(`  skipped signals: ${JSON.stringify(skipped)}`);
}

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.error(`Error: ${e.message}`);
    process.exit(1);
  }
}

module.exports = { parse, measurement };
