// Live GNSS data from the phone's satellite chip: satellites in view and used, constellations,
// signal strength (C/N0) per satellite, time to first fix, and where the current position
// comes from (satellites, RTK receiver, or Wi-Fi/cell while there is no satellite fix).
import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { startPhoneGnss } from '../services/PhoneGnssService';
import { GnssSky, SatelliteInfo } from '../types';
import { colors } from './ui';

/** Subscribe to the live satellite sky while the component using it is mounted. */
export function useGnssSky(enabled = true): GnssSky | null {
  const [sky, setSky] = useState<GnssSky | null>(null);
  useEffect(() => {
    if (!enabled) return;
    return startPhoneGnss({ onFix: () => {}, onSky: setSky, onError: () => {} });
  }, [enabled]);
  return sky;
}

const SHORT: Record<string, string> = {
  GPS: 'G',
  GLONASS: 'R',
  Galileo: 'E',
  BeiDou: 'C',
  QZSS: 'J',
  NavIC: 'I',
  SBAS: 'S',
};

function band(f: number): string {
  if (f <= 0) return '';
  if (f > 1500) return 'L1';
  if (f > 1190) return 'E5b';
  return 'L5';
}

function cn0Color(sat: SatelliteInfo): string {
  if (!sat.used) return colors.dim;
  if (sat.cn0 >= 30) return colors.green;
  if (sat.cn0 >= 20) return colors.amber;
  return colors.red;
}

interface Props {
  sky: GnssSky | null;
  /** Where the position on screen currently comes from. */
  positionSource?: string | null;
  accuracyMeters?: number | null;
  /** Start expanded (signal bars visible). */
  expanded?: boolean;
}

export default function GnssSkyPanel({ sky, positionSource, accuracyMeters, expanded = false }: Props) {
  const [open, setOpen] = useState(expanded);

  const sats = sky?.satellites ?? [];
  const used = sats.filter((x) => x.used);
  const strongest = sats.reduce((m, x) => Math.max(m, x.cn0), 0);
  const avgUsed = used.length ? used.reduce((a, x) => a + x.cn0, 0) / used.length : 0;
  const hasFix = !!sky && sky.lastGpsFixAgoMs >= 0 && sky.lastGpsFixAgoMs < 5000;

  const perConst = new Map<string, { inView: number; used: number }>();
  for (const x of sats) {
    const c = perConst.get(x.constellation) || { inView: 0, used: 0 };
    c.inView++;
    if (x.used) c.used++;
    perConst.set(x.constellation, c);
  }

  let headline: string;
  let hint: string | null = null;
  if (!sky) {
    headline = '🛰️ Starting the GNSS receiver…';
  } else if (hasFix) {
    headline = `🛰️ GNSS fix · ${sky.satellitesUsed} of ${sky.satellitesVisible} satellites used · avg ${avgUsed.toFixed(0)} dB-Hz`;
  } else if (sats.length === 0) {
    headline = `🛰️ Searching for satellites… ${Math.round(sky.searchingForMs / 1000)} s`;
    hint = 'No satellites in view. Go outdoors with a clear view of the sky.';
  } else {
    headline = `🛰️ No fix yet · ${sats.length} satellites in view, ${used.length} used · strongest ${strongest.toFixed(0)} dB-Hz`;
    hint =
      strongest < 25
        ? 'Signals are too weak for a fix (indoors or under a roof). Step outside.'
        : 'Signals are fine — the first fix usually takes 10–60 s.';
  }

  const sourceLabel =
    positionSource === 'network'
      ? '📶 Position: approximate (Wi-Fi/cell), not satellites'
      : positionSource === 'rtk-receiver'
        ? '📡 Position: RTK receiver with CORS corrections'
        : positionSource === 'phone-gnss'
          ? '🛰️ Position: phone GNSS satellites'
          : null;

  const bars = [...sats].sort((a, b) => Number(b.used) - Number(a.used) || b.cn0 - a.cn0).slice(0, 28);

  return (
    <TouchableOpacity activeOpacity={0.85} onPress={() => setOpen((o) => !o)} style={styles.box}>
      <Text style={[styles.headline, hasFix ? styles.ok : styles.warn]}>{headline}</Text>
      {sourceLabel && (
        <Text style={styles.line}>
          {sourceLabel}
          {accuracyMeters != null ? ` · ±${accuracyMeters < 1 ? `${Math.round(accuracyMeters * 100)} cm` : `${accuracyMeters.toFixed(1)} m`}` : ''}
        </Text>
      )}
      {hint && <Text style={styles.hint}>{hint}</Text>}
      {sky && (
        <Text style={styles.line}>
          {[...perConst.entries()].map(([c, v]) => `${c} ${v.used}/${v.inView}`).join(' · ') || '—'}
          {sky.dualFrequency ? ' · dual-frequency L1+L5' : ''}
          {sky.ttffMs > 0 ? ` · first fix in ${(sky.ttffMs / 1000).toFixed(1)} s` : ''}
        </Text>
      )}
      {open && bars.length > 0 && (
        <View>
          <View style={styles.bars}>
            {bars.map((x) => (
              <View key={`${x.constellation}-${x.svid}-${x.frequencyMHz}`} style={styles.barCol}>
                <View style={styles.barTrack}>
                  <View
                    style={[
                      styles.bar,
                      { height: `${Math.max(4, Math.min(100, (x.cn0 / 50) * 100))}%`, backgroundColor: cn0Color(x) },
                    ]}
                  />
                </View>
                <Text style={styles.barLabel}>
                  {SHORT[x.constellation] || '?'}
                  {x.svid}
                </Text>
                <Text style={styles.barBand}>{band(x.frequencyMHz)}</Text>
              </View>
            ))}
          </View>
          <Text style={styles.legend}>Bar = signal (C/N0, dB-Hz). Green ≥ 30 used · amber 20–30 · grey = not used</Text>
        </View>
      )}
      <Text style={styles.toggle}>{open ? '▲ hide satellites' : '▼ show satellites'}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  box: {
    backgroundColor: colors.panelDark,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginVertical: 6,
  },
  headline: { fontSize: 13, fontWeight: '700' },
  ok: { color: colors.green },
  warn: { color: colors.amber },
  line: { color: colors.muted, fontSize: 12, marginTop: 3 },
  hint: { color: colors.text, fontSize: 12, marginTop: 3 },
  bars: { flexDirection: 'row', alignItems: 'flex-end', marginTop: 8, flexWrap: 'wrap' },
  barCol: { width: 22, alignItems: 'center', marginBottom: 4 },
  barTrack: { height: 48, width: 10, justifyContent: 'flex-end', backgroundColor: colors.panel, borderRadius: 2 },
  bar: { width: 10, borderRadius: 2 },
  barLabel: { color: colors.muted, fontSize: 8, marginTop: 2 },
  barBand: { color: colors.dim, fontSize: 7 },
  legend: { color: colors.dim, fontSize: 10, marginTop: 4 },
  toggle: { color: colors.accent, fontSize: 11, marginTop: 4, textAlign: 'right' },
});
