// PhoneGnssService.ts
//
// JS side of the native GnssModule (android/.../gnss/GnssModule.kt).
// Streams GPS_PROVIDER fixes (plus Wi-Fi/cell "network" fixes while the chip has none),
// the live satellite sky, and inertial motion RMS values.
//
// Several screens/hooks can listen at once: the native module is started for the first
// listener and stopped when the last one unsubscribes.

import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import { Buffer } from 'buffer';
import { GnssCapabilities, GnssFix, GnssSky, Unsubscribe } from '../types';

const { GnssModule } = NativeModules;

interface NativeLocation {
  provider?: 'gps' | 'network';
  latitude: number;
  longitude: number;
  altitude: number;
  accuracy: number;
  speed: number;
  speedAccuracy?: number;
  timestamp: number;
  satellitesUsed: number;
  satellitesVisible: number;
  meanCn0?: number;
  dualFrequency: boolean;
  constellations: string[];
  rawMeasurements: boolean;
  isMock: boolean;
}

interface NativeMotion {
  accelRms: number;
  gyroRms: number;
  timestamp: number;
}

export interface PhoneGnssHandlers {
  onFix: (fix: GnssFix, caps: GnssCapabilities) => void;
  onMotion?: (accelRms: number, gyroRms: number, timestamp: number) => void;
  onSky?: (sky: GnssSky) => void;
  onError: (message: string) => void;
}

export function isPhoneGnssAvailable(): boolean {
  return Platform.OS === 'android' && !!GnssModule;
}

let emitter: NativeEventEmitter | null = null;
let listeners = 0;
let hardwareModel: string | undefined;
let startPromise: Promise<unknown> | null = null;

function retainNative(): Promise<unknown> {
  listeners++;
  if (listeners === 1 || !startPromise) {
    const p: Promise<unknown> = GnssModule.start().then((caps: { gnssHardwareModel?: string }) => {
      hardwareModel = caps?.gnssHardwareModel || undefined;
    });
    // Let a later listener retry if this start failed.
    p.catch(() => {
      if (startPromise === p) startPromise = null;
    });
    startPromise = p;
    return p;
  }
  return startPromise;
}

function releaseNative() {
  listeners = Math.max(0, listeners - 1);
  if (listeners === 0) {
    startPromise = null;
    GnssModule.stop();
  }
}

// ---- raw data recorder (GnssLogger format + the CORS RTCM stream), for post-processing tests ----

export interface RawLogStatus {
  recording: boolean;
  path: string;
  rtcmPath: string | null;
  durationSec: number;
  epochs: number;
  fixes: number;
  rtcmBytes: number;
  /** Signals in the latest epoch, and how many of them had a valid carrier phase. */
  lastEpochSignals: number;
  lastEpochWithPhase: number;
  /** Share of all logged signals with a valid carrier phase (0..1). */
  phaseShare: number;
  lastFixAccuracy: number;
  fileBytes: number;
}

let rawLogActive = false;

export async function startRawLog(note = ''): Promise<RawLogStatus> {
  const s = await GnssModule.startRawLog(note);
  rawLogActive = true;
  return s;
}

export async function stopRawLog(): Promise<RawLogStatus | null> {
  rawLogActive = false;
  return GnssModule.stopRawLog();
}

export async function getRawLogStatus(): Promise<RawLogStatus | null> {
  if (!isPhoneGnssAvailable()) return null;
  const s: RawLogStatus | null = await GnssModule.rawLogStatus();
  rawLogActive = !!s?.recording;
  return s;
}

/** Save CORS correction bytes next to the raw log while recording (no-op otherwise). */
export function recordRtcm(bytes: Uint8Array) {
  if (!rawLogActive || !GnssModule) return;
  GnssModule.appendRtcm(Buffer.from(bytes).toString('base64'));
}

export function startPhoneGnss(handlers: PhoneGnssHandlers): Unsubscribe {
  if (!isPhoneGnssAvailable()) {
    handlers.onError('Native GNSS module not available (Android build required)');
    return () => {};
  }
  if (!emitter) emitter = new NativeEventEmitter(GnssModule);

  const locSub = emitter.addListener('GnssLocation', (e) => {
    const l = e as unknown as NativeLocation;
    if (!(l.accuracy > 0)) return;
    const network = l.provider === 'network';
    // Android "accuracy" is the 68 % horizontal radius. For a circular 2-D normal error
    // that radius is ~1.515 sigma, so convert to a per-axis sigma for the filter.
    const sigma = l.accuracy / 1.515;
    handlers.onFix(
      {
        latitude: l.latitude,
        longitude: l.longitude,
        altitude: isFinite(l.altitude) ? l.altitude : undefined,
        sigmaNorth: sigma,
        sigmaEast: sigma,
        speed: !network && l.speed >= 0 ? l.speed : undefined,
        speedAccuracy: l.speedAccuracy && l.speedAccuracy > 0 ? l.speedAccuracy : undefined,
        timestamp: Date.now(),
        fixType: network ? 'network' : 'gnss',
        source: network ? 'network' : 'phone-gnss',
        satellites: l.satellitesUsed,
        satellitesVisible: l.satellitesVisible,
        meanCn0: l.meanCn0 && l.meanCn0 > 0 ? Math.round(l.meanCn0 * 10) / 10 : undefined,
      },
      {
        dualFrequency: l.dualFrequency,
        rawMeasurements: l.rawMeasurements,
        constellations: l.constellations,
        satellitesUsed: l.satellitesUsed,
        satellitesVisible: l.satellitesVisible,
        hardwareModel,
      },
    );
  });

  const skySub = emitter.addListener('GnssSatellites', (e) => {
    handlers.onSky?.(e as unknown as GnssSky);
  });

  const motionSub = emitter.addListener('GnssMotion', (e) => {
    const m = e as unknown as NativeMotion;
    handlers.onMotion?.(m.accelRms, m.gyroRms, m.timestamp);
  });

  const statusSub = emitter.addListener('GnssStatus', (e) => {
    const s = e as unknown as { status: string };
    if (s.status === 'provider-disabled') handlers.onError('GPS was turned off');
  });

  let released = false;
  retainNative().catch((err: Error) => handlers.onError(err.message));

  return () => {
    locSub.remove();
    skySub.remove();
    motionSub.remove();
    statusSub.remove();
    if (!released) {
      released = true;
      releaseNative();
    }
  };
}
