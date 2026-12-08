import { MotionDetector, PositionEngine, distanceMeters } from '../src/services/PositionEngine';
import { GnssFix } from '../src/types';

// deterministic pseudo-random normal
function rng(seed: number) {
  let s = seed;
  const uni = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  return () => Math.sqrt(-2 * Math.log(uni())) * Math.cos(2 * Math.PI * uni());
}

const LAT0 = 13.7168;
const LNG0 = 79.5909;
const M_PER_DEG = 111320;

function fix(eM: number, nM: number, sigma: number, t: number, extra: Partial<GnssFix> = {}): GnssFix {
  return {
    latitude: LAT0 + nM / M_PER_DEG,
    longitude: LNG0 + eM / (M_PER_DEG * Math.cos((LAT0 * Math.PI) / 180)),
    sigmaNorth: sigma,
    sigmaEast: sigma,
    timestamp: t,
    fixType: 'gnss',
    source: 'phone-gnss',
    ...extra,
  };
}

describe('PositionEngine', () => {
  it('holds the marker perfectly still while the device is stationary', () => {
    const eng = new PositionEngine();
    const n = rng(1);
    eng.update(fix(0, 0, 2, 0));
    eng.setMotion('stationary');
    const first = eng.update(fix(n() * 2, n() * 2, 2, 1000))!;
    for (let i = 2; i < 120; i++) {
      const out = eng.update(fix(n() * 2, n() * 2, 2, i * 1000));
      if (out) {
        expect(out.addTrailPoint).toBe(false);
        expect(out.moved).toBe(false);
        expect(out.position.latitude).toBe(first.position.latitude);
      }
    }
  });

  it('follows the user when moving', () => {
    const eng = new PositionEngine();
    const n = rng(2);
    eng.update(fix(0, 0, 0.02, 0, { fixType: 'rtk-fixed', source: 'rtk-receiver' }));
    eng.setMotion('moving');
    let last;
    for (let i = 1; i <= 30; i++) {
      // walk east at 1.2 m/s with 2 cm RTK noise
      last = eng.update(
        fix(1.2 * i + n() * 0.02, n() * 0.02, 0.02, i * 1000, { fixType: 'rtk-fixed', source: 'rtk-receiver' }),
      );
    }
    const d = distanceMeters(LAT0, LNG0, last!.position.latitude, last!.position.longitude);
    expect(Math.abs(d - 36)).toBeLessThan(0.15);
    expect(last!.position.accuracyMeters).toBeLessThan(0.05);
  });

  it('snaps to an RTK fix that arrives while stationary on phone GNSS', () => {
    const eng = new PositionEngine();
    eng.update(fix(3, 3, 2, 0));
    eng.setMotion('stationary');
    let out;
    for (let i = 1; i < 6; i++) {
      out = eng.update(fix(0, 0, 0.01, i * 1000, { fixType: 'rtk-fixed', source: 'rtk-receiver' }));
    }
    const d = distanceMeters(LAT0, LNG0, out!.position.latitude, out!.position.longitude);
    expect(d).toBeLessThan(0.05);
  });

  it('holds still when standing with the phone in hand (sensors busy, Doppler ~0)', () => {
    const eng = new PositionEngine();
    const n = rng(3);
    eng.update(fix(0, 0, 3, 0));
    eng.setMotion('moving'); // hand tremor keeps the inertial detector out of "stationary"
    let jumps = 0;
    let lateJump = 0;
    let prev: { latitude: number; longitude: number } | null = null;
    for (let i = 1; i < 120; i++) {
      const out = eng.update(fix(n() * 3, n() * 3, 3, i * 1000, { speed: Math.abs(n()) * 0.15, speedAccuracy: 0.3 }));
      if (!out) continue;
      if (prev) {
        const d = distanceMeters(prev.latitude, prev.longitude, out.position.latitude, out.position.longitude);
        if (d > 0.01) jumps++;
        if (i > 20) lateJump = Math.max(lateJump, d);
      }
      prev = out.position;
    }
    // Phone GNSS wanders ±3 m; the held marker must not follow it. The start point may be
    // corrected once (first fix + one settle correction), then it stays put.
    expect(jumps).toBeLessThanOrEqual(2);
    expect(lateJump).toBeLessThan(0.01);
  });

  it('still follows a walk with the phone in hand (Doppler ~1.3 m/s)', () => {
    const eng = new PositionEngine();
    const n = rng(4);
    eng.update(fix(0, 0, 3, 0, { speed: 0.1 }));
    eng.setMotion('moving');
    let last;
    for (let i = 1; i <= 60; i++) {
      last = eng.update(fix(1.3 * i + n() * 2, n() * 2, 2, i * 1000, { speed: 1.3 + n() * 0.1, speedAccuracy: 0.3 }));
    }
    const d = distanceMeters(LAT0, LNG0, last!.position.latitude, last!.position.longitude);
    expect(Math.abs(d - 78)).toBeLessThan(4);
  });

  it('does not jump to scattered multipath fixes while standing', () => {
    const eng = new PositionEngine();
    const n = rng(5);
    eng.update(fix(0, 0, 1, 0, { speed: 0 }));
    eng.setMotion('stationary');
    for (let i = 1; i < 30; i++) eng.update(fix(n(), n(), 1, i * 1000, { speed: 0.05 }));
    // 6 wild fixes in different directions (reflections off buildings)
    let out = null;
    for (let k = 0; k < 6; k++) {
      const a = (k * Math.PI) / 3;
      out = eng.update(fix(25 * Math.cos(a), 25 * Math.sin(a), 1, (30 + k) * 1000, { speed: 0.05 })) || out;
    }
    if (out) expect(distanceMeters(LAT0, LNG0, out.position.latitude, out.position.longitude)).toBeLessThan(2);
  });

  it('keeps the Wi-Fi seed rather than jumping to a 140 m indoor satellite fix', () => {
    const eng = new PositionEngine();
    eng.update(fix(0, 0, 100 / 1.515, 0, { fixType: 'network', source: 'network' }));
    expect(eng.update(fix(30, 0, 140 / 1.515, 1000))).toBeNull();
    const good = eng.update(fix(5, 0, 4 / 1.515, 2000))!;
    expect(good.position.fixType).toBe('gnss');
    expect(distanceMeters(LAT0, LNG0, good.position.latitude, good.position.longitude)).toBeCloseTo(5, 0);
  });

  it('rejects a single wild outlier', () => {
    const eng = new PositionEngine();
    eng.update(fix(0, 0, 0.02, 0, { fixType: 'rtk-fixed', source: 'rtk-receiver' }));
    eng.setMotion('moving');
    eng.update(fix(0, 0, 0.02, 1000, { fixType: 'rtk-fixed', source: 'rtk-receiver' }));
    expect(eng.update(fix(15, 0, 0.02, 2000, { fixType: 'rtk-fixed', source: 'rtk-receiver' }))).toBeNull();
  });
});

describe('MotionDetector', () => {
  it('goes stationary after a quiet period and moving on vibration', () => {
    const md = new MotionDetector();
    let s = md.push(0.03, 0.01, 0);
    for (let t = 200; t <= 2000; t += 200) s = md.push(0.03, 0.01, t);
    expect(s).toBe('stationary');
    md.push(0.8, 0.3, 2200);
    expect(md.push(0.8, 0.3, 2400)).toBe('moving');
  });
});
