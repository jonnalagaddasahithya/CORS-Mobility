// Live ride on a shared vehicle: no destination. The phone streams its precise position
// (RTK/CORS when configured, otherwise phone GNSS) on every change; the server stores the path at
// up to 5 cm resolution. "End ride" records the exact end point wherever the rider stops, and that
// spot becomes the vehicle's new parked location.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import LeafletMapView from '../components/Leafletmapview';
import AccuracyBadge from '../components/AccuracyBadge';
import AlertBanner from '../components/AlertBanner';
import CorsSettingsPanel from '../components/CorsSettingsPanel';
import { Btn, ErrorBox, colors, fmtAccuracy, fmtCm, fmtCoordPrecise, fmtDateTime, fmtDuration, s } from '../components/ui';
import { usePrecisePosition } from '../hooks/usePrecisePosition';
import { loadSettings, saveSettings, PrecisionSettings } from '../services/SettingsStore';
import { Api } from '../services/api';
import { CorrectedPosition } from '../types';
import { Ride } from '../types/fleet';
import { toPositionPayload } from '../services/positionPayload';
import GnssSkyPanel from '../components/GnssSkyPanel';

type SyncState = { ok: boolean; message: string; at: number } | null;

const HEARTBEAT_MS = 3000;

const toPayload = toPositionPayload;

export default function RideScreen({ ride: initialRide, api, onDone }: { ride: Ride; api: Api; onDone: () => void }) {
  const [ride, setRide] = useState<Ride>(initialRide);
  const [ended, setEnded] = useState<Ride | null>(null);
  const [settings, setSettings] = useState<PrecisionSettings | null>(null);
  const [showCors, setShowCors] = useState(false);
  const [sync, setSync] = useState<SyncState>(null);
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [foreground, setForeground] = useState(true);

  useEffect(() => {
    loadSettings().then(setSettings);
  }, []);

  const precise = usePrecisePosition(settings);
  const positionRef = useRef<CorrectedPosition | null>(null);
  positionRef.current = precise.position;
  const inFlight = useRef(false);
  const active = !ended;

  const send = useCallback(
    async (streaming: boolean) => {
      const p = positionRef.current;
      if (!p) return;
      if (inFlight.current && streaming) return; // skip a heartbeat while a request is pending
      inFlight.current = true;
      try {
        await api.sendLocation({ vehicleId: ride.vehicleId, position: toPayload(p), isStreaming: streaming });
        setSync({ ok: true, message: streaming ? 'Position saved' : 'Paused', at: Date.now() });
      } catch (e: any) {
        setSync({ ok: false, message: e.message || 'Server unreachable', at: Date.now() });
      } finally {
        inFlight.current = false;
      }
    },
    [api, ride.vehicleId],
  );

  // Every new precise position is sent at once (cm-level path), plus a heartbeat.
  useEffect(() => {
    if (active && foreground && precise.position) send(true);
  }, [precise.position, active, foreground, send]);

  useEffect(() => {
    if (!active || !foreground) return;
    const t = setInterval(() => send(true), HEARTBEAT_MS);
    return () => clearInterval(t);
  }, [active, foreground, send]);

  // Screen off / app in background: tell the server we paused. The ride stays open.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      const fg = next === 'active';
      setForeground(fg);
      if (!fg && active) send(false);
    });
    return () => sub.remove();
  }, [active, send]);

  // Pull the server's measured distance every 10 s.
  const refreshRide = useCallback(async () => {
    try {
      const r = await api.currentRide();
      if (r.ride && r.ride.tripId === ride.tripId) setRide(r.ride);
      else if (!r.ride && !ended) {
        // Ended elsewhere (e.g. by an admin).
        const t = await api.trip(ride.tripId);
        setEnded({ ...t.trip, vehicle: ride.vehicle });
      }
    } catch {}
  }, [api, ride.tripId, ride.vehicle, ended]);

  useEffect(() => {
    if (!active) return;
    const t = setInterval(refreshRide, 10000);
    return () => clearInterval(t);
  }, [active, refreshRide]);

  // Elapsed time ticker.
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const endRide = () => {
    const p = positionRef.current;
    if (!p) {
      setError('Waiting for a GPS fix: the end point must be your exact position. Try again in a moment.');
      return;
    }
    Alert.alert(
      'End ride here?',
      `The vehicle will be parked at your current position (${fmtAccuracy(p.accuracyMeters)}) and becomes available to others.`,
      [
        { text: 'Keep riding', style: 'cancel' },
        {
          text: 'End ride',
          style: 'destructive',
          onPress: async () => {
            setEnding(true);
            setError(null);
            try {
              const latest = positionRef.current || p;
              const r = await api.endRide(ride.tripId, toPayload(latest));
              setEnded(r.ride);
            } catch (e: any) {
              setError(e.message);
            } finally {
              setEnding(false);
            }
          },
        },
      ],
    );
  };

  const handleSaveSettings = useCallback((st: PrecisionSettings) => {
    setSettings(st);
    saveSettings(st);
    setShowCors(false);
  }, []);

  const v = ride.vehicle;
  const pos = precise.position;
  const elapsed = now - new Date(ride.startTime).getTime();
  const rtk = pos && pos.accuracyMeters < 0.1;

  // ---------- ride summary ----------
  if (ended) {
    const duration = ended.endTime ? new Date(ended.endTime).getTime() - new Date(ended.startTime).getTime() : elapsed;
    return (
      <ScrollView style={styles.root} contentContainerStyle={styles.summary}>
        <Text style={styles.summaryEmoji}>🏁</Text>
        <Text style={styles.summaryTitle}>Ride ended</Text>
        <Text style={[s.sub, styles.center]}>
          {v ? `${v.emoji} ${v.name}` : ended.vehicleName} is parked where you stopped and is available to others.
        </Text>
        <View style={s.card}>
          <Row label="Distance" value={fmtCm(ended.distanceCm)} big />
          <Row label="Duration" value={fmtDuration(duration)} />
          <Row label="Points recorded" value={`${ended.pointCount}`} />
          <Row label="Top speed" value={`${ended.maxSpeedKmh.toFixed(1)} km/h`} />
        </View>
        <View style={s.card}>
          <Text style={s.label}>🟢 Start point</Text>
          <Text style={styles.mono}>{fmtCoordPrecise(ended.startPoint)}</Text>
          <Text style={s.sub}>
            {fmtAccuracy(ended.startPoint?.accuracyMeters)} · {ended.startPoint?.fixType || '—'} · {fmtDateTime(ended.startTime)}
          </Text>
          <Text style={[s.label, styles.gapTop]}>🏁 End point (vehicle parked here)</Text>
          <Text style={styles.mono}>{fmtCoordPrecise(ended.endPoint)}</Text>
          <Text style={s.sub}>
            {fmtAccuracy(ended.endPoint?.accuracyMeters)} · {ended.endPoint?.fixType || '—'} · {fmtDateTime(ended.endTime)}
          </Text>
        </View>
        <Btn title="Done" variant="primary" onPress={onDone} />
      </ScrollView>
    );
  }

  // ---------- live ride ----------
  return (
    <View style={styles.root}>
      <LeafletMapView route={[]} position={pos} startPosition={precise.startPosition} trail={precise.trail} />
      <AccuracyBadge position={pos} capabilities={precise.capabilities} />

      <View style={styles.topBar}>
        <Text style={styles.vehicleEmoji}>{v?.emoji || '🚲'}</Text>
        <View style={styles.flex}>
          <Text style={styles.vehicleName} numberOfLines={1}>
            {v?.plateNumber || ride.vehiclePlate ? `${v?.plateNumber || ride.vehiclePlate} · ` : ''}
            {v?.name || ride.vehicleName} · riding {fmtDuration(elapsed)}
          </Text>
          <Text style={[styles.syncText, sync && !sync.ok && styles.syncError]} numberOfLines={2}>
            {!pos
              ? '🛰️ Waiting for GNSS fix…'
              : !foreground
                ? '⏸️ Paused (app in background)'
                : sync
                  ? `${sync.ok ? '🟢' : '🔴'} ${sync.message} · ${Math.round((now - sync.at) / 1000)}s ago`
                  : '⏳ Connecting…'}
          </Text>
        </View>
      </View>

      <View style={styles.panel}>
        <View style={styles.statsRow}>
          <Stat label="RIDE DISTANCE" value={fmtCm(ride.distanceCm)} />
          <Stat label="THIS SESSION" value={fmtCm(precise.pathLengthCm)} />
        </View>
        <Text style={s.label}>📍 Exact position {rtk ? '(centimetre level)' : ''}</Text>
        <Text style={styles.mono}>{pos ? fmtCoordPrecise(pos) : 'waiting for fix…'}</Text>
        <Text style={s.sub}>
          {pos ? `${fmtAccuracy(pos.accuracyMeters)} · ${pos.fixType} · ${pos.source}` : ''}
          {pos && !rtk ? ' · connect CORS / RTK for cm accuracy' : ''}
        </Text>
        <GnssSkyPanel sky={precise.sky} positionSource={pos?.source} accuracyMeters={pos?.accuracyMeters} />
        <ErrorBox message={error} />
        <View style={[s.row, styles.actions]}>
          <TouchableOpacity style={styles.corsBtn} onPress={() => setShowCors((x) => !x)}>
            <Text style={styles.corsText}>📡 CORS / RTK</Text>
          </TouchableOpacity>
          <Btn title="🏁 End ride here" variant="danger" onPress={endRide} loading={ending} style={styles.endBtn} />
        </View>
        <Text style={[s.sub, styles.center]}>Keep the app open while riding: tracking pauses when the screen is off.</Text>
      </View>

      {showCors && settings && (
        <CorsSettingsPanel
          settings={settings}
          ntripStatus={precise.ntripStatus}
          ntripDetail={precise.ntripDetail}
          receiverStatus={precise.receiverStatus}
          receiverDetail={precise.receiverDetail}
          correctionBytes={precise.correctionBytes}
          onSave={handleSaveSettings}
          onClose={() => setShowCors(false)}
        />
      )}
      <AlertBanner message={precise.error} />
    </View>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={styles.statValue}>{value}</Text>
    </View>
  );
}

function Row({ label, value, big }: { label: string; value: string; big?: boolean }) {
  return (
    <View style={[s.row, styles.between]}>
      <Text style={s.sub}>{label}</Text>
      <Text style={[styles.rowValue, big && styles.rowValueBig]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  center: { textAlign: 'center' },
  between: { justifyContent: 'space-between' },
  gapTop: { marginTop: 8 },
  mono: { color: colors.text, fontFamily: 'monospace', fontSize: 14, fontWeight: '700' },
  topBar: {
    position: 'absolute',
    top: 12,
    left: 12,
    right: 12,
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(15,23,42,0.94)',
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: 8,
  },
  vehicleEmoji: { fontSize: 28 },
  vehicleName: { color: colors.text, fontWeight: '800', fontSize: 14 },
  syncText: { color: colors.muted, fontSize: 11, fontWeight: '600' },
  syncError: { color: colors.red },
  panel: {
    position: 'absolute',
    left: 10,
    right: 10,
    bottom: 12,
    zIndex: 20,
    backgroundColor: 'rgba(15,23,42,0.96)',
    borderColor: colors.accent,
    borderWidth: 1,
    borderRadius: 16,
    padding: 12,
    gap: 6,
  },
  statsRow: { flexDirection: 'row', gap: 8 },
  stat: { flex: 1, backgroundColor: colors.panel, borderRadius: 10, padding: 8, alignItems: 'center' },
  statLabel: { color: colors.muted, fontSize: 10, fontWeight: '800', letterSpacing: 0.5 },
  statValue: { color: colors.accent, fontSize: 20, fontWeight: '800' },
  actions: { justifyContent: 'space-between', marginTop: 4 },
  corsBtn: { borderColor: colors.border, borderWidth: 1, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 12 },
  corsText: { color: colors.accent, fontWeight: '700', fontSize: 13 },
  endBtn: { flex: 1, backgroundColor: '#450A0A' },
  summary: { padding: 20, gap: 12, paddingTop: 40 },
  summaryEmoji: { fontSize: 56, textAlign: 'center' },
  summaryTitle: { color: colors.text, fontSize: 24, fontWeight: '800', textAlign: 'center' },
  rowValue: { color: colors.text, fontSize: 15, fontWeight: '700' },
  rowValueBig: { fontSize: 22, color: colors.accent },
});
