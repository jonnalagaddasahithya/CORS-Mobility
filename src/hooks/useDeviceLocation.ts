// One-shot "where am I" for the user's nearby view, using the phone's GNSS module.
//
// Waits for a satellite (GNSS) fix. If the chip has none after GNSS_WAIT_MS (indoors, cold
// start) but Wi-Fi/cell gave an approximate position, that is returned instead, marked
// fixType 'network', so the user can still see nearby vehicles.
import { useCallback, useRef, useState } from 'react';
import { PermissionsAndroid, Platform } from 'react-native';
import { startPhoneGnss } from '../services/PhoneGnssService';
import { Position } from '../types/fleet';
import { GnssFix } from '../types';

const GNSS_WAIT_MS = 12000;
const GIVE_UP_MS = 45000;

function toPosition(fix: GnssFix): Position {
  return {
    latitude: fix.latitude,
    longitude: fix.longitude,
    // Back from per-axis sigma to Android's 68 % horizontal radius (see PhoneGnssService).
    accuracyMeters: Math.round(Math.max(fix.sigmaNorth, fix.sigmaEast) * 1.515 * 100) / 100,
    fixType: fix.fixType,
    gnss: {
      source: fix.source,
      satellitesUsed: fix.satellites,
      satellitesVisible: fix.satellitesVisible,
      meanCn0: fix.meanCn0,
      altitude: fix.altitude,
    },
  };
}

export function useDeviceLocation() {
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Set when the result is only an approximate Wi-Fi/cell position. */
  const [notice, setNotice] = useState<string | null>(null);
  const stopRef = useRef<(() => void) | null>(null);

  const locate = useCallback(async (): Promise<Position | null> => {
    setError(null);
    setNotice(null);
    if (Platform.OS === 'android') {
      const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION);
      if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
        setError('Location permission denied. Tap the map to set your start point instead.');
        return null;
      }
    }
    stopRef.current?.();
    setLocating(true);
    return new Promise<Position | null>((resolve) => {
      let done = false;
      let approx: Position | null = null;
      let stop: (() => void) | null = null;
      const finish = (p: Position | null, err?: string) => {
        if (done) return;
        done = true;
        clearTimeout(waitTimer);
        clearTimeout(giveUpTimer);
        // startPhoneGnss may call onError synchronously, before `stop` is assigned.
        setTimeout(() => stop?.(), 0);
        stopRef.current = null;
        setLocating(false);
        if (err) (p ? setNotice : setError)(err);
        resolve(p);
      };
      const waitTimer = setTimeout(() => {
        if (approx) {
          finish(approx, 'No satellite fix yet (indoors?). Showing your approximate Wi-Fi/cell position. Go outdoors for an exact GNSS position.');
        }
      }, GNSS_WAIT_MS);
      const giveUpTimer = setTimeout(
        () =>
          finish(
            approx,
            approx
              ? 'No satellite fix yet. Showing your approximate Wi-Fi/cell position.'
              : 'No GNSS fix yet. Go outdoors with a clear view of the sky, or tap the map to set your start point.',
          ),
        GIVE_UP_MS,
      );
      stop = startPhoneGnss({
        onFix: (fix) => {
          if (fix.fixType === 'network') {
            approx = toPosition(fix);
            return;
          }
          finish(toPosition(fix));
        },
        onError: (msg) => finish(approx, msg),
      });
      stopRef.current = () => finish(approx);
    });
  }, []);

  return { locate, locating, error, notice };
}
