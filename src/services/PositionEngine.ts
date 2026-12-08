// PositionEngine.ts
//
// Turns a noisy stream of GNSS fixes (phone chip or RTK receiver) plus an inertial
// "is the device moving?" signal into a stable position for display.
//
//  * Works in a local East/North tangent plane (metres) around the first fix.
//  * MOVING     -> constant-velocity Kalman filter; measurement noise comes from each fix's
//                  own reported sigma, so an RTK-fixed epoch (2 cm) dominates a phone fix (3 m).
//  * STATIONARY -> zero-velocity update: velocity is pinned to 0, no process noise is added,
//                  and the filter becomes an inverse-variance running average. The displayed
//                  marker is HELD and does not move, no trail points are added, and distance
//                  does not change. The internal estimate keeps refining in the background.
//  * Outliers   -> Mahalanobis innovation gate; repeated rejections re-initialise the filter
//                  (e.g. after leaving a tunnel or switching receivers).
//
// Averaging cannot beat time-correlated errors (multipath, atmosphere), so the reported
// accuracy while stationary has a floor that depends on the fix type.

import { CorrectedPosition, FixType, GnssFix, MotionState, PositionSource } from '../types';

const EARTH_RADIUS = 6378137;
const DEG = Math.PI / 180;

/** chi-square, 2 DOF, 99.9 % */
const INNOVATION_GATE = 13.8;
const MAX_CONSECUTIVE_REJECTS = 5;

/** Lowest believable 1-sigma per axis after long averaging, by fix type (metres). */
const SIGMA_FLOOR: Record<FixType, number> = {
  'rtk-fixed': 0.005,
  'rtk-float': 0.05,
  dgnss: 0.2,
  gnss: 0.5,
  network: 10,
};

/**
 * While held, the marker is only re-anchored when the refined estimate has drifted further than
 * this from it (and > 3 sigma). Phone GNSS wanders 1–3 m with multipath even when averaged, so
 * smaller corrections would show as the marker hopping around a person who is standing still.
 */
const HOLD_REANCHOR_MIN: Record<FixType, number> = {
  'rtk-fixed': 0.015,
  'rtk-float': 0.15,
  dgnss: 0.6,
  gnss: 2.5,
  network: 30,
};

/** Walking/driving manoeuvre noise (m/s² spectral density). */
const PROCESS_ACCEL = 1.5;

/**
 * GNSS Doppler speed below this (m/s) means "not going anywhere". Walking is ~1.2–1.5 m/s; a phone
 * held in the hand while standing reports ~0–0.3 m/s. The Doppler speed is far less noisy than
 * position, so it tells standing from walking even when hand tremor keeps the inertial sensors busy.
 */
const STILL_SPEED = 0.45;
/** Consecutive fixes needed to enter / leave Doppler stillness (hysteresis against one noisy epoch). */
const STILL_ENTER = 2;
const STILL_EXIT = 2;

export interface EngineOptions {
  /** Ignore phone fixes worse than this (m) once we already have a position. */
  maxAcceptAccuracy?: number;
  /** Minimum spacing between trail points, metres. Scaled up with uncertainty. */
  minTrailSpacing?: number;
}

export interface EngineOutput {
  position: CorrectedPosition;
  /** True if the displayed position changed (marker should move). */
  moved: boolean;
  /** True if a new trail point should be appended. */
  addTrailPoint: boolean;
}

export class PositionEngine {
  private originLat = 0;
  private originLng = 0;
  private cosLat = 1;
  private initialised = false;

  // state x = [e, n, ve, vn], covariance P (4x4, row-major)
  private x = [0, 0, 0, 0];
  private P = new Array(16).fill(0);
  private lastTime = 0;
  private rejects = 0;

  private motion: MotionState = 'unknown';
  private stationarySamples = 0;
  private lastSource: PositionSource | null = null;
  private lastFixType: FixType = 'gnss';
  private floor = SIGMA_FLOOR.gnss;

  // what the UI currently shows
  private shownE = 0;
  private shownN = 0;
  private shownSigma = Infinity;
  private lastTrailE = NaN;
  private lastTrailN = NaN;

  // GNSS-speed based movement evidence (for when sensors are absent or in a smooth vehicle)
  private gnssMovingVotes = 0;
  // Doppler stillness with hysteresis (standing with the phone in hand)
  private dopplerStill = false;
  private stillVotes = 0;
  private notStillVotes = 0;
  // Fixes rejected in a row (local metres), so a re-initialisation lands on their consensus
  private rejected: [number, number][] = [];

  constructor(private opts: EngineOptions = {}) {}

  reset(): void {
    this.initialised = false;
    this.rejects = 0;
    this.stationarySamples = 0;
    this.lastTrailE = NaN;
    this.lastTrailN = NaN;
    this.rejected = [];
    this.dopplerStill = false;
    this.stillVotes = 0;
    this.notStillVotes = 0;
    this.gnssMovingVotes = 0;
  }

  /** Motion state from the inertial detector. */
  setMotion(state: MotionState): void {
    if (state === this.motion) return;
    this.motion = state;
    if (state === 'stationary') {
      this.x[2] = 0;
      this.x[3] = 0;
      this.stationarySamples = 0;
    } else if (state === 'moving') {
      // Re-open velocity uncertainty so the filter can follow the user immediately.
      this.P[10] = Math.max(this.P[10], 4);
      this.P[15] = Math.max(this.P[15], 4);
    }
  }

  getMotion(): MotionState {
    return this.motion;
  }

  /** Mark the current shown position as a trail point (used on reset of the start point). */
  markTrailHere(): void {
    this.lastTrailE = this.shownE;
    this.lastTrailN = this.shownN;
  }

  update(fix: GnssFix): EngineOutput | null {
    const maxAcc = this.opts.maxAcceptAccuracy ?? 25;
    const sigma = Math.max(fix.sigmaNorth, fix.sigmaEast);
    if (!isFinite(fix.latitude) || !isFinite(fix.longitude) || !(sigma > 0)) return null;
    if (this.initialised) {
      // Indoors the chip reports "fixes" with 30–200 m error; they are worse than nothing.
      if (fix.fixType === 'gnss' && sigma * 1.515 > maxAcc) return null;
      // A coarse Wi-Fi/cell seed is replaced outright by the first usable satellite fix; once
      // satellites are in use, Wi-Fi/cell estimates are ignored.
      if (this.lastFixType === 'network' && fix.fixType !== 'network') {
        this.initialise(fix);
        return this.emit(fix, true, true);
      }
      if (fix.fixType === 'network' && this.lastFixType !== 'network') return null;
    }

    if (!this.initialised) {
      this.initialise(fix);
      return this.emit(fix, true, true);
    }

    const [mE, mN] = this.toLocal(fix.latitude, fix.longitude);
    const dt = clamp((fix.timestamp - this.lastTime) / 1000, 0.05, 5);
    this.lastTime = fix.timestamp;

    // Source / quality change: widen covariance to the new measurement so the filter
    // accepts the jump between e.g. phone GNSS and an RTK-fixed receiver.
    if (fix.source !== this.lastSource || fix.fixType !== this.lastFixType) {
      this.P[0] = Math.max(this.P[0], fix.sigmaEast ** 2 * 4);
      this.P[5] = Math.max(this.P[5], fix.sigmaNorth ** 2 * 4);
      this.lastSource = fix.source;
      this.lastFixType = fix.fixType;
      this.floor = SIGMA_FLOOR[fix.fixType];
    }

    // GNSS Doppler speed is an independent movement cue (works in a car with low vibration).
    const hasSpeed = fix.speed !== undefined && fix.speed >= 0;
    if (hasSpeed) {
      const speed = fix.speed as number;
      const speedThresh = Math.max(0.6, 3 * (fix.speedAccuracy ?? 0.3));
      this.gnssMovingVotes = speed > speedThresh ? this.gnssMovingVotes + 1 : 0;
      if (speed < STILL_SPEED) {
        this.stillVotes++;
        this.notStillVotes = 0;
        if (this.stillVotes >= STILL_ENTER) this.dopplerStill = true;
      } else {
        this.notStillVotes++;
        this.stillVotes = 0;
        if (this.notStillVotes >= STILL_EXIT) this.dopplerStill = false;
      }
    }
    const sensorsUnknown = this.motion === 'unknown';
    // Standing still if the inertial sensors say so (unless the satellites clearly see motion, e.g.
    // in a smooth car), OR the Doppler speed has stayed near zero (hand tremor keeps the sensors
    // "busy" while the person isn't going anywhere).
    const stationary =
      (this.motion === 'stationary' && this.gnssMovingVotes < 3) ||
      (hasSpeed && this.dopplerStill && this.gnssMovingVotes === 0) ||
      (sensorsUnknown && this.gnssMovingVotes === 0 && (fix.speed ?? 0) < 0.3);

    this.predict(dt, stationary);

    const R = [fix.sigmaEast ** 2, fix.sigmaNorth ** 2];
    const accepted = this.correct(mE, mN, R);
    if (!accepted) {
      this.rejects++;
      this.rejected.push([mE, mN]);
      if (this.rejected.length > MAX_CONSECUTIVE_REJECTS) this.rejected.shift();
      if (this.rejects >= MAX_CONSECUTIVE_REJECTS) {
        // Re-initialise only where the rejected fixes agree with each other (we really are somewhere
        // else, e.g. out of a tunnel). Scattered multipath outliers don't drag the marker away; after
        // twice as many rejects we give in and restart on the latest fix.
        const n = this.rejected.length;
        const cE = this.rejected.reduce((s, p) => s + p[0], 0) / n;
        const cN = this.rejected.reduce((s, p) => s + p[1], 0) / n;
        const spread = Math.max(...this.rejected.map((p) => Math.hypot(p[0] - cE, p[1] - cN)));
        const moving = !stationary;
        if (spread <= 3 * sigma || moving || this.rejects >= 2 * MAX_CONSECUTIVE_REJECTS) {
          const [lat, lng] = moving || spread > 3 * sigma ? [fix.latitude, fix.longitude] : this.toGeo(cE, cN);
          this.initialise({ ...fix, latitude: lat, longitude: lng });
          return this.emit(fix, true, true);
        }
      }
      return null;
    }
    this.rejects = 0;
    this.rejected = [];

    if (stationary) {
      this.x[2] = 0;
      this.x[3] = 0;
      this.stationarySamples++;
      // Floor the covariance: averaging can't remove correlated errors.
      this.P[0] = Math.max(this.P[0], this.floor ** 2);
      this.P[5] = Math.max(this.P[5], this.floor ** 2);
    } else {
      this.stationarySamples = 0;
    }

    const sigmaNow = Math.sqrt(Math.max(this.P[0], this.P[5]));
    let moved = false;
    let addTrail = false;

    if (!stationary) {
      moved = true;
      this.shownE = this.x[0];
      this.shownN = this.x[1];
      const spacing = Math.max(this.opts.minTrailSpacing ?? 0.05, 2 * sigmaNow);
      const dTrail = isNaN(this.lastTrailE)
        ? Infinity
        : Math.hypot(this.shownE - this.lastTrailE, this.shownN - this.lastTrailN);
      if (dTrail >= spacing) {
        addTrail = true;
        this.lastTrailE = this.shownE;
        this.lastTrailN = this.shownN;
      }
    } else {
      // Held. Only correct the marker if the refined estimate shows the held point was
      // statistically wrong (> 3 sigma), e.g. RTK just got fixed while the phone sat still.
      const drift = Math.hypot(this.x[0] - this.shownE, this.x[1] - this.shownN);
      // Wait for ~10 averaged fixes first: an early estimate is as noisy as the point it would replace.
      const settled = this.stationarySamples >= 10 || this.lastFixType === 'rtk-fixed' || this.lastFixType === 'rtk-float';
      if (settled && drift > 3 * Math.max(sigmaNow, this.floor) && drift > HOLD_REANCHOR_MIN[this.lastFixType]) {
        moved = true;
        this.shownE = this.x[0];
        this.shownN = this.x[1];
      }
    }
    this.shownSigma = sigmaNow;
    return this.emit(fix, moved, addTrail);
  }

  // ---------------------------------------------------------------- internals

  private initialise(fix: GnssFix): void {
    this.originLat = fix.latitude;
    this.originLng = fix.longitude;
    this.cosLat = Math.cos(fix.latitude * DEG);
    this.x = [0, 0, 0, 0];
    this.P = new Array(16).fill(0);
    this.P[0] = fix.sigmaEast ** 2;
    this.P[5] = fix.sigmaNorth ** 2;
    this.P[10] = 1;
    this.P[15] = 1;
    this.lastTime = fix.timestamp;
    this.lastSource = fix.source;
    this.lastFixType = fix.fixType;
    this.floor = SIGMA_FLOOR[fix.fixType];
    this.shownE = 0;
    this.shownN = 0;
    this.shownSigma = Math.max(fix.sigmaEast, fix.sigmaNorth);
    this.lastTrailE = 0;
    this.lastTrailN = 0;
    this.rejects = 0;
    this.rejected = [];
    this.stationarySamples = 0;
    this.initialised = true;
  }

  private toLocal(lat: number, lng: number): [number, number] {
    return [
      (lng - this.originLng) * DEG * EARTH_RADIUS * this.cosLat,
      (lat - this.originLat) * DEG * EARTH_RADIUS,
    ];
  }

  private toGeo(e: number, n: number): [number, number] {
    return [
      this.originLat + n / EARTH_RADIUS / DEG,
      this.originLng + e / (EARTH_RADIUS * this.cosLat) / DEG,
    ];
  }

  private predict(dt: number, stationary: boolean): void {
    const P = this.P;
    if (stationary) {
      // Zero-velocity: position is a constant, no process noise.
      this.x[2] = 0;
      this.x[3] = 0;
      return;
    }
    // x = F x, F = [[1,0,dt,0],[0,1,0,dt],[0,0,1,0],[0,0,0,1]]
    this.x[0] += this.x[2] * dt;
    this.x[1] += this.x[3] * dt;
    // P = F P F^T + Q (done per axis; axes are independent in this model)
    for (const [p, v] of [
      [0, 10],
      [5, 15],
    ] as const) {
      const pv = p === 0 ? 2 : 7; // cross term index (p,v)
      const pp = P[p] + 2 * dt * P[pv] + dt * dt * P[v];
      const cross = P[pv] + dt * P[v];
      const q = PROCESS_ACCEL;
      P[p] = pp + (q * dt ** 3) / 3;
      P[pv] = cross + (q * dt ** 2) / 2;
      P[v] = P[v] + q * dt;
      // keep symmetric
      const vp = p === 0 ? 8 : 13;
      P[vp] = P[pv];
    }
  }

  /** Per-axis Kalman correction with a joint 2-DOF innovation gate. */
  private correct(mE: number, mN: number, R: number[]): boolean {
    const P = this.P;
    const yE = mE - this.x[0];
    const yN = mN - this.x[1];
    const sE = P[0] + R[0];
    const sN = P[5] + R[1];
    const d2 = (yE * yE) / sE + (yN * yN) / sN;
    if (d2 > INNOVATION_GATE) return false;

    // East axis: indices p=0, v=10, cross=2/8
    this.axisUpdate(0, 2, 8, 10, 0, 2, yE, sE);
    // North axis: indices p=5, v=15, cross=7/13
    this.axisUpdate(5, 7, 13, 15, 1, 3, yN, sN);
    return true;
  }

  private axisUpdate(
    ip: number,
    ipv: number,
    ivp: number,
    iv: number,
    xp: number,
    xv: number,
    y: number,
    s: number,
  ): void {
    const P = this.P;
    const kp = P[ip] / s;
    const kv = P[ivp] / s;
    this.x[xp] += kp * y;
    this.x[xv] += kv * y;
    const pp = P[ip];
    const pv = P[ipv];
    P[ip] = (1 - kp) * pp;
    P[ipv] = (1 - kp) * pv;
    P[ivp] = P[ipv];
    P[iv] = P[iv] - kv * pv;
  }

  private emit(fix: GnssFix, moved: boolean, addTrailPoint: boolean): EngineOutput {
    const [lat, lng] = this.toGeo(this.shownE, this.shownN);
    const sigma = Math.sqrt(Math.max(this.P[0], this.P[5]));
    return {
      moved,
      addTrailPoint,
      position: {
        latitude: lat,
        longitude: lng,
        rawLatitude: fix.latitude,
        rawLongitude: fix.longitude,
        // 1-sigma per axis -> ~68 % horizontal radius
        accuracyMeters: round4(sigma * 1.515),
        source: fix.source,
        fixType: fix.fixType,
        motion: this.motion,
        averagedSamples: this.stationarySamples,
        altitude: fix.altitude,
        satellites: fix.satellites,
        satellitesVisible: fix.satellitesVisible,
        meanCn0: fix.meanCn0,
        correctionAgeSec: fix.correctionAgeSec,
        timestamp: fix.timestamp,
      },
    };
  }
}

/**
 * Inertial zero-velocity detector with hysteresis.
 * accelRms: linear acceleration RMS over ~1 s (m/s²), gyroRms: angular rate RMS (rad/s).
 */
export class MotionDetector {
  private state: MotionState = 'unknown';
  private quietSince = 0;
  private busyCount = 0;

  constructor(
    private readonly stillAccel = 0.12,
    private readonly stillGyro = 0.06,
    private readonly moveAccel = 0.35,
    private readonly moveGyro = 0.25,
    private readonly settleMs = 1500,
  ) {}

  push(accelRms: number, gyroRms: number, now: number): MotionState {
    const hasGyro = gyroRms >= 0;
    const quiet = accelRms < this.stillAccel && (!hasGyro || gyroRms < this.stillGyro);
    const busy = accelRms > this.moveAccel || (hasGyro && gyroRms > this.moveGyro);

    if (busy) {
      this.busyCount++;
      this.quietSince = 0;
      // two consecutive busy windows (~400 ms) to avoid a single tap flipping state
      if (this.busyCount >= 2) this.state = 'moving';
    } else {
      this.busyCount = 0;
      if (quiet) {
        if (!this.quietSince) this.quietSince = now;
        if (now - this.quietSince >= this.settleMs) this.state = 'stationary';
      } else {
        this.quietSince = 0;
      }
    }
    if (this.state === 'unknown' && !busy && !quiet) this.state = 'moving';
    return this.state;
  }
}

/** Great-circle distance in metres. */
export function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG;
  const dLon = (lon2 - lon1) * DEG;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}
