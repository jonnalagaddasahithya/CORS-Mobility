// usePrecisePosition.ts
//
// Orchestrates all position inputs:
//
//   CORS caster --NTRIP/RTCM3--> phone --BLE--> RTK receiver --NMEA--> PositionEngine  (cm-level)
//   phone GNSS chip (GPS_PROVIDER) ----------------------------------> PositionEngine  (m-level fallback)
//   accelerometer + gyroscope -> MotionDetector -----------------------> PositionEngine  (hold when still)
//
// The receiver's solution wins whenever it is fresh; the phone chip is the fallback.

import { useCallback, useEffect, useRef, useState } from 'react';
import { PermissionsAndroid, Platform } from 'react-native';
import { CorrectedPosition, FixType, GnssCapabilities, GnssFix, GnssSky, MotionState, RTKFix } from '../types';
import { MotionDetector, PositionEngine, distanceMeters } from '../services/PositionEngine';
import { recordRtcm, startPhoneGnss } from '../services/PhoneGnssService';
import { ReceiverStatus, RTKLink, startRTKStream } from '../services/BluetoothRTKService';
import { NtripHandle, NtripStatus, startNtripCorsStream } from '../services/NtripClientService';
import { buildGGA } from '../services/NmeaParser';
import { PrecisionSettings } from '../services/SettingsStore';

const RTK_FRESH_MS = 2500;
const MAX_TRAIL_POINTS = 5000;

export interface PrecisePositionState {
  position: CorrectedPosition | null;
  startPosition: CorrectedPosition | null;
  trail: CorrectedPosition[];
  distanceFromStartCm: number;
  pathLengthCm: number;
  motion: MotionState;
  capabilities: GnssCapabilities | null;
  /** Live satellites in view (phone GNSS chip), ~1 Hz. */
  sky: GnssSky | null;
  receiverStatus: ReceiverStatus | 'off';
  receiverDetail?: string;
  ntripStatus: NtripStatus | 'off';
  ntripDetail?: string;
  correctionBytes: number;
  error: string | null;
}

const INITIAL: PrecisePositionState = {
  position: null,
  startPosition: null,
  trail: [],
  distanceFromStartCm: 0,
  pathLengthCm: 0,
  motion: 'unknown',
  capabilities: null,
  sky: null,
  receiverStatus: 'off',
  ntripStatus: 'off',
  correctionBytes: 0,
  error: null,
};

function fixTypeFromQuality(q: number): FixType {
  if (q === 4) return 'rtk-fixed';
  if (q === 5) return 'rtk-float';
  if (q === 2) return 'dgnss';
  return 'gnss';
}

async function requestPermissions(needBle: boolean): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const perms: string[] = [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION];
  if (needBle && Number(Platform.Version) >= 31) {
    perms.push(
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
    );
  }
  const res = await PermissionsAndroid.requestMultiple(perms as any);
  return res[PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION] === 'granted';
}

export function usePrecisePosition(settings: PrecisionSettings | null) {
  const [state, setState] = useState<PrecisePositionState>(INITIAL);

  const engine = useRef(new PositionEngine());
  const motionDetector = useRef(new MotionDetector());
  const lastRtkAt = useRef(0);
  const lastPhoneFix = useRef<GnssFix | null>(null);
  const rtkLink = useRef<RTKLink | null>(null);
  const ntrip = useRef<NtripHandle | null>(null);
  const correctionBytes = useRef(0);

  const ingest = useCallback((fix: GnssFix) => {
    const out = engine.current.update(fix);
    if (!out) return;
    setState((prev) => {
      const pos = out.position;
      if (!prev.startPosition) {
        return { ...prev, position: pos, startPosition: pos, trail: [pos], error: null };
      }
      // Held still: keep the same displayed coordinates but refresh accuracy/status.
      const position = out.moved
        ? pos
        : { ...pos, latitude: prev.position!.latitude, longitude: prev.position!.longitude };

      let trail = prev.trail;
      let pathLengthCm = prev.pathLengthCm;
      if (out.addTrailPoint) {
        const last = trail[trail.length - 1];
        pathLengthCm += Math.round(
          distanceMeters(last.latitude, last.longitude, pos.latitude, pos.longitude) * 100,
        );
        trail = [...trail, pos];
        if (trail.length > MAX_TRAIL_POINTS) trail = trail.slice(-MAX_TRAIL_POINTS);
      }
      const distanceFromStartCm = out.moved
        ? Math.round(
            distanceMeters(
              prev.startPosition.latitude,
              prev.startPosition.longitude,
              position.latitude,
              position.longitude,
            ) * 100,
          )
        : prev.distanceFromStartCm;

      return { ...prev, position, trail, pathLengthCm, distanceFromStartCm, error: null };
    });
  }, []);

  // ---- phone GNSS + motion sensors (always on) ----
  useEffect(() => {
    let stop = () => {};
    let cancelled = false;
    requestPermissions(!!settings?.receiverEnabled).then((ok) => {
      if (cancelled) return;
      if (!ok) {
        setState((p) => ({ ...p, error: 'Location permission denied' }));
        return;
      }
      stop = startPhoneGnss({
        onFix: (fix, caps) => {
          if (fix.fixType !== 'network') {
            lastPhoneFix.current = fix;
            setState((p) => (sameCaps(p.capabilities, caps) ? p : { ...p, capabilities: caps }));
          }
          // Without a receiver, tell VRS casters roughly where we are.
          if (Date.now() - lastRtkAt.current > RTK_FRESH_MS) {
            ntrip.current?.setGGA(buildGGA(fix.latitude, fix.longitude, fix.altitude ?? 0, fix.satellites));
            ingest(fix);
          }
        },
        onMotion: (accel, gyro, ts) => {
          const m = motionDetector.current.push(accel, gyro, ts);
          if (m !== engine.current.getMotion()) {
            engine.current.setMotion(m);
            setState((p) => ({ ...p, motion: m }));
          }
        },
        onSky: (sky) => setState((p) => ({ ...p, sky })),
        onError: (message) => setState((p) => ({ ...p, error: message })),
      });
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [ingest, settings?.receiverEnabled]);

  // ---- external RTK receiver ----
  useEffect(() => {
    if (!settings?.receiverEnabled) {
      setState((p) => ({ ...p, receiverStatus: 'off', receiverDetail: undefined }));
      return;
    }
    const link = startRTKStream(
      settings.receiver,
      (fix: RTKFix) => {
        lastRtkAt.current = Date.now();
        ntrip.current?.setGGA(fix.gga);
        ingest({
          latitude: fix.latitude,
          longitude: fix.longitude,
          altitude: fix.altitude,
          sigmaNorth: fix.sigmaNorth,
          sigmaEast: fix.sigmaEast,
          speed: fix.speed,
          timestamp: Date.now(),
          fixType: fixTypeFromQuality(fix.fixQuality),
          source: 'rtk-receiver',
          satellites: fix.satellites,
          hdop: fix.hdop,
          correctionAgeSec: fix.correctionAgeSec,
        });
      },
      (status, detail) => setState((p) => ({ ...p, receiverStatus: status, receiverDetail: detail })),
    );
    rtkLink.current = link;
    return () => {
      link.stop();
      rtkLink.current = null;
    };
  }, [ingest, settings?.receiverEnabled, settings?.receiver]);

  // ---- CORS NTRIP corrections ----
  useEffect(() => {
    const n = settings?.ntrip;
    if (!settings?.corsEnabled || !n?.host || !n.mountpoint) {
      setState((p) => ({ ...p, ntripStatus: 'off', ntripDetail: undefined }));
      return;
    }
    correctionBytes.current = 0;
    const handle = startNtripCorsStream(
      n,
      (bytes) => {
        correctionBytes.current += bytes.length;
        rtkLink.current?.writeCorrections(bytes);
        recordRtcm(bytes); // saved next to the raw GNSS log while recording
      },
      (status, detail) => setState((p) => ({ ...p, ntripStatus: status, ntripDetail: detail })),
    );
    const last = lastPhoneFix.current;
    if (last) handle.setGGA(buildGGA(last.latitude, last.longitude, last.altitude ?? 0, last.satellites));
    ntrip.current = handle;
    const t = setInterval(
      () => setState((p) => (p.correctionBytes === correctionBytes.current ? p : { ...p, correctionBytes: correctionBytes.current })),
      2000,
    );
    return () => {
      clearInterval(t);
      handle.stop();
      ntrip.current = null;
    };
  }, [settings?.corsEnabled, settings?.ntrip]);

  const resetStart = useCallback(() => {
    engine.current.markTrailHere();
    setState((p) =>
      p.position
        ? { ...p, startPosition: p.position, trail: [p.position], distanceFromStartCm: 0, pathLengthCm: 0 }
        : p,
    );
  }, []);

  return { ...state, resetStart };
}

function sameCaps(a: GnssCapabilities | null, b: GnssCapabilities): boolean {
  return (
    !!a &&
    a.dualFrequency === b.dualFrequency &&
    a.rawMeasurements === b.rawMeasurements &&
    a.satellitesUsed === b.satellitesUsed &&
    a.constellations.join() === b.constellations.join()
  );
}
