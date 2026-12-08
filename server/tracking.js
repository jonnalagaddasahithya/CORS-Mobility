/* eslint-env node */
// server/tracking.js
// Live tracking engine: ingests phone positions, keeps vehicle_last_points current, writes
// location_history, opens/closes trips (start point / end point), detects disconnects and pushes
// live updates to dashboards over Server-Sent Events.

const { col, newId, toGeo } = require('./db');
const { getVehicleStatus } = require('../shared/vehicleTypes');

const OFFLINE_AFTER_MS = Number(process.env.OFFLINE_AFTER_MS) || 10000; // no heartbeat for 10 s -> offline
const CLOSE_TRIP_AFTER_MS = Number(process.env.CLOSE_TRIP_AFTER_MS) || 120000; // offline 2 min -> trip completed
const MAX_STORE_INTERVAL_MS = 15000; // store a history point at least every 15 s while streaming

// Store a history point when the vehicle moved at least this far. The threshold follows the fix
// quality so centimetre-level (RTK) fixes are kept at 5 cm resolution, while noisy phone-only
// fixes (metres of jitter) don't fill the database or inflate the distance.
const MIN_MOVE_FLOOR_METERS = 0.05;
const MIN_MOVE_CEIL_METERS = 0.5;
function minMoveMeters(accuracyMeters) {
  if (!Number.isFinite(accuracyMeters) || accuracyMeters <= 0) return MIN_MOVE_CEIL_METERS;
  return Math.min(Math.max(accuracyMeters, MIN_MOVE_FLOOR_METERS), MIN_MOVE_CEIL_METERS);
}

// vehicleId -> { lastHeartbeat, offlineSince, lastStored: {lat, lng, at}, lastSeen: {lat, lng, at} }
const live = new Map();
// vehicleId -> Promise (serialises packets per vehicle so trips are never created twice)
const queues = new Map();
// SSE clients: { res, user }
let sseClients = [];

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function bearingDeg(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
  return (((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360;
}

function isValidCoord(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

// ---------- SSE ----------

function addSseClient(res, user) {
  const client = { res, user };
  sseClients.push(client);
  return () => {
    sseClients = sseClients.filter((c) => c !== client);
  };
}

/** Send an event to admins and to the given users (owner, current rider). */
function broadcast(event, ...userIds) {
  const audience = new Set(userIds.flat().filter(Boolean));
  const msg = `data: ${JSON.stringify(event)}\n\n`;
  for (const c of sseClients) {
    if (c.user.role !== 'admin' && !audience.has(c.user.userId)) continue;
    try {
      c.res.write(msg);
    } catch (e) {}
  }
}

function publicLastPoint(p) {
  if (!p) return null;
  return {
    latitude: p.latitude,
    longitude: p.longitude,
    accuracyMeters: p.accuracyMeters ?? null,
    speedKmh: p.speedKmh || 0,
    headingDeg: p.headingDeg ?? null,
    fixType: p.fixType || null,
    gnss: p.gnss || null,
    isOnline: !!p.isOnline,
    isStreaming: !!p.isStreaming,
    activeTripId: p.activeTripId || null,
    updatedAt: p.updatedAt,
  };
}

function broadcastVehicle(vehicle, lastPoint) {
  broadcast(
    {
      type: 'vehicle_update',
      vehicleId: vehicle.vehicleId,
      ownerUserId: vehicle.ownerUserId,
      availability: vehicle.availability || 'available',
      currentRiderUserId: vehicle.currentRiderUserId || null,
      lastPoint: publicLastPoint(lastPoint),
      status: getVehicleStatus(lastPoint),
    },
    vehicle.ownerUserId,
    vehicle.currentRiderUserId,
  );
}

function precisePoint(lat, lng, at, accuracy, fixType) {
  return { latitude: lat, longitude: lng, at, accuracyMeters: accuracy ?? null, fixType: fixType || null };
}

// ---------- Trips ----------

async function openTrip(vehicle, lat, lng, at, accuracy = null, fixType = null) {
  const trip = {
    tripId: newId('trip'),
    vehicleId: vehicle.vehicleId,
    ownerUserId: vehicle.ownerUserId,
    title: `${vehicle.name} · ${at.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}`,
    kind: 'tracking',
    riderUserId: null,
    riderName: null,
    status: 'active',
    startPoint: precisePoint(lat, lng, at, accuracy, fixType),
    endPoint: null,
    startTime: at,
    endTime: null,
    distanceCm: 0,
    pointCount: 0,
    maxSpeedKmh: 0,
  };
  await col('trips').insertOne(trip);
  broadcast({ type: 'trip_started', tripId: trip.tripId, vehicleId: vehicle.vehicleId }, vehicle.ownerUserId);
  return trip.tripId;
}

async function closeTrip(tripId, lat, lng, at, accuracy = null, fixType = null) {
  if (!tripId) return null;
  const trip = await col('trips').findOne({ tripId });
  if (!trip || trip.status !== 'active') return null;
  // A tracking trip with no stored movement is just noise: drop it and its single sample.
  // Rides are always kept: they are the record of who used the vehicle.
  if (trip.kind !== 'ride' && (trip.pointCount || 0) < 2) {
    await col('trips').deleteOne({ tripId });
    await col('location_history').updateMany({ tripId }, { $set: { tripId: null } });
    return null;
  }
  const endPoint = isValidCoord(lat, lng) ? precisePoint(lat, lng, at, accuracy, fixType) : trip.startPoint;
  await col('trips').updateOne({ tripId }, { $set: { status: 'completed', endPoint, endTime: at } });
  broadcast({ type: 'trip_completed', tripId, vehicleId: trip.vehicleId }, trip.ownerUserId, trip.riderUserId);
  return col('trips').findOne({ tripId });
}

// ---------- Ingest ----------

/**
 * Handle one packet from the phone.
 * payload: { position: { latitude, longitude, accuracyMeters?, fixType? }, isStreaming?: boolean }
 */
function ingestLocation(vehicle, payload) {
  return enqueue(vehicle.vehicleId, async () => {
    // Re-read the vehicle inside the queue: a ride may have started or ended since the request arrived.
    const fresh = (await col('vehicles').findOne({ vehicleId: vehicle.vehicleId })) || vehicle;
    return processPacket(fresh, payload);
  });
}

/** Run fn after every earlier operation on this vehicle has finished (packets, ride start/end). */
function enqueue(vehicleId, fn) {
  const prev = queues.get(vehicleId) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  queues.set(vehicleId, next);
  // Cleanup chain must swallow the rejection itself; the caller handles `next`'s error.
  next
    .catch(() => {})
    .then(() => {
      if (queues.get(vehicleId) === next) queues.delete(vehicleId);
    });
  return next;
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/** Validate and normalise a { latitude, longitude, accuracyMeters?, fixType? } position. */
function parsePosition(pos) {
  pos = pos || {};
  const lat = typeof pos.latitude === 'number' ? pos.latitude : NaN;
  const lng = typeof pos.longitude === 'number' ? pos.longitude : NaN;
  if (!isValidCoord(lat, lng)) {
    throw httpError(400, 'position.latitude / position.longitude are required and must be valid coordinates');
  }
  const acc = Number(pos.accuracyMeters);
  return {
    lat,
    lng,
    accuracy: pos.accuracyMeters != null && Number.isFinite(acc) && acc >= 0 ? acc : null,
    fixType: typeof pos.fixType === 'string' ? pos.fixType.slice(0, 20) : null,
    gnss: parseGnss(pos.gnss),
  };
}

const GNSS_SOURCES = ['phone-gnss', 'rtk-receiver', 'network'];

/** Raw GNSS details sent with a position: { source, satellitesUsed, satellitesVisible, meanCn0, altitude }. */
function parseGnss(g) {
  if (!g || typeof g !== 'object') return null;
  const num = (v, min, max) => {
    const n = Number(v);
    return v != null && Number.isFinite(n) && n >= min && n <= max ? n : null;
  };
  const int = (v, max) => {
    const n = num(v, 0, max);
    return n == null ? null : Math.round(n);
  };
  const out = {
    source: GNSS_SOURCES.includes(g.source) ? g.source : null,
    satellitesUsed: int(g.satellitesUsed, 200),
    satellitesVisible: int(g.satellitesVisible, 300),
    meanCn0: num(g.meanCn0, 0, 80),
    altitude: num(g.altitude, -1000, 20000),
  };
  return Object.values(out).some((v) => v != null) ? out : null;
}

/**
 * opts.finishRide: this packet ends the vehicle's ride (only set by endRide, never by the client).
 */
async function processPacket(vehicle, payload, opts = {}) {
  const { lat, lng, accuracy, fixType, gnss } = parsePosition(payload.position);
  const isStreaming = payload.isStreaming !== false && !opts.finishRide;
  const rideId = vehicle.currentRideId || null;
  const now = new Date();
  const vid = vehicle.vehicleId;
  const minMove = minMoveMeters(accuracy);

  const lastPoints = col('vehicle_last_points');
  const existing = await lastPoints.findOne({ vehicleId: vid });
  let state = live.get(vid);
  if (!state) {
    state = { lastHeartbeat: 0, offlineSince: null, lastStored: null, lastSeen: null };
    live.set(vid, state);
  }

  // Speed & heading from the previous packet.
  let speedKmh = 0;
  let headingDeg = existing ? existing.headingDeg ?? null : null;
  if (state.lastSeen) {
    const dt = (now - state.lastSeen.at) / 1000;
    const d = haversineMeters(state.lastSeen.lat, state.lastSeen.lng, lat, lng);
    if (dt >= 0.5) speedKmh = Math.round(((d / dt) * 3.6) * 10) / 10;
    if (d >= minMove) headingDeg = Math.round(bearingDeg(state.lastSeen.lat, state.lastSeen.lng, lat, lng));
  }
  state.lastSeen = { lat, lng, at: now };

  // While a ride is on, every packet belongs to the ride's trip.
  let activeTripId = rideId || (existing ? existing.activeTripId || null : null);
  let closedTrip = null;

  if (!isStreaming && rideId && !opts.finishRide) {
    // The rider's app paused (screen off, app in background). The ride stays open until the
    // rider taps "End ride"; just record that the phone stopped streaming.
    state.lastHeartbeat = 0;
    state.offlineSince = null;
  } else if (!isStreaming) {
    // "Stop streaming", the app left the tracker, or the ride ended: finish the trip at this point.
    if (opts.finishRide) await storeSample();
    closedTrip = await closeTrip(activeTripId, lat, lng, now, accuracy, fixType);
    activeTripId = null;
    state.lastStored = null;
    state.lastHeartbeat = 0;
    state.offlineSince = null;
  } else {
    state.lastHeartbeat = Date.now();
    state.offlineSince = null;

    if (!activeTripId) {
      activeTripId = await openTrip(vehicle, lat, lng, now, accuracy, fixType);
      state.lastStored = null;
    }
    await storeSample();
  }

  // Write one history sample if the vehicle moved enough (or enough time passed, or force).
  async function storeSample() {
    if (!activeTripId) return;
    const moved = state.lastStored ? haversineMeters(state.lastStored.lat, state.lastStored.lng, lat, lng) : 0;
    // 1 mm tolerance so a 5.000 cm step isn't lost to floating-point rounding (4.9999 cm).
    const movedEnough = moved >= minMove - 0.001;
    const due =
      opts.finishRide ||
      !state.lastStored ||
      movedEnough ||
      now - state.lastStored.at >= MAX_STORE_INTERVAL_MS;
    if (!due) return;
    await col('location_history').insertOne({
      vehicleId: vid,
      tripId: activeTripId,
      location: toGeo(lat, lng),
      latitude: lat,
      longitude: lng,
      accuracyMeters: accuracy,
      speedKmh,
      fixType,
      gnss,
      recordedAt: now,
    });
    const inc = { pointCount: 1 };
    // The final position of a ride always counts, however short the last movement was.
    if (movedEnough || (opts.finishRide && moved > 0)) inc.distanceCm = Math.round(moved * 100);
    await col('trips').updateOne({ tripId: activeTripId }, { $inc: inc, $max: { maxSpeedKmh: speedKmh } });
    state.lastStored = { lat, lng, at: now };
  }

  const lastPoint = {
    vehicleId: vid,
    location: toGeo(lat, lng),
    latitude: lat,
    longitude: lng,
    accuracyMeters: accuracy,
    speedKmh: isStreaming ? speedKmh : 0,
    headingDeg,
    fixType,
    gnss,
    isOnline: isStreaming,
    isStreaming,
    activeTripId,
    updatedAt: now,
  };
  await lastPoints.replaceOne({ vehicleId: vid }, lastPoint, { upsert: true });
  if (!opts.finishRide) broadcastVehicle(vehicle, lastPoint); // endRide broadcasts once the vehicle is free
  return {
    lastPoint: publicLastPoint(lastPoint),
    tripId: activeTripId,
    rideId: opts.finishRide ? null : rideId,
    status: getVehicleStatus(lastPoint),
    closedTrip,
  };
}

// ---------- Rides (shared vehicles) ----------

/**
 * Take a vehicle: claim it atomically (only one rider), close any tracking trip on it, open a
 * ride trip whose start point is the rider's precise position, and record that first sample.
 */
function startRide(vehicle, rider, position) {
  const p = parsePosition(position);
  return enqueue(vehicle.vehicleId, async () => {
    const tripId = newId('ride');
    const claimed = await col('vehicles').findOneAndUpdate(
      { vehicleId: vehicle.vehicleId, availability: { $in: ['available', null] }, currentRideId: { $in: [null] } },
      { $set: { availability: 'in_use', currentRideId: tripId, currentRiderUserId: rider.userId, updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!claimed) throw httpError(409, 'Someone else has just taken this vehicle');

    try {
      const lp = await col('vehicle_last_points').findOne({ vehicleId: vehicle.vehicleId });
      if (lp && lp.activeTripId) await closeTrip(lp.activeTripId, lp.latitude, lp.longitude, new Date());
      const state = live.get(vehicle.vehicleId);
      if (state) state.lastStored = null;

      const now = new Date();
      await col('trips').insertOne({
        tripId,
        vehicleId: vehicle.vehicleId,
        ownerUserId: vehicle.ownerUserId,
        kind: 'ride',
        riderUserId: rider.userId,
        riderName: rider.name,
        title: `${rider.name} · ${vehicle.name} · ${now.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}`,
        status: 'active',
        startPoint: precisePoint(p.lat, p.lng, now, p.accuracy, p.fixType),
        endPoint: null,
        startTime: now,
        endTime: null,
        distanceCm: 0,
        pointCount: 0,
        maxSpeedKmh: 0,
      });
      await processPacket(claimed, { position, isStreaming: true });
      broadcast({ type: 'ride_started', rideId: tripId, vehicleId: vehicle.vehicleId }, vehicle.ownerUserId, rider.userId);
      return col('trips').findOne({ tripId });
    } catch (e) {
      // Give the vehicle back if anything failed after claiming it.
      await col('vehicles').updateOne(
        { vehicleId: vehicle.vehicleId, currentRideId: tripId },
        { $set: { availability: 'available', currentRideId: null, currentRiderUserId: null } },
      );
      await col('trips').deleteOne({ tripId, pointCount: 0 });
      throw e;
    }
  });
}

/**
 * End a ride wherever the rider is: the final precise position becomes the ride's end point and
 * the vehicle's new parked location, and the vehicle is available again.
 * position may be null (admin force-end): the last known position is used.
 */
function endRide(vehicleId, rideId, position) {
  return enqueue(vehicleId, async () => {
    const vehicle = await col('vehicles').findOne({ vehicleId });
    if (!vehicle || vehicle.currentRideId !== rideId) throw httpError(409, 'This ride has already ended');
    let pos = position;
    if (!pos) {
      const lp = await col('vehicle_last_points').findOne({ vehicleId });
      if (!lp) throw httpError(409, 'The vehicle has no known position');
      pos = { latitude: lp.latitude, longitude: lp.longitude, accuracyMeters: lp.accuracyMeters, fixType: lp.fixType };
    }
    const result = await processPacket(vehicle, { position: pos, isStreaming: false }, { finishRide: true });
    const freed = await col('vehicles').findOneAndUpdate(
      { vehicleId },
      { $set: { availability: 'available', currentRideId: null, currentRiderUserId: null, updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
    const lp = await col('vehicle_last_points').findOne({ vehicleId });
    broadcastVehicle(freed, lp);
    broadcast({ type: 'ride_ended', rideId, vehicleId }, vehicle.ownerUserId, vehicle.currentRiderUserId);
    return result.closedTrip || (await col('trips').findOne({ tripId: rideId }));
  });
}

/** Set a vehicle's parked position (admin/owner placing it on the street). No trip is recorded. */
function parkVehicle(vehicle, position) {
  const p = parsePosition(position);
  return enqueue(vehicle.vehicleId, async () => {
    const lp = await col('vehicle_last_points').findOne({ vehicleId: vehicle.vehicleId });
    if (lp && lp.activeTripId) await closeTrip(lp.activeTripId, lp.latitude, lp.longitude, new Date());
    live.delete(vehicle.vehicleId);
    const lastPoint = {
      vehicleId: vehicle.vehicleId,
      location: toGeo(p.lat, p.lng),
      latitude: p.lat,
      longitude: p.lng,
      accuracyMeters: p.accuracy,
      speedKmh: 0,
      headingDeg: lp ? lp.headingDeg ?? null : null,
      fixType: p.fixType,
      gnss: p.gnss,
      isOnline: false,
      isStreaming: false,
      activeTripId: null,
      updatedAt: new Date(),
    };
    await col('vehicle_last_points').replaceOne({ vehicleId: vehicle.vehicleId }, lastPoint, { upsert: true });
    broadcastVehicle(vehicle, lastPoint);
    return lastPoint;
  });
}

// ---------- Heartbeat watchdog ----------

async function checkHeartbeats() {
  const nowMs = Date.now();
  for (const [vid, state] of live) {
    try {
      if (state.lastHeartbeat && nowMs - state.lastHeartbeat > OFFLINE_AFTER_MS) {
        state.lastHeartbeat = 0;
        state.offlineSince = nowMs;
        const p = await col('vehicle_last_points').findOneAndUpdate(
          { vehicleId: vid },
          { $set: { isOnline: false, isStreaming: false, speedKmh: 0, updatedAt: new Date() } },
          { returnDocument: 'after' },
        );
        const vehicle = await col('vehicles').findOne({ vehicleId: vid });
        if (vehicle && p) {
          console.log(`📴 ${vehicle.name} went offline (no heartbeat)`);
          broadcastVehicle(vehicle, p);
        }
      } else if (state.offlineSince && nowMs - state.offlineSince > CLOSE_TRIP_AFTER_MS) {
        state.offlineSince = null;
        state.lastStored = null;
        const p = await col('vehicle_last_points').findOne({ vehicleId: vid });
        const v = await col('vehicles').findOne({ vehicleId: vid }, { projection: { currentRideId: 1 } });
        const rideOn = v && v.currentRideId && p && v.currentRideId === p.activeTripId;
        // A ride only ends when the rider taps "End ride" (or an admin ends it), never on a signal gap.
        if (p && p.activeTripId && !rideOn) {
          await closeTrip(p.activeTripId, p.latitude, p.longitude, new Date());
          await col('vehicle_last_points').updateOne({ vehicleId: vid }, { $set: { activeTripId: null } });
        }
        live.delete(vid);
      }
    } catch (e) {
      console.error('Heartbeat check failed:', e.message);
    }
  }
}

// After a server restart nobody is streaming yet: mark real (non-demo) vehicles offline and
// complete trips that were left open.
async function resetLiveStateOnStartup() {
  const demoIds = (await col('vehicles').find({ isDemo: true }, { projection: { vehicleId: 1 } }).toArray()).map(
    (v) => v.vehicleId,
  );
  await col('vehicle_last_points').updateMany(
    { vehicleId: { $nin: demoIds }, isOnline: true },
    { $set: { isOnline: false, isStreaming: false, speedKmh: 0 } },
  );
  // Rides in progress survive a restart (the rider's phone resumes streaming); tracking trips end.
  const rideIds = (
    await col('vehicles').find({ currentRideId: { $nin: [null] } }, { projection: { currentRideId: 1 } }).toArray()
  ).map((v) => v.currentRideId);
  const openTrips = await col('trips').find({ status: 'active', tripId: { $nin: rideIds } }).toArray();
  for (const t of openTrips) {
    const p = await col('vehicle_last_points').findOne({ vehicleId: t.vehicleId });
    await closeTrip(t.tripId, p ? p.latitude : NaN, p ? p.longitude : NaN, new Date());
  }
  await col('vehicle_last_points').updateMany(
    { activeTripId: { $nin: [null, ...rideIds] } },
    { $set: { activeTripId: null } },
  );
}

let watchdog = null;
function startWatchdog() {
  if (watchdog) return;
  watchdog = setInterval(checkHeartbeats, 2000);
  // Keep SSE connections alive through proxies.
  setInterval(() => {
    for (const c of sseClients) {
      try {
        c.res.write(': ping\n\n');
      } catch (e) {}
    }
  }, 25000);
}

/** Forget in-memory live state for a deleted vehicle. */
function forgetVehicle(vehicleId) {
  live.delete(vehicleId);
}

module.exports = {
  ingestLocation,
  startRide,
  endRide,
  parkVehicle,
  parsePosition,
  minMoveMeters,
  addSseClient,
  broadcast,
  startWatchdog,
  resetLiveStateOnStartup,
  forgetVehicle,
  publicLastPoint,
  haversineMeters,
};
