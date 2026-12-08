// Tracker: streams this phone's precise position for one vehicle to the server.
// The server turns the stream into the vehicle's last point, its location history and trips
// (start point when streaming starts, end point when it stops).
import React, { useEffect, useState, useCallback, useRef } from 'react';
import { View, StyleSheet, Text, TouchableOpacity, AppState } from 'react-native';
import LeafletMapView from '../components/Leafletmapview';
import AccuracyBadge from '../components/AccuracyBadge';
import AlertBanner from '../components/AlertBanner';
import CorsSettingsPanel from '../components/CorsSettingsPanel';
import { usePrecisePosition } from '../hooks/usePrecisePosition';
import { loadSettings, saveSettings, PrecisionSettings } from '../services/SettingsStore';
import { Api } from '../services/api';
import { CorrectedPosition } from '../types';
import { Vehicle } from '../types/fleet';
import { toPositionPayload } from '../services/positionPayload';

interface Props {
  vehicle: Vehicle;
  api: Api;
  onBack: () => void;
}

type SyncState = { ok: boolean; message: string; at: number } | null;

export default function MapScreen({ vehicle, api, onBack }: Props) {
  const [settings, setSettings] = useState<PrecisionSettings | null>(null);
  const [showCors, setShowCors] = useState(false);

  useEffect(() => {
    loadSettings().then(setSettings);
  }, []);

  const precise = usePrecisePosition(settings);
  const positionRef = useRef<CorrectedPosition | null>(null);
  positionRef.current = precise.position;

  const [isStreaming, setIsStreaming] = useState<boolean>(true);
  const [sync, setSync] = useState<SyncState>(null);
  const [tripId, setTripId] = useState<string | null>(null);
  const inFlight = useRef(false);

  const send = useCallback(
    async (streaming: boolean) => {
      const p = positionRef.current;
      if (!p) return;
      // Skip heartbeats while a previous request is still pending, but never skip a stop.
      if (inFlight.current && streaming) return;
      inFlight.current = true;
      try {
        const r = await api.sendLocation({
          vehicleId: vehicle.vehicleId,
          position: toPositionPayload(p),
          isStreaming: streaming,
        });
        setTripId(r.tripId);
        setSync({ ok: true, message: streaming ? 'Live on dashboard' : 'Streaming stopped · trip saved', at: Date.now() });
      } catch (e: any) {
        setSync({ ok: false, message: e.message || 'Server unreachable', at: Date.now() });
      } finally {
        inFlight.current = false;
      }
    },
    [api, vehicle.vehicleId],
  );

  // Push whenever the displayed position changes...
  useEffect(() => {
    if (isStreaming && precise.position) send(true);
  }, [precise.position, isStreaming, send]);

  // ...plus a 3-second heartbeat so the server knows the vehicle is still online.
  useEffect(() => {
    if (!isStreaming) return;
    const interval = setInterval(() => send(true), 3000);
    return () => clearInterval(interval);
  }, [isStreaming, send]);

  // Finish the trip when the app is backgrounded or this screen closes.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'background' || next === 'inactive') {
        send(false);
        setIsStreaming(false);
      }
    });
    return () => subscription.remove();
  }, [send]);

  const leave = useCallback(() => {
    if (isStreaming) send(false);
    onBack();
  }, [isStreaming, send, onBack]);

  const toggleStreaming = useCallback(() => {
    const next = !isStreaming;
    setIsStreaming(next);
    send(next);
  }, [isStreaming, send]);

  const handleSaveSettings = useCallback((s: PrecisionSettings) => {
    setSettings(s);
    saveSettings(s);
    setShowCors(false);
  }, []);

  // Re-render every few seconds so "x s ago" stays fresh.
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 2000);
    return () => clearInterval(t);
  }, []);

  const syncAge = sync ? Math.round((Date.now() - sync.at) / 1000) : null;

  return (
    <View style={styles.container}>
      <LeafletMapView route={[]} position={precise.position} startPosition={precise.startPosition} trail={precise.trail} />

      <AccuracyBadge position={precise.position} capabilities={precise.capabilities} />

      {/* Vehicle being tracked */}
      <View style={styles.vehicleBar}>
        <TouchableOpacity style={styles.backBtn} onPress={leave}>
          <Text style={styles.backText}>← Back</Text>
        </TouchableOpacity>
        <Text style={styles.vehicleEmoji}>{vehicle.emoji}</Text>
        <View style={{ flex: 1 }}>
          <Text style={styles.vehicleName} numberOfLines={1}>
            {vehicle.name}
          </Text>
          <Text style={[styles.syncText, sync && !sync.ok && styles.syncError]} numberOfLines={2}>
            {!isStreaming
              ? '⏸️ Not streaming'
              : !precise.position
                ? '🛰️ Waiting for GNSS fix…'
                : sync
                  ? `${sync.ok ? '🟢' : '🔴'} ${sync.message}${syncAge != null ? ` · ${syncAge}s ago` : ''}`
                  : '⏳ Connecting…'}
            {tripId && isStreaming ? ' · trip recording' : ''}
          </Text>
        </View>
      </View>

      {/* Distance Traveled Overlay */}
      {precise.position && (
        <View style={styles.distanceBadge}>
          <Text style={styles.distanceTitle}>DISTANCE FROM START</Text>
          <Text style={styles.distanceCmText}>{precise.distanceFromStartCm.toLocaleString()} cm</Text>
          <Text style={styles.distanceMetersText}>
            ({(precise.distanceFromStartCm / 100).toFixed(2)} m · path {(precise.pathLengthCm / 100).toFixed(2)} m)
          </Text>

          <TouchableOpacity style={styles.resetButton} onPress={precise.resetStart}>
            <Text style={styles.resetButtonText}>Reset Start Point</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Streaming Controls Bar */}
      <View style={styles.streamingControls}>
        <TouchableOpacity
          style={[styles.streamBtn, isStreaming ? styles.streamBtnActive : styles.streamBtnPaused]}
          onPress={toggleStreaming}
        >
          <Text style={styles.streamBtnText}>{isStreaming ? '⏹️ Stop Streaming' : '▶️ Start Streaming'}</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.serverToggleBtn} onPress={() => setShowCors((v) => !v)}>
          <Text style={styles.serverToggleText}>📡 CORS / RTK</Text>
        </TouchableOpacity>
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

      {!precise.position && (
        <View style={styles.loadingOverlay} pointerEvents="none">
          <Text style={styles.loadingText}>Acquiring GNSS satellite fix…</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  vehicleBar: {
    position: 'absolute',
    top: 12,
    left: 12,
    right: 12,
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(15,23,42,0.94)',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 12,
    padding: 8,
  },
  backBtn: { backgroundColor: '#1E293B', borderRadius: 8, paddingVertical: 6, paddingHorizontal: 10 },
  backText: { color: '#38BDF8', fontWeight: '700', fontSize: 12 },
  vehicleEmoji: { fontSize: 26 },
  vehicleName: { color: '#F8FAFC', fontWeight: '800', fontSize: 14 },
  syncText: { color: '#94A3B8', fontSize: 11, fontWeight: '600' },
  syncError: { color: '#F87171' },
  distanceBadge: {
    position: 'absolute',
    top: 84,
    right: 16,
    backgroundColor: '#0F172A',
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    zIndex: 10,
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 5,
  },
  distanceTitle: {
    color: '#94A3B8',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
    marginBottom: 2,
  },
  distanceCmText: {
    color: '#38BDF8',
    fontSize: 20,
    fontWeight: '800',
  },
  distanceMetersText: {
    color: '#CBD5E1',
    fontSize: 11,
    fontWeight: '500',
    marginTop: 1,
  },
  resetButton: {
    marginTop: 6,
    backgroundColor: '#1E293B',
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: 6,
  },
  resetButtonText: {
    color: '#64748B',
    fontSize: 9,
    fontWeight: '600',
  },
  streamingControls: {
    position: 'absolute',
    bottom: 24,
    left: 16,
    flexDirection: 'row',
    gap: 8,
    zIndex: 10,
  },
  streamBtn: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 8,
    borderWidth: 1,
  },
  streamBtnActive: {
    backgroundColor: '#311313',
    borderColor: '#EF4444',
  },
  streamBtnPaused: {
    backgroundColor: '#064E3B',
    borderColor: '#10B981',
  },
  streamBtnText: {
    color: '#F8FAFC',
    fontSize: 12,
    fontWeight: '700',
  },
  serverToggleBtn: {
    backgroundColor: '#0F172A',
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#334155',
  },
  serverToggleText: {
    color: '#38BDF8',
    fontSize: 12,
    fontWeight: '600',
  },
  loadingOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.15)',
  },
  loadingText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
    backgroundColor: '#2C2C2A',
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 8,
  },
});
