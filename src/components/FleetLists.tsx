// Shared list rows, vehicle form and trip viewer used by the admin and user screens.
import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Modal, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import FleetMapView from './FleetMapView';
import {
  AvailabilityChip,
  Btn,
  CheckRow,
  ErrorBox,
  Field,
  StatusChip,
  VehicleTypePicker,
  colors,
  fmtAccuracy,
  fmtCm,
  fmtCoord,
  fmtCoordPrecise,
  fmtDateTime,
  s,
  timeAgo,
} from './ui';
import { Api } from '../services/api';
import { Trip, User, Vehicle } from '../types/fleet';
import { DEFAULT_TYPE } from '../../shared/vehicleTypes';
import type { VehicleTypeId } from '../../shared/vehicleTypes';

export function VehicleRow({
  vehicle: v,
  onPress,
  extra,
  children,
}: {
  vehicle: Vehicle;
  onPress?: () => void;
  extra?: string;
  children?: React.ReactNode;
}) {
  const p = v.lastPoint;
  return (
    <TouchableOpacity style={s.card} onPress={onPress} disabled={!onPress} activeOpacity={0.7}>
      <View style={s.row}>
        <View style={s.emojiBox}>
          <Text style={s.emoji}>{v.emoji}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.title} numberOfLines={1}>
            {v.name}
            {v.isMine ? ' ⭐' : ''}
          </Text>
          <Text style={s.sub} numberOfLines={1}>
            {v.typeLabel}
            {v.plateNumber ? ` · ${v.plateNumber}` : ''}
            {v.ownerName ? ` · ${v.ownerName}` : ''}
          </Text>
          <View style={[s.row, { gap: 6, marginTop: 3, flexWrap: 'wrap' }]}>
            {v.isShared || v.availability !== 'available' ? <AvailabilityChip availability={v.availability} /> : null}
            <StatusChip status={v.status} />
            <Text style={s.sub}>
              {p ? `${(p.speedKmh || 0).toFixed(0)} km/h · ${timeAgo(p.updatedAt)}` : 'no position yet'}
              {extra ? ` · ${extra}` : ''}
            </Text>
          </View>
          {v.currentRiderName ? <Text style={s.sub}>🧑 Ridden by {v.currentRiderName}</Text> : null}
        </View>
      </View>
      {children}
    </TouchableOpacity>
  );
}

export function TripRow({ trip: t, onPress, onDelete }: { trip: Trip; onPress: () => void; onDelete?: () => void }) {
  const live = t.status === 'active';
  const ride = t.kind === 'ride';
  return (
    <TouchableOpacity style={s.card} onPress={onPress} activeOpacity={0.7}>
      <View style={s.row}>
        <View style={s.emojiBox}>
          <Text style={s.emoji}>{t.vehicleEmoji}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.title} numberOfLines={1}>
            {ride ? '🚲 Ride · ' : ''}
            {t.vehiclePlate ? `${t.vehiclePlate} · ` : ''}
            {t.title || t.vehicleName} {live ? '🟢 LIVE' : ''}
          </Text>
          {ride && t.riderName ? <Text style={s.sub}>🧑 {t.riderName}</Text> : null}
          <Text style={s.sub}>🟢 Start {fmtCoord(t.startPoint)} · {fmtDateTime(t.startTime)}</Text>
          <Text style={s.sub}>🏁 End {live ? 'in progress…' : `${fmtCoord(t.endPoint)} · ${fmtDateTime(t.endTime)}`}</Text>
          <Text style={s.sub}>
            📏 {fmtCm(t.distanceCm)} · 📍 {t.pointCount} pts · 🚀 max {t.maxSpeedKmh.toFixed(0)} km/h
          </Text>
        </View>
        {onDelete && !live ? <Btn small variant="danger" title="🗑️" onPress={onDelete} /> : null}
      </View>
    </TouchableOpacity>
  );
}

/** Full-screen trip view: trail with start 🟢 and end 🏁 points. */
export function TripViewer({ api, tripId, onClose }: { api: Api; tripId: string | null; onClose: () => void }) {
  const [trip, setTrip] = useState<Trip | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setTrip(null);
    setError(null);
    if (!tripId) return;
    api
      .trip(tripId)
      .then((r) => setTrip(r.trip))
      .catch((e) => setError(e.message));
  }, [api, tripId]);

  const trail = useMemo(() => (trip?.trail || []).map((p) => ({ latitude: p.latitude, longitude: p.longitude })), [trip]);
  const end = trip && trip.status === 'completed' ? trip.endPoint : null;

  return (
    <Modal visible={!!tripId} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <View style={[s.header, { justifyContent: 'space-between' }]}>
          <Text style={[s.headerTitle, { flex: 1 }]} numberOfLines={1}>
            {trip ? `${trip.vehicleEmoji} ${trip.title || trip.vehicleName}` : 'Loading trip…'}
          </Text>
          <Btn small title="✖ Close" onPress={onClose} />
        </View>
        <ErrorBox message={error} />
        <View style={{ flex: 1 }}>
          {trip && (
            <FleetMapView
              vehicles={[]}
              start={trip.startPoint}
              end={end}
              trail={trail}
              fitKey={trip.tripId}
            />
          )}
        </View>
        {trip && (
          <View style={[s.card, { margin: 10 }]}>
            {trip.riderName ? <Text style={s.sub}>🧑 Rider: {trip.riderName}</Text> : null}
            {trip.vehiclePlate ? <Text style={s.sub}>🔢 Bike number: {trip.vehiclePlate}</Text> : null}
            <Text style={s.sub}>
              🟢 Start {fmtCoordPrecise(trip.startPoint)} {fmtAccuracy(trip.startPoint?.accuracyMeters)} · {fmtDateTime(trip.startTime)}
            </Text>
            <Text style={s.sub}>
              🏁 End{' '}
              {trip.status === 'active'
                ? 'in progress…'
                : `${fmtCoordPrecise(trip.endPoint)} ${fmtAccuracy(trip.endPoint?.accuracyMeters)} · ${fmtDateTime(trip.endTime)}`}
            </Text>
            <Text style={s.sub}>
              📏 {fmtCm(trip.distanceCm)} · 📍 {trail.length} points · 🚀 max {trip.maxSpeedKmh.toFixed(0)} km/h
            </Text>
          </View>
        )}
      </View>
    </Modal>
  );
}

export interface VehicleFormInput {
  name: string;
  type: VehicleTypeId;
  plateNumber: string;
  ownerUserId?: string;
  isShared: boolean;
  availability?: 'available' | 'maintenance';
}

/** Add / edit vehicle. Admins can pick the owner. */
export function VehicleFormModal({
  visible,
  initial,
  owners,
  defaultOwnerId,
  onSave,
  onClose,
}: {
  visible: boolean;
  initial: Vehicle | null;
  owners?: User[];
  defaultOwnerId?: string;
  onSave: (input: VehicleFormInput) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [type, setType] = useState<VehicleTypeId>(DEFAULT_TYPE);
  const [plate, setPlate] = useState('');
  const [ownerId, setOwnerId] = useState<string | undefined>(undefined);
  // Admins add shared fleet vehicles by default; users' own vehicles are private by default.
  const [shared, setShared] = useState(false);
  const [maintenance, setMaintenance] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inUse = initial?.availability === 'in_use';

  useEffect(() => {
    if (!visible) return;
    setName(initial?.name || '');
    setType(initial?.type || DEFAULT_TYPE);
    setPlate(initial?.plateNumber || '');
    setOwnerId(initial?.ownerUserId || defaultOwnerId);
    setShared(initial ? !!initial.isShared : !!owners);
    setMaintenance(initial?.availability === 'maintenance');
    setError(null);
  }, [visible, initial, defaultOwnerId, owners]);

  const save = async () => {
    if (!plate.trim()) {
      setError('Enter the bike number: riders type it to start a ride.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSave({
        name: name.trim(),
        type,
        plateNumber: plate.trim(),
        isShared: shared,
        ...(inUse ? {} : { availability: maintenance ? 'maintenance' : 'available' }),
        ...(owners ? { ownerUserId: ownerId } : {}),
      });
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: 'rgba(15,23,42,0.9)', justifyContent: 'flex-end' }}>
        <ScrollView
          style={{ maxHeight: '90%', backgroundColor: colors.panel, borderTopLeftRadius: 20, borderTopRightRadius: 20 }}
          contentContainerStyle={{ padding: 16, gap: 10 }}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={[s.h2, { marginTop: 0 }]}>{initial ? `Edit ${initial.name}` : 'Add vehicle'}</Text>
          <Text style={s.label}>Vehicle type</Text>
          <VehicleTypePicker value={type} onChange={setType} />
          <Field label="Name" value={name} onChangeText={setName} maxLength={60} />
          <Field
            label="Bike number (written on the bike; riders type it to start)"
            value={plate}
            onChangeText={setPlate}
            autoCapitalize="characters"
            maxLength={20}
            placeholder="e.g. AP03 EV 1234"
          />
          <CheckRow label="Shared: any registered user can find and take it" value={shared} onChange={setShared} />
          {inUse ? (
            <Text style={s.sub}>🏍️ Being ridden by {initial?.currentRiderName || 'a user'} right now.</Text>
          ) : (
            <CheckRow label="🔧 Under maintenance (nobody can take it)" value={maintenance} onChange={setMaintenance} />
          )}
          {owners && (
            <>
              <Text style={s.label}>Owner</Text>
              <View style={{ gap: 6 }}>
                {owners.map((u) => (
                  <TouchableOpacity
                    key={u.userId}
                    onPress={() => setOwnerId(u.userId)}
                    style={[s.card, { padding: 8 }, ownerId === u.userId && { borderColor: colors.accent }]}
                  >
                    <Text style={s.title}>
                      {ownerId === u.userId ? '✅ ' : ''}
                      {u.name}
                    </Text>
                    <Text style={s.sub}>
                      {u.email} · {u.role}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </>
          )}
          <ErrorBox message={error} />
          <View style={[s.row, { justifyContent: 'flex-end' }]}>
            <Btn title="Cancel" variant="ghost" onPress={onClose} />
            <Btn title="Save" variant="primary" onPress={save} loading={busy} />
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

export function confirmDelete(what: string, detail: string, onYes: () => void) {
  Alert.alert(`Delete ${what}?`, `${detail}\n\nThis cannot be undone.`, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Delete', style: 'destructive', onPress: onYes },
  ]);
}
