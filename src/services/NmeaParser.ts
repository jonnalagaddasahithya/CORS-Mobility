// NmeaParser.ts
//
// Parses the NMEA sentences an RTK receiver (u-blox ZED-F9P, Unicore UM980, Septentrio…)
// emits, and builds GGA sentences to send back to an NTRIP caster.
//
//   GGA -> position, fix quality, satellites, HDOP, age of corrections
//   GST -> real 1-sigma latitude/longitude error estimates (enable it on the receiver!)
//   RMC/VTG -> ground speed

import { RTKFix } from '../types';

export function nmeaChecksumOk(sentence: string): boolean {
  const star = sentence.lastIndexOf('*');
  if (sentence[0] !== '$' || star < 0) return false;
  let cs = 0;
  for (let i = 1; i < star; i++) cs ^= sentence.charCodeAt(i);
  return cs === parseInt(sentence.slice(star + 1, star + 3), 16);
}

function withChecksum(body: string): string {
  let cs = 0;
  for (let i = 0; i < body.length; i++) cs ^= body.charCodeAt(i);
  return `$${body}*${cs.toString(16).toUpperCase().padStart(2, '0')}`;
}

function parseCoord(value: string, hemi: string): number {
  const v = parseFloat(value);
  if (isNaN(v)) return NaN;
  const deg = Math.floor(v / 100);
  const dec = deg + (v - deg * 100) / 60;
  return hemi === 'S' || hemi === 'W' ? -dec : dec;
}

/** Nominal 1-sigma (m) when the receiver doesn't output GST. */
const NOMINAL_SIGMA: Record<number, number> = {
  1: 1.5, // autonomous
  2: 0.4, // DGPS / SBAS
  4: 0.01, // RTK fixed
  5: 0.15, // RTK float
  6: 3.0, // dead reckoning
};

export class NmeaState {
  private sigmaLat?: number;
  private sigmaLon?: number;
  private gstTime = '';
  private speed?: number;

  /** Feed one NMEA line. Returns a fix when a GGA completes an epoch. */
  push(line: string): RTKFix | null {
    if (!line.startsWith('$') || !nmeaChecksumOk(line)) return null;
    const body = line.slice(1, line.lastIndexOf('*'));
    const f = body.split(',');
    const type = f[0].slice(2);

    if (type === 'GST') {
      // $xxGST,time,rms,smaj,smin,orient,latErr,lonErr,altErr
      const lat = parseFloat(f[6]);
      const lon = parseFloat(f[7]);
      if (!isNaN(lat) && !isNaN(lon)) {
        this.sigmaLat = lat;
        this.sigmaLon = lon;
        this.gstTime = f[1];
      }
      return null;
    }
    if (type === 'RMC') {
      const knots = parseFloat(f[7]);
      if (!isNaN(knots)) this.speed = knots * 0.514444;
      return null;
    }
    if (type === 'VTG') {
      const kmh = parseFloat(f[7]);
      if (!isNaN(kmh)) this.speed = kmh / 3.6;
      return null;
    }
    if (type !== 'GGA') return null;

    // $xxGGA,time,lat,N,lon,E,quality,sats,hdop,alt,M,geoid,M,age,stationId
    const quality = parseInt(f[6], 10);
    if (!quality) return null;
    const latitude = parseCoord(f[2], f[3]);
    const longitude = parseCoord(f[4], f[5]);
    if (isNaN(latitude) || isNaN(longitude)) return null;

    const hdop = parseFloat(f[8]) || 1;
    const nominal = NOMINAL_SIGMA[quality] ?? 2.0;
    // Prefer GST from the same epoch; otherwise fall back to fix-type nominal * HDOP.
    const gstFresh = this.sigmaLat !== undefined && this.gstTime === f[1];
    const sigmaNorth = gstFresh ? Math.max(this.sigmaLat!, 0.003) : nominal * Math.max(hdop, 0.5);
    const sigmaEast = gstFresh ? Math.max(this.sigmaLon!, 0.003) : nominal * Math.max(hdop, 0.5);
    const age = parseFloat(f[13]);

    return {
      latitude,
      longitude,
      altitude: parseFloat(f[9]) || 0,
      sigmaNorth,
      sigmaEast,
      accuracyMeters: Math.hypot(sigmaNorth, sigmaEast),
      fixQuality: quality,
      satellites: parseInt(f[7], 10) || 0,
      hdop,
      correctionAgeSec: isNaN(age) ? undefined : age,
      speed: this.speed,
      gga: line,
    };
  }
}

/** Builds a GGA sentence from a position (for casters that need the rover location). */
export function buildGGA(lat: number, lng: number, altitude = 0, satellites = 12): string {
  const now = new Date();
  const hh = String(now.getUTCHours()).padStart(2, '0');
  const mm = String(now.getUTCMinutes()).padStart(2, '0');
  const ss = now.getUTCSeconds().toFixed(2).padStart(5, '0');
  const fmt = (v: number, degDigits: number) => {
    const a = Math.abs(v);
    const d = Math.floor(a);
    const m = (a - d) * 60;
    return String(d).padStart(degDigits, '0') + m.toFixed(6).padStart(9, '0');
  };
  const body = [
    'GPGGA',
    `${hh}${mm}${ss}`,
    fmt(lat, 2),
    lat >= 0 ? 'N' : 'S',
    fmt(lng, 3),
    lng >= 0 ? 'E' : 'W',
    '1',
    String(satellites).padStart(2, '0'),
    '1.0',
    altitude.toFixed(3),
    'M',
    '0.0',
    'M',
    '',
    '',
  ].join(',');
  return withChecksum(body);
}
