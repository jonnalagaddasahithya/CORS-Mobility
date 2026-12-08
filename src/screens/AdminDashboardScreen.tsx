// Admin: full access. Overview stats, live fleet map, vehicles, users (roles) and trips.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, RefreshControl, ScrollView, Switch, Text, View } from 'react-native';
import FleetMapView, { MapVehicle } from '../components/FleetMapView';
import { TripRow, TripViewer, VehicleFormInput, VehicleFormModal, VehicleRow, confirmDelete } from '../components/FleetLists';
import { useDeviceLocation } from '../hooks/useDeviceLocation';
import { Btn, Empty, ErrorBox, Header, RoleBadge, TabBar, colors, s, timeAgo , ConnectionPill } from '../components/ui';
import { Api } from '../services/api';
import { AdminStats, Session, Trip, User, Vehicle } from '../types/fleet';

type Tab = 'overview' | 'map' | 'vehicles' | 'users' | 'trips';
const TABS: Array<[Tab, string]> = [
  ['overview', '📊 Overview'],
  ['map', '🗺️ Live map'],
  ['vehicles', '🚲 Vehicles'],
  ['users', '👥 Users'],
  ['trips', '📜 Trips'],
];

export default function AdminDashboardScreen({
  session,
  api,
  onLogout,
  onTrack,
}: {
  session: Session;
  api: Api;
  onLogout: () => void;
  onTrack: (v: Vehicle) => void;
}) {
  const [tab, setTab] = useState<Tab>('overview');
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'' | 'moving' | 'idle' | 'offline'>('');
  const [focus, setFocus] = useState<{ latitude: number; longitude: number; key: number } | null>(null);
  const [editing, setEditing] = useState<Vehicle | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [tripId, setTripId] = useState<string | null>(null);

  const loadVehicles = useCallback(async () => {
    try {
      const r = await api.vehicles();
      setVehicles(r.vehicles);
      setError(null);
    } catch (e: any) {
      setError(e.message);
    }
  }, [api]);

  const loadTab = useCallback(async () => {
    try {
      if (tab === 'overview') setStats(await api.stats());
      if (tab === 'users') setUsers((await api.users()).users);
      if (tab === 'trips') setTrips((await api.trips()).trips);
      setError(null);
    } catch (e: any) {
      setError(e.message);
    }
  }, [api, tab]);

  // Live refresh every 5 s.
  useEffect(() => {
    loadVehicles();
    loadTab();
    const t = setInterval(() => {
      loadVehicles();
      if (tab === 'overview' || tab === 'trips') loadTab();
    }, 5000);
    return () => clearInterval(t);
  }, [loadVehicles, loadTab, tab]);

  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([loadVehicles(), loadTab()]);
    setRefreshing(false);
  };

  const mapVehicles: MapVehicle[] = useMemo(
    () =>
      vehicles
        .filter((v) => v.lastPoint && (!statusFilter || v.status === statusFilter))
        .map((v) => ({
          id: v.vehicleId,
          emoji: v.emoji,
          status: v.status,
          latitude: v.lastPoint!.latitude,
          longitude: v.lastPoint!.longitude,
          title: v.name,
          subtitle: `${v.statusEmoji} ${v.typeLabel} · ${(v.lastPoint!.speedKmh || 0).toFixed(0)} km/h · ${v.ownerName || ''}`,
        })),
    [vehicles, statusFilter],
  );

  const openUsersForForm = async () => {
    try {
      setUsers((await api.users()).users);
    } catch {}
  };

  const { locate, locating } = useDeviceLocation();

  /** Put a vehicle exactly where the admin is standing (e.g. lining vehicles up on a street). */
  const parkHere = async (v: Vehicle) => {
    setError(null);
    const p = await locate();
    if (!p) return setError('No GPS fix yet. Go outdoors and try again.');
    if (p.fixType === 'network') {
      return setError('Only an approximate Wi-Fi/cell position (no satellite fix). Go outdoors and try again to park precisely.');
    }
    try {
      await api.parkVehicle(v.vehicleId, p);
      loadVehicles();
      Alert.alert('Parked', `${v.name} is now at your position (±${p.accuracyMeters ?? '?'} m) and riders can find it.`);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const endRide = (v: Vehicle) => {
    if (!v.currentRideId) return;
    Alert.alert(
      `End ${v.currentRiderName || 'this'} ride?`,
      `${v.name} stays at its last known position and becomes available again.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'End ride',
          style: 'destructive',
          onPress: async () => {
            try {
              await api.endRide(v.currentRideId!);
              loadVehicles();
            } catch (e: any) {
              setError(e.message);
            }
          },
        },
      ],
    );
  };

  const saveVehicle = async (input: VehicleFormInput) => {
    if (editing) await api.updateVehicle(editing.vehicleId, input);
    else await api.createVehicle(input);
    setFormOpen(false);
    loadVehicles();
  };

  const toggleRole = async (u: User) => {
    try {
      await api.updateUser(u.userId, { role: u.role === 'admin' ? 'user' : 'admin' });
      setUsers((await api.users()).users);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const toggleActive = async (u: User, isActive: boolean) => {
    try {
      await api.updateUser(u.userId, { isActive });
      setUsers((await api.users()).users);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const showOnMap = (v: Vehicle) => {
    if (!v.lastPoint) return setError(`${v.name} has not reported a position yet`);
    setTab('map');
    setFocus({ latitude: v.lastPoint.latitude, longitude: v.lastPoint.longitude, key: Date.now() });
  };

  const scroll = (children: React.ReactNode) => (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{ padding: 12, gap: 10 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent} />}
    >
      <ErrorBox message={error} />
      {children}
    </ScrollView>
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Header
        title="CorsMobility Hub"
        subtitle={
          <>
            <Text style={s.sub}>{session.user.name}</Text>
            <RoleBadge role="admin" />
          </>
        }
        right={<View style={s.row}><ConnectionPill host={session.host} compact /><Btn small title="Logout" variant="ghost" onPress={onLogout} /></View>}
      />
      <TabBar tabs={TABS} value={tab} onChange={setTab} />

      {tab === 'overview' &&
        scroll(
          stats ? (
            <>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {[
                  ['Vehicles', stats.vehicles.total, `${stats.vehicles.shared} shared · ${stats.vehicles.online} online`],
                  ['✅ Available', stats.vehicles.available, `${stats.vehicles.maintenance} in maintenance`],
                  ['🏍️ Rides now', stats.rides.active, `${stats.rides.today} today`],
                  ['🟢 Moving', stats.vehicles.moving, ''],
                  ['🟡 Idle', stats.vehicles.idle, ''],
                  ['🔴 Offline', stats.vehicles.offline, ''],
                  ['👥 Users', stats.users.total, `${stats.users.admins} admin`],
                  ['🛣️ Active trips', stats.trips.active, `${stats.trips.today} today`],
                  ['📍 Points today', stats.history.pointsToday, ''],
                  ['📏 Km today', stats.history.distanceKmToday, ''],
                ].map(([label, value, sub]) => (
                  <View key={String(label)} style={[s.card, { width: '48%' }]}>
                    <Text style={s.label}>{label}</Text>
                    <Text style={{ color: colors.text, fontSize: 26, fontWeight: '800' }}>{value}</Text>
                    {sub ? <Text style={s.sub}>{sub}</Text> : null}
                  </View>
                ))}
              </View>
              <Text style={s.h2}>Vehicles by type</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {stats.vehicles.byType.map((t) => (
                  <View key={t.type} style={[s.card, { width: '31%', alignItems: 'center' }]}>
                    <Text style={{ fontSize: 28 }}>{t.emoji}</Text>
                    <Text style={{ color: colors.accent, fontWeight: '800', fontSize: 18 }}>{t.count}</Text>
                    <Text style={s.sub} numberOfLines={1}>
                      {t.label}
                    </Text>
                  </View>
                ))}
              </View>
            </>
          ) : (
            <Empty text="Loading fleet statistics…" />
          ),
        )}

      {tab === 'map' && (
        <View style={{ flex: 1 }}>
          <View style={[s.row, { padding: 8, gap: 6, backgroundColor: colors.panelDark }]}>
            {(['', 'moving', 'idle', 'offline'] as const).map((f) => (
              <Btn
                key={f || 'all'}
                small
                title={f === '' ? 'All' : f === 'moving' ? '🟢 Moving' : f === 'idle' ? '🟡 Idle' : '🔴 Offline'}
                variant={statusFilter === f ? 'active' : 'default'}
                onPress={() => setStatusFilter(f)}
              />
            ))}
          </View>
          <FleetMapView vehicles={mapVehicles} fitKey={`${statusFilter}-${mapVehicles.length > 0}`} focus={focus} />
          <ErrorBox message={error} />
        </View>
      )}

      {tab === 'vehicles' &&
        scroll(
          <>
            <Btn
              title="➕ Add vehicle"
              variant="primary"
              onPress={() => {
                setEditing(null);
                openUsersForForm();
                setFormOpen(true);
              }}
            />
            {vehicles.length === 0 ? (
              <Empty text="No vehicles registered yet." />
            ) : (
              vehicles.map((v) => (
                <VehicleRow key={v.vehicleId} vehicle={v}>
                  <View style={[s.row, { gap: 6, flexWrap: 'wrap' }]}>
                    <Btn small title="🗺️ Map" onPress={() => showOnMap(v)} />
                    {v.currentRideId ? (
                      <Btn small variant="danger" title="🏁 End ride" onPress={() => endRide(v)} />
                    ) : (
                      <>
                        <Btn small title="📡 Track" onPress={() => onTrack(v)} />
                        <Btn small title={locating ? '📡 Locating…' : '📍 Park here'} disabled={locating} onPress={() => parkHere(v)} />
                      </>
                    )}
                    <Btn
                      small
                      title="✏️ Edit"
                      onPress={() => {
                        setEditing(v);
                        openUsersForForm();
                        setFormOpen(true);
                      }}
                    />
                    <Btn
                      small
                      variant="danger"
                      title="🗑️"
                      onPress={() =>
                        confirmDelete(v.name, 'Its last point, location history and trips are deleted too.', async () => {
                          try {
                            await api.deleteVehicle(v.vehicleId);
                            loadVehicles();
                          } catch (e: any) {
                            setError(e.message);
                          }
                        })
                      }
                    />
                  </View>
                </VehicleRow>
              ))
            )}
          </>,
        )}

      {tab === 'users' &&
        scroll(
          users.length === 0 ? (
            <Empty text="Loading users…" />
          ) : (
            users.map((u) => {
              const self = u.userId === session.user.userId;
              return (
                <View key={u.userId} style={s.card}>
                  <View style={[s.row, { justifyContent: 'space-between' }]}>
                    <View style={{ flex: 1 }}>
                      <Text style={s.title}>
                        {u.name}
                        {self ? ' (you)' : ''}
                      </Text>
                      <Text style={s.sub}>{u.email}</Text>
                      <Text style={s.sub}>
                        {u.phone || 'no phone'} · 🚲 {u.vehicleCount ?? 0} · last login {timeAgo(u.lastLoginAt)}
                      </Text>
                    </View>
                    <RoleBadge role={u.role} />
                  </View>
                  {!self && (
                    <View style={[s.row, { justifyContent: 'space-between' }]}>
                      <Btn small title={u.role === 'admin' ? '⬇️ Make user' : '⬆️ Make admin'} onPress={() => toggleRole(u)} />
                      <View style={s.row}>
                        <Text style={s.sub}>{u.isActive ? 'Active' : 'Disabled'}</Text>
                        <Switch value={u.isActive} onValueChange={(val) => toggleActive(u, val)} />
                      </View>
                    </View>
                  )}
                </View>
              );
            })
          ),
        )}

      {tab === 'trips' &&
        scroll(
          trips.length === 0 ? (
            <Empty text="No trips yet. Stream a vehicle from the app to record one." />
          ) : (
            trips.map((t) => (
              <TripRow
                key={t.tripId}
                trip={t}
                onPress={() => setTripId(t.tripId)}
                onDelete={() =>
                  confirmDelete('trip', 'Its recorded location points are deleted too.', async () => {
                    try {
                      await api.deleteTrip(t.tripId);
                      setTrips((await api.trips()).trips);
                    } catch (e: any) {
                      setError(e.message);
                    }
                  })
                }
              />
            ))
          ),
        )}

      <VehicleFormModal
        visible={formOpen}
        initial={editing}
        owners={users}
        defaultOwnerId={session.user.userId}
        onSave={saveVehicle}
        onClose={() => setFormOpen(false)}
      />
      <TripViewer api={api} tripId={tripId} onClose={() => setTripId(null)} />
    </View>
  );
}
