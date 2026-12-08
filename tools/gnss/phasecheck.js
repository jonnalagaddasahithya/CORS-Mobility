#!/usr/bin/env node
// phasecheck.js: how usable is the carrier phase in a raw GNSS log (GnssLogger format)?
// For each satellite signal: epochs tracked, epochs with valid phase, cycle slips/resets, and the
// longest unbroken phase arc. Carrier-phase RTK needs long unbroken arcs on many satellites.
//
// Usage: node tools/gnss/phasecheck.js <gnss_log_*.txt>
'use strict';
const { parse } = require('./gnsslog2rinex');

const SYS = { 1: 'G', 3: 'R', 4: 'J', 5: 'C', 6: 'E' };
const file = process.argv[2];
if (!file) {
  console.error('Usage: node tools/gnss/phasecheck.js <gnss_log_*.txt>');
  process.exit(2);
}
const { raws, fixes } = parse(file);

const epochKeys = [...new Set(raws.map((r) => r.TimeNanos))];
const epochIndex = new Map(epochKeys.map((k, i) => [k, i]));
const sig = new Map();
for (const r of raws) {
  const sys = SYS[Number(r.ConstellationType)];
  if (!sys) continue;
  const id = `${sys}${String(r.Svid).padStart(2, '0')}/${Math.round(Number(r.CarrierFrequencyHz) / 1e6) || '?'}`;
  if (!sig.has(id)) sig.set(id, { tracked: 0, phase: 0, slips: 0, arc: 0, best: 0, last: -2, cn0: [] });
  const s = sig.get(id);
  const e = epochIndex.get(r.TimeNanos);
  const adr = Number(r.AccumulatedDeltaRangeState) || 0;
  s.tracked++;
  s.cn0.push(Number(r.Cn0DbHz));
  const valid = (adr & 1) && Number(r.AccumulatedDeltaRangeMeters) !== 0;
  const slip = (adr & 6) !== 0;
  if (valid) {
    s.phase++;
    if (slip) s.slips++;
    s.arc = !slip && s.last === e - 1 ? s.arc + 1 : 1;
    s.best = Math.max(s.best, s.arc);
    s.last = e;
  }
}

const n = epochKeys.length;
const rows = [...sig.entries()].sort((a, b) => b[1].best - a[1].best);
console.log(`${file}\n${n} epochs (${n} s)\n`);
console.log('signal       tracked  phase  slips  longest-arc  meanC/N0');
for (const [id, s] of rows) {
  const cn0 = s.cn0.reduce((a, b) => a + b, 0) / s.cn0.length;
  console.log(
    `${id.padEnd(12)} ${String(s.tracked).padStart(7)} ${String(s.phase).padStart(6)} ${String(s.slips).padStart(6)} ${String(s.best).padStart(12)}  ${cn0.toFixed(1).padStart(8)}`,
  );
}
const arcs = rows.map(([, s]) => s.best);
const over = (t) => arcs.filter((a) => a >= t).length;
console.log(`\nsatellite signals with an unbroken phase arc >= 30 s: ${over(30)}, >= 60 s: ${over(60)}, >= 120 s: ${over(120)}`);
const totalSlips = rows.reduce((a, [, s]) => a + s.slips, 0);
const totalPhase = rows.reduce((a, [, s]) => a + s.phase, 0);
console.log(`cycle slips/resets: ${totalSlips} in ${totalPhase} phase observations (1 per ${Math.round(totalPhase / Math.max(1, totalSlips))})`);
const acc = fixes.map((f) => Number(f.AccuracyMeters)).filter((x) => x > 0).sort((a, b) => a - b);
const spd = fixes.map((f) => Number(f.SpeedMps)).filter((x) => x >= 0);
if (acc.length) {
  console.log(
    `phone fix accuracy: median ${acc[Math.floor(acc.length / 2)].toFixed(1)} m, p90 ${acc[Math.floor(acc.length * 0.9)].toFixed(1)} m; ` +
      `moving (>0.5 m/s) in ${spd.filter((x) => x > 0.5).length} of ${spd.length} fixes`,
  );
}
