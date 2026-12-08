// Live tracking of the logged-in user's phone while the app is open.
//
// GNSS fixes from the phone (Wi-Fi/cell estimate until the first satellite fix) go through the
// same Kalman filter + motion detector as rides, so a person standing still doesn't scatter points.
// Every change of position is sent to the server (POST /api/me/location), plus a heartbeat, and the
// admin web map shows the user moving. When the app goes to the background or the user logs out,
// one last packet marks them offline.
import { useEffect, useRef, useState } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { Api } from '../services/api';
import { startPhoneGnss } from '../services/PhoneGnssService';
import { MotionDetector, PositionEngine } from '../services/PositionEngine';
import { toPositionPayload } from '../services/positionPayload';
import { CorrectedPosition } from '../types';

const HEARTBEAT_MS = 5000;
const MIN_SEND_INTERVAL_MS = 1000;

export interface LiveTrackingState {
  status: 'off' | 'starting' | 'searching' | 'live' | 'paused' | 'error';
  position: CorrectedPosition | null;
  lastSentAt: number | null;
  error: string | null;
}

export function useLiveTracking(api: Api | null): LiveTrackingState {
  const [state, setState] = useState<LiveTrackingState>({ status: 'off', position: null, lastSentAt: null, error: null });
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const posRef = useRef<CorrectedPosition | null>(null);
  // One filter per login, kept across app switches: re-creating it on every return to the app
  // re-seeded the position from a rough Wi-Fi/cell estimate each time.
  const filterRef = useRef<{ api: Api; engine: PositionEngine; motion: MotionDetector } | null>(null);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setForeground(s === 'active'));
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!api) {
      filterRef.current = null;
      posRef.current = null;
      setState({ status: 'off', position: null, lastSentAt: null, error: null });
      return;
    }
    if (!foreground) {
      setState((p) => ({ ...p, status: 'paused' }));
      return;
    }

    let cancelled = false;
    let stopGnss: () => void = () => {};
    let inFlight = false;
    let lastSent = 0;
    if (!filterRef.current || filterRef.current.api !== api) {
      filterRef.current = { api, engine: new PositionEngine(), motion: new MotionDetector() };
      posRef.current = null;
    }
    const { engine, motion } = filterRef.current;

    const send = async (force = false) => {
      const p = posRef.current;
      if (!p || cancelled) return;
      const now = Date.now();
      if (!force && (inFlight || now - lastSent < MIN_SEND_INTERVAL_MS)) return;
      inFlight = true;
      lastSent = now;
      try {
        await api.sendMyLocation(toPositionPayload(p), true);
        if (!cancelled) setState((s) => ({ ...s, status: 'live', lastSentAt: Date.now(), error: null }));
      } catch (e: any) {
        if (!cancelled) setState((s) => ({ ...s, error: e.message || 'Server unreachable' }));
      } finally {
        inFlight = false;
      }
    };

    setState((s) => ({ ...s, status: 'starting', error: null }));
    (async () => {
      if (Platform.OS === 'android') {
        const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION);
        if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
          if (!cancelled) setState((s) => ({ ...s, status: 'error', error: 'Location permission denied: live tracking is off.' }));
          return;
        }
      }
      if (cancelled) return;
      setState((s) => ({ ...s, status: 'searching' }));
      stopGnss = startPhoneGnss({
        onFix: (fix) => {
          const out = engine.update(fix);
          if (!out) return;
          const changed = out.moved || !posRef.current;
          posRef.current = out.moved || !posRef.current ? out.position : { ...posRef.current, accuracyMeters: out.position.accuracyMeters };
          if (!cancelled) setState((s) => ({ ...s, position: posRef.current }));
          if (changed) send();
        },
        onMotion: (a, g, ts) => {
          const m = motion.push(a, g, ts);
          if (m !== engine.getMotion()) engine.setMotion(m);
        },
        onError: (msg) => {
          if (!cancelled) setState((s) => ({ ...s, error: msg }));
        },
      });
    })();

    const heartbeat = setInterval(() => send(true), HEARTBEAT_MS);

    return () => {
      cancelled = true;
      clearInterval(heartbeat);
      stopGnss();
      // Going to the background or logging out: mark this user offline at the last position.
      const p = posRef.current;
      if (p) api.sendMyLocation(toPositionPayload(p), false).catch(() => {});
    };
  }, [api, foreground]);

  return state;
}
