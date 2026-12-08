import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { CorrectedPosition, GnssCapabilities } from '../types';

interface AccuracyBadgeProps {
  position: CorrectedPosition | null;
  capabilities: GnssCapabilities | null;
}

const FIX_LABEL = {
  'rtk-fixed': '⚡ RTK FIXED (CORS)',
  'rtk-float': '🟡 RTK FLOAT (CORS)',
  dgnss: '🟡 DGNSS',
  gnss: '📱 Phone GNSS (no corrections)',
  network: '📶 Wi-Fi/cell estimate (no satellite fix yet)',
} as const;

function formatAccuracy(m: number): string {
  if (m < 0.01) return `± ${(m * 1000).toFixed(0)} mm`;
  if (m < 1) return `± ${(m * 100).toFixed(m < 0.1 ? 1 : 0)} cm`;
  return `± ${m.toFixed(1)} m`;
}

export default function AccuracyBadge({ position, capabilities }: AccuracyBadgeProps) {
  if (!position) {
    return (
      <View style={[styles.badge, styles.warning]}>
        <Text style={styles.label}>Acquiring GNSS fix…</Text>
        <Text style={styles.sourceText}>
          {capabilities ? `${capabilities.satellitesUsed}/${capabilities.satellitesVisible} satellites` : 'Searching satellites'}
        </Text>
      </View>
    );
  }

  const acc = position.accuracyMeters;
  const badgeStyle =
    position.fixType === 'rtk-fixed' || acc <= 0.1
      ? styles.highPrecision
      : acc <= 1.5
      ? styles.mediumPrecision
      : styles.warning;

  const motionText =
    position.motion === 'stationary'
      ? `⏸ Held still · ${position.averagedSamples} fixes averaged`
      : position.motion === 'moving'
      ? '▶ Moving'
      : '… detecting motion';

  const details: string[] = [];
  if (position.satellites) details.push(`${position.satellites} sats`);
  if (position.correctionAgeSec !== undefined) details.push(`corr age ${position.correctionAgeSec.toFixed(1)}s`);
  if (position.source === 'phone-gnss' && capabilities) {
    details.push(capabilities.dualFrequency ? 'L1+L5' : 'L1 only');
  }

  return (
    <View style={[styles.badge, badgeStyle]}>
      <Text style={styles.label}>{formatAccuracy(acc)}</Text>
      <Text style={styles.sourceText}>{FIX_LABEL[position.fixType]}</Text>
      <Text style={styles.detailText}>{motionText}</Text>
      {details.length > 0 && <Text style={styles.detailText}>{details.join(' · ')}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    position: 'absolute',
    top: 16,
    left: 16,
    maxWidth: 210,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 12,
    zIndex: 10,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3,
    shadowRadius: 4,
    elevation: 5,
  },
  highPrecision: { backgroundColor: '#064E3B', borderColor: '#10B981' },
  mediumPrecision: { backgroundColor: '#332600', borderColor: '#F59E0B' },
  warning: { backgroundColor: '#311313', borderColor: '#EF4444' },
  label: { color: '#FFFFFF', fontSize: 16, fontWeight: '800' },
  sourceText: { color: '#CBD5E1', fontSize: 11, fontWeight: '600', marginTop: 2 },
  detailText: { color: '#94A3B8', fontSize: 10, fontWeight: '500', marginTop: 2 },
});
