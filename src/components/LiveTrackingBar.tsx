// Thin bar at the top of every screen: tells the user their live location is being shared with
// the fleet admin, and whether the last update reached the server.
import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { LiveTrackingState } from '../hooks/useLiveTracking';
import { colors } from './ui';

function fmtAcc(m: number): string {
  return m < 1 ? `±${Math.round(m * 100)} cm` : `±${m.toFixed(1)} m`;
}

export default function LiveTrackingBar({ live }: { live: LiveTrackingState }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  if (live.status === 'off') return null;
  const p = live.position;
  const ago = live.lastSentAt ? Math.round((now - live.lastSentAt) / 1000) : null;
  const stale = ago === null || ago > 12;

  let text: string;
  if (live.status === 'error') text = `📡 Live tracking off · ${live.error}`;
  else if (!p) text = '📡 Live tracking · getting your position…';
  else
    text =
      `📡 Live · ${p.fixType === 'network' ? 'approx. Wi-Fi/cell' : 'GNSS'} ${fmtAcc(p.accuracyMeters)}` +
      (ago !== null ? ` · sent ${ago}s ago` : ' · connecting…') +
      (live.error && stale ? ` · ⚠️ ${live.error}` : '');

  return (
    <View style={[styles.bar, live.status === 'error' || (p && stale) ? styles.warn : styles.ok]}>
      <Text style={styles.text} numberOfLines={1}>
        {text}
      </Text>
      <Text style={styles.note} numberOfLines={1}>
        Your location is shared with the fleet admin while the app is open.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { paddingHorizontal: 12, paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: colors.border },
  ok: { backgroundColor: '#0B2A1F' },
  warn: { backgroundColor: '#3A2A0A' },
  text: { color: colors.text, fontSize: 12, fontWeight: '600' },
  note: { color: colors.muted, fontSize: 10 },
});
