// User home (riders): see the available bikes near you, walk to one, type the number written on
// it and start the ride. "My rides" lists every ride with its start and end points.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import FleetMapView, { MapVehicle } from '../components/FleetMapView';
import { TripRow, TripViewer, VehicleRow } from '../components/FleetLists';
import {
  Btn,
  ConnectionPill,
  Empty,
  ErrorBox,
  Field,
  Header,
  RoleBadge,
  TabBar,
  colors,
  directionTo,
  fmtAccuracy,
  fmtMeters,
  s,
} from '../components/ui';
import { useDeviceLocation } from '../hooks/useDeviceLocation';
import { Api } from '../services/api';
import { LatLng, Position, Ride, Session, Trip, Vehicle } from '../types/fleet';

type Tab = 'ride' | 'trips';
const TABS: Array<[Tab, string]> = [
  ['ride', '🚲 Ride'],
  ['trips', '📜 My rides'],
];
/** Available bikes are shown within this distance, nearest first. */
const SEARCH_RADIUS_KM = 2;

/** Google Maps walking directions to a vehicle. */
function walkTo(p: LatLng) {
  Linking.openURL(
    `https://www.google.com/maps/dir/?api=1&destination=${p.latitude},${p.longitude}&travelmode=walking`,
  ).catch(() => {});
}

export default function UserHomeScreen({
  session,
  api,
  onLogout,
  onRide,
}: {
  session: Session;
  api: Api;
  onLogout: () => void;
  onRide: (ride: Ride) => void;
}) {
  const [tab, setTab] = useState<Tab>('ride');
  const [error, setError] = useState<string | null>(null);

  const [me, setMe] = useState<Position | null>(null);
  const [nearby, setNearby] = useState<Vehicle[]>([]);
  const [pickupRadius, setPickupRadius] = useState(50);
  const [focus, setFocus] = useState<(LatLng & { key: number }) | null>(null);
  const [fitKey, setFitKey] = useState(0);
  const [bikeNumber, setBikeNumber] = useState('');
  const [starting, setStarting] = useState(false);
  const { locate, locating, error: locError, notice: locNotice } = useDeviceLocation();

  const [trips, setTrips] = useState<Trip[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [tripId, setTripId] = useState<string | null>(null);

  const loadNearby = useCallback(async () => {
    if (!me) return setNearby([]);
    try {
      const r = await api.nearby(me.latitude, me.longitude, SEARCH_RADIUS_KM, { rideable: true });
      setNearby(r.vehicles);
      setPickupRadius(r.pickupRadiusMeters || 50);
    } catch (e: any) {
      setError(e.message);
    }
  }, [api, me]);

  const loadRides = useCallback(async () => {
    try {
      const r = await api.rides();
      setTrips(r.rides);
    } catch (e: any) {
      setError(e.message);
    }
  }, [api]);

  useEffect(() => {
    loadRides();
  }, [loadRides]);

  const refreshMyLocation = useCallback(async () => {
    const p = await locate();
    if (p) setMe(p);
    return p;
  }, [locate]);

  // Locate once when the screen opens, so nearby bikes show straight away.
  const located = useRef(false);
  useEffect(() => {
    if (located.current) return;
    located.current = true;
    refreshMyLocation();
  }, [refreshMyLocation]);

  // Bikes refresh every 5 s while the tab is open (others take and drop bikes).
  useEffect(() => {
    if (tab !== 'ride') return;
    loadNearby();
    const t = setInterval(loadNearby, 5000);
    return () => clearInterval(t);
  }, [tab, loadNearby]);

  useEffect(() => {
    setFitKey((k) => k + 1);
  }, [me]);

  const mapVehicles: MapVehicle[] = useMemo(
    () =>
      nearby
        .filter((v) => v.lastPoint)
        .map((v) => ({
          id: v.vehicleId,
          emoji: v.emoji,
          status: v.status,
          latitude: v.lastPoint!.latitude,
          longitude: v.lastPoint!.longitude,
          title: v.plateNumber ? `${v.plateNumber} · ${v.name}` : v.name,
          subtitle: `${v.typeLabel}${v.distanceMeters != null ? ` · ${fmtMeters(v.distanceMeters)} away` : ''}`,
          mine: false,
        })),
    [nearby],
  );

  /** Start the ride on the bike whose number the rider typed (fresh GPS fix proves they're at it). */
  const startRide = async () => {
    const number = bikeNumber.trim();
    if (!number) return setError('Type the bike number written on the bike.');
    setStarting(true);
    setError(null);
    try {
      const p = await refreshMyLocation();
      if (!p) throw new Error('Could not get your position. Go outdoors and try again.');
      const r = await api.startRide(number, p);
      setBikeNumber('');
      onRide(r.ride);
    } catch (e: any) {
      setError(e.message);
      loadNearby();
    } finally {
      setStarting(false);
    }
  };

  const refresh = async () => {
    setRefreshing(true);
    await loadRides();
    setRefreshing(false);
  };

  const nearest = nearby[0] || null;

  return (
    <View style={styles.root}>
      <Header
        title="CorsMobility Hub"
        subtitle={
          <>
            <Text style={s.sub}>{session.user.name}</Text>
            <RoleBadge role="user" />
          </>
        }
        right={
          <View style={s.row}>
            <ConnectionPill host={session.host} compact />
            <Btn small title="Logout" variant="ghost" onPress={onLogout} />
          </View>
        }
      />
      <TabBar tabs={TABS} value={tab} onChange={setTab} />

      {tab === 'ride' && (
        <View style={styles.flex}>
          <View style={styles.controls}>
            <Text style={s.title}>Start a ride</Text>
            <Text style={s.sub}>
              Walk to any available bike, type the number written on it and tap Start ride. End the ride
              wherever you leave the bike.
            </Text>
            <View style={[s.row, styles.startRow]}>
              <View style={styles.flex}>
                <Field
                  label="Bike number"
                  value={bikeNumber}
                  onChangeText={setBikeNumber}
                  placeholder="e.g. AP03 EV 1234"
                  autoCapitalize="characters"
                  returnKeyType="go"
                  onSubmitEditing={startRide}
                />
              </View>
              <Btn variant="primary" title="▶ Start ride" loading={starting} disabled={starting} onPress={startRide} />
            </View>
            <Text style={s.sub}>
              📍 You: {me ? fmtAccuracy(me.accuracyMeters) : 'locating…'}
              {me?.fixType === 'network' ? ' (approx. Wi-Fi/cell: go outdoors)' : ''}
              {'  '}
              <Text style={styles.link} onPress={refreshMyLocation}>
                {locating ? 'Locating…' : 'Update'}
              </Text>
            </Text>
            {locNotice && <Text style={[s.sub, { color: colors.amber }]}>{locNotice}</Text>}
            <ErrorBox message={error || locError} />
          </View>

          <View style={styles.flex}>
            <FleetMapView vehicles={mapVehicles} me={me} radiusMeters={null} fitKey={fitKey} focus={focus} />
          </View>

          <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
            {!me ? (
              <Empty text="Finding your location…" />
            ) : nearby.length === 0 ? (
              <Empty text={`No available bikes within ${SEARCH_RADIUS_KM} km.`} />
            ) : (
              <>
                <Text style={styles.listLabel}>
                  AVAILABLE BIKES NEAR YOU · start within {pickupRadius} m of the bike
                </Text>
                {nearby.map((v) => (
                  <VehicleRow
                    key={v.vehicleId}
                    vehicle={v}
                    extra={`${fmtMeters(v.distanceMeters)}${
                      v === nearest && v.lastPoint ? ` ${directionTo(me, v.lastPoint)}` : ''
                    } away`}
                    onPress={() => {
                      if (v.plateNumber) setBikeNumber(v.plateNumber);
                      if (v.lastPoint) setFocus({ latitude: v.lastPoint.latitude, longitude: v.lastPoint.longitude, key: Date.now() });
                    }}
                  >
                    {v.lastPoint && (
                      <View style={[s.row, styles.wrap]}>
                        <Btn small title="🚶 Walk there" onPress={() => walkTo(v.lastPoint!)} />
                      </View>
                    )}
                  </VehicleRow>
                ))}
              </>
            )}
          </ScrollView>
        </View>
      )}

      {tab === 'trips' && (
        <ScrollView
          style={styles.flex}
          contentContainerStyle={styles.scrollContent}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent} />}
        >
          <ErrorBox message={error} />
          {trips.length === 0 ? (
            <Empty text="No rides yet. Each ride is saved here with its start and end points." />
          ) : (
            trips.map((t) => <TripRow key={t.tripId} trip={t} onPress={() => setTripId(t.tripId)} />)
          )}
        </ScrollView>
      )}

      <TripViewer api={api} tripId={tripId} onClose={() => setTripId(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  wrap: { gap: 6, flexWrap: 'wrap' },
  controls: { padding: 10, gap: 6, backgroundColor: colors.panelDark },
  startRow: { alignItems: 'flex-end', gap: 8 },
  link: { color: colors.accent, fontWeight: '700' },
  scrollContent: { padding: 12, gap: 10 },
  list: { maxHeight: 260 },
  listContent: { padding: 8, gap: 6 },
  listLabel: { color: colors.accent, fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
});
