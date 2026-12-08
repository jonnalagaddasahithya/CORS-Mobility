/* eslint-env node */
// server/api.js
// REST API: authentication (login/register), role-based access (admin / user), vehicles,
// nearby search, location ingest, trips & history, admin dashboards.

const { Router, HttpError, sendJson, readJsonBody } = require('./http');
const { col, newId, isConnected } = require('./db');
const { hashPassword, verifyPassword, createToken, verifyToken } = require('./auth');
const tracking = require('./tracking');
const userTracking = require('./userTracking');
const {
  VEHICLE_TYPES,
  STATUS_EMOJI,
  DEFAULT_TYPE,
  getVehicleType,
  isValidVehicleType,
  getVehicleStatus,
} = require('../shared/vehicleTypes');

const router = new Router();
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// ---------- helpers ----------

function str(v, max = 120) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Password must be at least 8 characters';
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return 'Password must contain at least one letter and one number';
  if (pw.length > 128) return 'Password is too long';
  return null;
}

function publicUser(u) {
  return {
    userId: u.userId,
    name: u.name,
    email: u.email,
    phone: u.phone || null,
    role: u.role,
    isActive: u.isActive !== false,
    createdAt: u.createdAt,
    lastLoginAt: u.lastLoginAt || null,
  };
}

const PICKUP_RADIUS_METERS = Number(process.env.PICKUP_RADIUS_METERS) || 50;

function availabilityOf(v) {
  return v.availability || 'available';
}

function vehicleView(v, lastPoint, ownerName, { full = true, riderName = null } = {}) {
  const t = getVehicleType(v.type);
  const status = getVehicleStatus(lastPoint);
  const view = {
    vehicleId: v.vehicleId,
    name: v.name,
    type: t.id,
    typeLabel: t.label,
    emoji: t.emoji,
    status,
    statusEmoji: STATUS_EMOJI[status],
    isShared: !!v.isShared,
    availability: availabilityOf(v),
    // The bike number is painted on the bike: riders type it to start a ride.
    plateNumber: v.plateNumber || null,
    lastPoint: tracking.publicLastPoint(lastPoint),
  };
  if (full) {
    Object.assign(view, {
      ownerUserId: v.ownerUserId,
      ownerName: ownerName || null,
      isDemo: !!v.isDemo,
      currentRideId: v.currentRideId || null,
      currentRiderUserId: v.currentRiderUserId || null,
      currentRiderName: riderName,
      createdAt: v.createdAt,
      updatedAt: v.updatedAt,
    });
  }
  return view;
}

async function vehiclesWithDetails(filter) {
  const vehicles = await col('vehicles').find(filter).sort({ createdAt: -1 }).toArray();
  const ids = vehicles.map((v) => v.vehicleId);
  const userIds = [...new Set(vehicles.flatMap((v) => [v.ownerUserId, v.currentRiderUserId]).filter(Boolean))];
  const [points, people] = await Promise.all([
    col('vehicle_last_points').find({ vehicleId: { $in: ids } }).toArray(),
    col('users').find({ userId: { $in: userIds } }, { projection: { userId: 1, name: 1 } }).toArray(),
  ]);
  const pointMap = new Map(points.map((p) => [p.vehicleId, p]));
  const nameMap = new Map(people.map((o) => [o.userId, o.name]));
  return vehicles.map((v) =>
    vehicleView(v, pointMap.get(v.vehicleId), nameMap.get(v.ownerUserId), {
      riderName: v.currentRiderUserId ? nameMap.get(v.currentRiderUserId) || null : null,
    }),
  );
}

function canAccessVehicle(user, vehicle) {
  return user.role === 'admin' || vehicle.ownerUserId === user.userId;
}

/** Shared vehicles can be taken by any user; private ones only by their owner (and admins). */
function canRideVehicle(user, vehicle) {
  return !!vehicle.isShared || canAccessVehicle(user, vehicle);
}

async function loadVehicleFor(user, vehicleId) {
  const vehicle = await col('vehicles').findOne({ vehicleId });
  if (!vehicle) throw new HttpError(404, 'Vehicle not found');
  if (!canAccessVehicle(user, vehicle)) throw new HttpError(403, 'You do not have access to this vehicle');
  return vehicle;
}

/** Bike numbers compare without spaces, dashes or case: "AP 03-EV 1234" = "ap03ev1234". */
function plateKey(plate) {
  return String(plate || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

async function findVehicleByPlate(plate) {
  const key = plateKey(plate);
  if (!key) return null;
  const candidates = await col('vehicles').find({ plateNumber: { $nin: [null, ''] } }).toArray();
  return candidates.find((v) => plateKey(v.plateNumber) === key) || null;
}

async function assertPlateFree(plate, exceptVehicleId = null) {
  const other = await findVehicleByPlate(plate);
  if (other && other.vehicleId !== exceptVehicleId) {
    throw new HttpError(409, `Bike number ${plate} is already used by ${other.name}`);
  }
}

function parseVehicleInput(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.name !== undefined) {
    const name = str(body.name, 60);
    if (!name) throw new HttpError(400, 'Vehicle name is required');
    out.name = name;
  }
  if (!partial || body.type !== undefined) {
    const type = body.type === undefined ? DEFAULT_TYPE : str(body.type, 30);
    if (!isValidVehicleType(type)) {
      throw new HttpError(400, `Vehicle type must be one of: ${VEHICLE_TYPES.map((t) => t.id).join(', ')}`);
    }
    out.type = type;
  }
  if (!partial || body.plateNumber !== undefined) {
    const plate = str(body.plateNumber, 20).toUpperCase().replace(/\s+/g, ' ');
    if (!plateKey(plate)) throw new HttpError(400, 'Bike number is required: riders type it to start a ride');
    out.plateNumber = plate;
  }
  if (body.isShared !== undefined) {
    if (typeof body.isShared !== 'boolean') throw new HttpError(400, 'isShared must be true or false');
    out.isShared = body.isShared;
  }
  if (body.availability !== undefined) {
    // 'in_use' is only ever set by taking a vehicle.
    if (!['available', 'maintenance'].includes(body.availability)) {
      throw new HttpError(400, 'availability must be available or maintenance');
    }
    out.availability = body.availability;
  }
  return out;
}

async function createVehicle(ownerUserId, input, { defaultShared = false } = {}) {
  const now = new Date();
  const doc = {
    vehicleId: newId('veh'),
    name: input.name,
    type: input.type,
    plateNumber: input.plateNumber,
    ownerUserId,
    isDemo: false,
    isShared: input.isShared ?? defaultShared,
    availability: input.availability || 'available',
    currentRideId: null,
    currentRiderUserId: null,
    createdAt: now,
    updatedAt: now,
  };
  await col('vehicles').insertOne(doc);
  return doc;
}

async function deleteVehicleData(vehicleId) {
  await Promise.all([
    col('vehicles').deleteOne({ vehicleId }),
    col('vehicle_last_points').deleteOne({ vehicleId }),
    col('location_history').deleteMany({ vehicleId }),
    col('trips').deleteMany({ vehicleId }),
  ]);
  tracking.forgetVehicle(vehicleId);
}

function tripView(t, vehicle) {
  const type = vehicle ? getVehicleType(vehicle.type) : null;
  return {
    tripId: t.tripId,
    vehicleId: t.vehicleId,
    vehicleName: vehicle ? vehicle.name : t.legacyDeviceName || 'Legacy device',
    vehicleEmoji: type ? type.emoji : '📱',
    vehiclePlate: vehicle ? vehicle.plateNumber || null : null,
    title: t.title || null,
    kind: t.kind || 'tracking',
    riderUserId: t.riderUserId || null,
    riderName: t.riderName || null,
    status: t.status,
    startPoint: t.startPoint || null,
    endPoint: t.endPoint || null,
    startTime: t.startTime,
    endTime: t.endTime || null,
    distanceCm: t.distanceCm || 0,
    pointCount: t.pointCount || 0,
    maxSpeedKmh: t.maxSpeedKmh || 0,
  };
}

// Simple in-memory brute-force protection for login.
const loginFailures = new Map(); // key -> { count, first }
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;

function loginKey(req, email) {
  return `${req.socket.remoteAddress}|${email}`;
}

function checkLoginRate(key) {
  const entry = loginFailures.get(key);
  if (!entry) return;
  if (Date.now() - entry.first > LOGIN_WINDOW_MS) {
    loginFailures.delete(key);
    return;
  }
  if (entry.count >= LOGIN_MAX_FAILURES) {
    throw new HttpError(429, 'Too many failed login attempts. Try again in 15 minutes.');
  }
}

function recordLoginFailure(key) {
  const entry = loginFailures.get(key);
  if (!entry || Date.now() - entry.first > LOGIN_WINDOW_MS) {
    loginFailures.set(key, { count: 1, first: Date.now() });
  } else {
    entry.count += 1;
  }
}

// ---------- auth middleware ----------

async function authenticate(req, query) {
  let token = null;
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) token = header.slice(7).trim();
  else if (query.get('token')) token = query.get('token'); // EventSource cannot send headers
  if (!token) throw new HttpError(401, 'Login required');
  const payload = verifyToken(token);
  if (!payload) throw new HttpError(401, 'Session expired. Please log in again.');
  const user = await col('users').findOne({ userId: payload.sub });
  if (!user || user.isActive === false) throw new HttpError(401, 'Account not found or disabled');
  return user;
}

const PUBLIC = { auth: 'none' };
const AUTH = { auth: 'user' };
const ADMIN = { auth: 'admin' };

function route(method, pattern, opts, handler) {
  router.add(method, pattern, { ...opts, handler });
}

// ---------- public ----------

route('GET', '/api/health', PUBLIC, async () => ({ status: 'ok', database: isConnected() ? 'connected' : 'disconnected' }));

route('GET', '/api/vehicle-types', PUBLIC, async () => ({
  types: VEHICLE_TYPES,
  statusEmoji: STATUS_EMOJI,
  defaultType: DEFAULT_TYPE,
}));

route('POST', '/api/auth/register', PUBLIC, async ({ body }) => {
  const name = str(body.name, 80);
  const email = str(body.email, 120).toLowerCase();
  const phone = str(body.phone, 20) || null;
  if (!name) throw new HttpError(400, 'Name is required');
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'A valid email address is required');
  if (phone && !/^[+0-9 ()-]{6,20}$/.test(phone)) throw new HttpError(400, 'Phone number is not valid');
  const pwError = validatePassword(body.password);
  if (pwError) throw new HttpError(400, pwError);

  // Riders don't register vehicles: the fleet's e-bikes and e-cycles are added by admins.
  if (await col('users').findOne({ email })) throw new HttpError(409, 'An account with this email already exists');

  const now = new Date();
  const user = {
    userId: newId('usr'),
    name,
    email,
    phone,
    passwordHash: await hashPassword(body.password),
    role: 'user', // self-registration always creates a normal user; admins promote users
    isActive: true,
    createdAt: now,
    updatedAt: now,
    lastLoginAt: now,
  };
  try {
    await col('users').insertOne(user);
  } catch (e) {
    if (e.code === 11000) throw new HttpError(409, 'An account with this email already exists');
    throw e;
  }
  return {
    status: 201,
    body: { token: createToken(user), user: publicUser(user), vehicle: null },
  };
});

route('POST', '/api/auth/login', PUBLIC, async ({ body, req }) => {
  const email = str(body.email, 120).toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';
  if (!email || !password) throw new HttpError(400, 'Email and password are required');
  const key = loginKey(req, email);
  checkLoginRate(key);
  const user = await col('users').findOne({ email });
  const ok = user ? await verifyPassword(password, user.passwordHash) : false;
  if (!ok) {
    recordLoginFailure(key);
    throw new HttpError(401, 'Incorrect email or password');
  }
  if (user.isActive === false) throw new HttpError(403, 'This account has been disabled by an administrator');
  loginFailures.delete(key);
  const now = new Date();
  await col('users').updateOne({ userId: user.userId }, { $set: { lastLoginAt: now } });
  user.lastLoginAt = now;
  return { token: createToken(user), user: publicUser(user) };
});

// ---------- current user ----------

route('GET', '/api/auth/me', AUTH, async ({ user }) => {
  const [vehicles, cur] = await Promise.all([vehiclesWithDetails({ ownerUserId: user.userId }), currentRideOf(user)]);
  return { user: publicUser(user), vehicles, currentRide: cur ? rideView(cur.trip, cur.vehicle) : null };
});

route('PUT', '/api/auth/me', AUTH, async ({ user, body }) => {
  const set = { updatedAt: new Date() };
  if (body.name !== undefined) {
    const name = str(body.name, 80);
    if (!name) throw new HttpError(400, 'Name cannot be empty');
    set.name = name;
  }
  if (body.phone !== undefined) {
    const phone = str(body.phone, 20) || null;
    if (phone && !/^[+0-9 ()-]{6,20}$/.test(phone)) throw new HttpError(400, 'Phone number is not valid');
    set.phone = phone;
  }
  if (body.newPassword !== undefined) {
    if (!(await verifyPassword(String(body.currentPassword || ''), user.passwordHash))) {
      throw new HttpError(400, 'Current password is incorrect');
    }
    const pwError = validatePassword(body.newPassword);
    if (pwError) throw new HttpError(400, pwError);
    set.passwordHash = await hashPassword(body.newPassword);
  }
  await col('users').updateOne({ userId: user.userId }, { $set: set });
  const updated = await col('users').findOne({ userId: user.userId });
  return { user: publicUser(updated) };
});

// ---------- vehicles ----------

route('GET', '/api/vehicles', AUTH, async ({ user, query }) => {
  const filter = user.role === 'admin' ? {} : { ownerUserId: user.userId };
  if (user.role === 'admin' && query.get('ownerUserId')) filter.ownerUserId = query.get('ownerUserId');
  if (query.get('type')) filter.type = query.get('type');
  return { vehicles: await vehiclesWithDetails(filter) };
});

route('POST', '/api/vehicles', ADMIN, async ({ user, body }) => {
  const input = parseVehicleInput(body);
  await assertPlateFree(input.plateNumber);
  let ownerUserId = user.userId;
  if (body.ownerUserId) {
    const owner = await col('users').findOne({ userId: String(body.ownerUserId) });
    if (!owner) throw new HttpError(400, 'Owner user not found');
    ownerUserId = owner.userId;
  }
  // Only admins add the fleet's vehicles; they are shared with every rider by default.
  const v = await createVehicle(ownerUserId, input, { defaultShared: true });
  const owner = await col('users').findOne({ userId: ownerUserId });
  return { status: 201, body: { vehicle: vehicleView(v, null, owner && owner.name) } };
});

// Nearby vehicle points (any logged-in user). Registered before /:id so "nearby" is not an id.
route('GET', '/api/vehicles/nearby', AUTH, async ({ user, query }) => {
  const rawLat = query.get('lat');
  const rawLng = query.get('lng');
  const lat = rawLat === null || rawLat.trim() === '' ? NaN : Number(rawLat);
  const lng = rawLng === null || rawLng.trim() === '' ? NaN : Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    throw new HttpError(400, 'lat and lng query parameters are required');
  }
  const radiusKm = Math.min(Math.max(Number(query.get('radiusKm')) || 5, 0.1), 50);
  const onlineOnly = query.get('onlineOnly') === 'true';
  const rideableOnly = query.get('rideable') === 'true'; // only vehicles this user can take right now
  const typeFilter = query.get('type');

  const match = {};
  if (onlineOnly) match.isOnline = true;
  const vehicleMatch = {};
  if (typeFilter) vehicleMatch['vehicle.type'] = typeFilter;
  if (rideableOnly) {
    vehicleMatch['vehicle.availability'] = { $in: ['available', null] };
    if (user.role !== 'admin') vehicleMatch.$or = [{ 'vehicle.isShared': true }, { 'vehicle.ownerUserId': user.userId }];
  }
  const results = await col('vehicle_last_points')
    .aggregate([
      {
        $geoNear: {
          near: { type: 'Point', coordinates: [lng, lat] },
          distanceField: 'distanceMeters',
          maxDistance: radiusKm * 1000,
          spherical: true,
          query: match,
        },
      },
      { $limit: 2000 },
      { $lookup: { from: 'vehicles', localField: 'vehicleId', foreignField: 'vehicleId', as: 'vehicle' } },
      { $unwind: '$vehicle' },
      ...(Object.keys(vehicleMatch).length ? [{ $match: vehicleMatch }] : []),
      { $limit: 200 },
    ])
    .toArray();

  return {
    center: { latitude: lat, longitude: lng },
    radiusKm,
    pickupRadiusMeters: PICKUP_RADIUS_METERS,
    // Sorted nearest first ($geoNear), so vehicles[0] is the nearest one.
    vehicles: results.map((r) => {
      const own = canAccessVehicle(user, r.vehicle);
      return {
        ...vehicleView(r.vehicle, r, null, { full: own }),
        distanceMeters: Math.round(r.distanceMeters * 100) / 100,
        isMine: r.vehicle.ownerUserId === user.userId,
        canTake: availabilityOf(r.vehicle) === 'available' && canRideVehicle(user, r.vehicle),
      };
    }),
  };
});

route('GET', '/api/vehicles/:id', AUTH, async ({ user, params }) => {
  const v = await loadVehicleFor(user, params.id);
  const [p, owner] = await Promise.all([
    col('vehicle_last_points').findOne({ vehicleId: v.vehicleId }),
    col('users').findOne({ userId: v.ownerUserId }),
  ]);
  return { vehicle: vehicleView(v, p, owner && owner.name) };
});

route('PUT', '/api/vehicles/:id', AUTH, async ({ user, params, body }) => {
  const v = await loadVehicleFor(user, params.id);
  const set = { ...parseVehicleInput(body, { partial: true }), updatedAt: new Date() };
  if (set.plateNumber) await assertPlateFree(set.plateNumber, v.vehicleId);
  if (set.availability && availabilityOf(v) === 'in_use') {
    throw new HttpError(409, 'The vehicle is being ridden. End the ride before changing its availability.');
  }
  if (body.ownerUserId !== undefined) {
    if (user.role !== 'admin') throw new HttpError(403, 'Only an admin can change the owner of a vehicle');
    const owner = await col('users').findOne({ userId: String(body.ownerUserId) });
    if (!owner) throw new HttpError(400, 'Owner user not found');
    set.ownerUserId = owner.userId;
  }
  await col('vehicles').updateOne({ vehicleId: v.vehicleId }, { $set: set });
  const updated = await col('vehicles').findOne({ vehicleId: v.vehicleId });
  const [p, owner] = await Promise.all([
    col('vehicle_last_points').findOne({ vehicleId: v.vehicleId }),
    col('users').findOne({ userId: updated.ownerUserId }),
  ]);
  return { vehicle: vehicleView(updated, p, owner && owner.name) };
});

route('DELETE', '/api/vehicles/:id', AUTH, async ({ user, params }) => {
  const v = await loadVehicleFor(user, params.id);
  if (v.currentRideId) throw new HttpError(409, 'The vehicle is being ridden. End the ride before deleting it.');
  await deleteVehicleData(v.vehicleId);
  return { status: 'deleted', vehicleId: v.vehicleId };
});

// Place a vehicle at a precise spot (e.g. lining vehicles up on a street) without recording a trip.
route('POST', '/api/vehicles/:id/park', AUTH, async ({ user, params, body }) => {
  const v = await loadVehicleFor(user, params.id);
  if (v.currentRideId) throw new HttpError(409, 'The vehicle is being ridden. End the ride before moving it.');
  const p = await tracking.parkVehicle(v, body.position);
  return { vehicle: vehicleView(v, p, null) };
});

route('GET', '/api/vehicles/:id/history', AUTH, async ({ user, params, query }) => {
  const v = await loadVehicleFor(user, params.id);
  const filter = { vehicleId: v.vehicleId };
  const from = query.get('from') ? new Date(query.get('from')) : null;
  const to = query.get('to') ? new Date(query.get('to')) : null;
  if ((from && isNaN(from)) || (to && isNaN(to))) throw new HttpError(400, 'from / to must be ISO dates');
  if (from || to) {
    filter.recordedAt = {};
    if (from) filter.recordedAt.$gte = from;
    if (to) filter.recordedAt.$lte = to;
  }
  const limit = Math.min(Math.max(Number(query.get('limit')) || 1000, 1), 10000);
  const points = await col('location_history').find(filter).sort({ recordedAt: -1 }).limit(limit).toArray();
  return {
    vehicleId: v.vehicleId,
    points: points.reverse().map((p) => ({
      latitude: p.latitude,
      longitude: p.longitude,
      accuracyMeters: p.accuracyMeters ?? null,
      speedKmh: p.speedKmh || 0,
      fixType: p.fixType || null,
      gnss: p.gnss || null,
      tripId: p.tripId || null,
      recordedAt: p.recordedAt,
    })),
  };
});

// ---------- live location ingest (phone -> server) ----------

route('POST', '/api/location', AUTH, async ({ user, body }) => {
  const vehicleId = str(body.vehicleId, 64);
  if (!vehicleId) throw new HttpError(400, 'vehicleId is required');
  const v = await col('vehicles').findOne({ vehicleId });
  if (!v) throw new HttpError(404, 'Vehicle not found');
  const isRider = !!v.currentRideId && v.currentRiderUserId === user.userId;
  if (v.currentRideId && !isRider) {
    // Only the rider's phone may report the position of a vehicle that is being ridden.
    throw new HttpError(409, 'This vehicle is being ridden by someone else');
  }
  if (!isRider && !canAccessVehicle(user, v)) throw new HttpError(403, 'You do not have access to this vehicle');
  const { closedTrip, ...result } = await tracking.ingestLocation(v, body);
  return { status: 'ok', receivedAt: new Date().toISOString(), ...result };
});

// ---------- rides: take a shared vehicle, ride anywhere, end anywhere ----------

function rideView(trip, vehicle) {
  return { ...tripView(trip, vehicle), vehicle: vehicle ? vehicleView(vehicle, null, null, { full: false }) : null };
}

async function currentRideOf(user) {
  const vehicle = await col('vehicles').findOne({ currentRiderUserId: user.userId, currentRideId: { $nin: [null] } });
  if (!vehicle) return null;
  const trip = await col('trips').findOne({ tripId: vehicle.currentRideId });
  return trip ? { trip, vehicle } : null;
}

// Body: { plateNumber, position } — the rider types the number of the bike in front of them
// (or { vehicleId, position } from older app versions).
route('POST', '/api/rides', AUTH, async ({ user, body }) => {
  const plate = str(body.plateNumber, 20);
  const vehicleId = str(body.vehicleId, 64);
  if (!plate && !vehicleId) throw new HttpError(400, 'Enter the bike number to start the ride');
  const p = tracking.parsePosition(body.position); // the rider's current position is required

  if (await currentRideOf(user)) throw new HttpError(409, 'You are already on a ride. End it before taking another vehicle.');
  const v = plate ? await findVehicleByPlate(plate) : await col('vehicles').findOne({ vehicleId });
  if (!v) {
    throw new HttpError(404, plate ? `No bike with number ${plate.toUpperCase()}. Check the number on the bike.` : 'Vehicle not found');
  }
  if (!canRideVehicle(user, v)) throw new HttpError(403, 'This vehicle is private to its owner');
  if (availabilityOf(v) === 'maintenance') throw new HttpError(409, 'This vehicle is under maintenance');
  if (availabilityOf(v) === 'in_use') throw new HttpError(409, 'This vehicle is already being ridden');

  // The rider must be standing at the vehicle (allowing for the GPS accuracy of both fixes).
  const lp = await col('vehicle_last_points').findOne({ vehicleId: v.vehicleId });
  if (lp && !canAccessVehicle(user, v)) {
    const d = tracking.haversineMeters(p.lat, p.lng, lp.latitude, lp.longitude);
    const slack = (p.accuracy || 0) + (lp.accuracyMeters || 0);
    if (d > PICKUP_RADIUS_METERS + slack) {
      throw new HttpError(
        409,
        `You are ${Math.round(d)} m from ${v.name}. Walk to the vehicle (within ${PICKUP_RADIUS_METERS} m) to take it.`,
      );
    }
  }

  const trip = await tracking.startRide(v, user, body.position);
  const fresh = await col('vehicles').findOne({ vehicleId: v.vehicleId });
  return { status: 201, body: { ride: rideView(trip, fresh) } };
});

route('GET', '/api/rides/current', AUTH, async ({ user }) => {
  const cur = await currentRideOf(user);
  return { ride: cur ? rideView(cur.trip, cur.vehicle) : null };
});

route('GET', '/api/rides', AUTH, async ({ user, query }) => {
  const filter = { kind: 'ride' };
  if (user.role !== 'admin') filter.riderUserId = user.userId;
  else if (query.get('riderUserId')) filter.riderUserId = query.get('riderUserId');
  if (query.get('status')) filter.status = query.get('status');
  const limit = Math.min(Math.max(Number(query.get('limit')) || 100, 1), 500);
  const rides = await col('trips').find(filter).sort({ startTime: -1 }).limit(limit).toArray();
  const vehicles = await col('vehicles').find({ vehicleId: { $in: [...new Set(rides.map((t) => t.vehicleId))] } }).toArray();
  const vMap = new Map(vehicles.map((v) => [v.vehicleId, v]));
  return { rides: rides.map((t) => tripView(t, vMap.get(t.vehicleId))) };
});

// End the ride wherever the rider is. Body: { position } (the rider's final precise position).
// Admins can end anyone's ride without a position (the vehicle's last known point is used).
route('POST', '/api/rides/:id/end', AUTH, async ({ user, params, body }) => {
  const trip = await col('trips').findOne({ tripId: params.id, kind: 'ride' });
  if (!trip) throw new HttpError(404, 'Ride not found');
  const isRider = trip.riderUserId === user.userId;
  if (!isRider && user.role !== 'admin') throw new HttpError(403, 'Only the rider or an admin can end this ride');
  if (trip.status !== 'active') throw new HttpError(409, 'This ride has already ended');
  const position = body && body.position ? body.position : null;
  if (!position && user.role !== 'admin') throw new HttpError(400, 'position is required to end the ride');
  if (position) tracking.parsePosition(position);
  const ended = await tracking.endRide(trip.vehicleId, trip.tripId, position);
  const vehicle = await col('vehicles').findOne({ vehicleId: trip.vehicleId });
  return { ride: rideView(ended, vehicle) };
});

// ---------- trips ----------

async function accessibleVehicleIds(user) {
  const owned = await col('vehicles').find({ ownerUserId: user.userId }, { projection: { vehicleId: 1 } }).toArray();
  return owned.map((v) => v.vehicleId);
}

route('GET', '/api/trips', AUTH, async ({ user, query }) => {
  const filter = {};
  // Users see trips of their own vehicles and every ride they took.
  if (user.role !== 'admin') {
    filter.$or = [{ vehicleId: { $in: await accessibleVehicleIds(user) } }, { riderUserId: user.userId }];
  }
  const vehicleId = query.get('vehicleId');
  if (vehicleId) {
    if (user.role !== 'admin') await loadVehicleFor(user, vehicleId);
    delete filter.$or;
    filter.vehicleId = vehicleId;
  }
  if (query.get('kind')) filter.kind = query.get('kind');
  if (query.get('status')) filter.status = query.get('status');
  const limit = Math.min(Math.max(Number(query.get('limit')) || 100, 1), 500);
  const trips = await col('trips').find(filter, { projection: { trail: 0 } }).sort({ startTime: -1 }).limit(limit).toArray();
  const vehicles = await col('vehicles').find({ vehicleId: { $in: [...new Set(trips.map((t) => t.vehicleId))] } }).toArray();
  const vMap = new Map(vehicles.map((v) => [v.vehicleId, v]));
  return { trips: trips.map((t) => tripView(t, vMap.get(t.vehicleId))) };
});

async function loadTripFor(user, tripId) {
  const trip = await col('trips').findOne({ tripId });
  if (!trip) throw new HttpError(404, 'Trip not found');
  const vehicle = await col('vehicles').findOne({ vehicleId: trip.vehicleId });
  const isOwner = vehicle && vehicle.ownerUserId === user.userId;
  const isRider = trip.riderUserId === user.userId;
  if (user.role !== 'admin' && !isOwner && !isRider) {
    throw new HttpError(403, 'You do not have access to this trip');
  }
  return { trip, vehicle, isOwner };
}

route('GET', '/api/trips/:id', AUTH, async ({ user, params }) => {
  const { trip, vehicle } = await loadTripFor(user, params.id);
  let trail;
  if (Array.isArray(trip.trail) && trip.trail.length > 0) {
    trail = trip.trail.map((p) => ({
      latitude: Number(p.latitude),
      longitude: Number(p.longitude),
      accuracyMeters: p.accuracyMeters ?? null,
      speedKmh: p.speedKmh || 0,
      recordedAt: p.recordedAt || null,
    }));
  } else {
    const pts = await col('location_history').find({ tripId: trip.tripId }).sort({ recordedAt: 1 }).limit(20000).toArray();
    trail = pts.map((p) => ({
      latitude: p.latitude,
      longitude: p.longitude,
      accuracyMeters: p.accuracyMeters ?? null,
      speedKmh: p.speedKmh || 0,
      fixType: p.fixType || null,
      gnss: p.gnss || null,
      recordedAt: p.recordedAt,
    }));
  }
  return { trip: { ...tripView(trip, vehicle), trail } };
});

route('DELETE', '/api/trips/:id', AUTH, async ({ user, params }) => {
  const { trip, isOwner } = await loadTripFor(user, params.id);
  // Riders can see their rides but not delete them: they are the usage record of a shared vehicle.
  if (user.role !== 'admin' && !isOwner) throw new HttpError(403, 'Only the vehicle owner or an admin can delete this trip');
  if (trip.status === 'active') throw new HttpError(409, 'Stop streaming before deleting an active trip');
  await Promise.all([
    col('trips').deleteOne({ tripId: trip.tripId }),
    col('location_history').deleteMany({ tripId: trip.tripId }),
  ]);
  return { status: 'deleted', tripId: trip.tripId };
});

// ---------- admin ----------

route('GET', '/api/admin/stats', ADMIN, async () => {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const [vehicles, points, users, admins, activeTrips, tripsToday, pointsToday, distAgg, activeRides, ridesToday, usersOnline] = await Promise.all([
    col('vehicles').find({}, { projection: { vehicleId: 1, type: 1, availability: 1, isShared: 1 } }).toArray(),
    col('vehicle_last_points').find({}).toArray(),
    col('users').countDocuments({}),
    col('users').countDocuments({ role: 'admin' }),
    col('trips').countDocuments({ status: 'active' }),
    col('trips').countDocuments({ startTime: { $gte: startOfDay } }),
    col('location_history').countDocuments({ recordedAt: { $gte: startOfDay } }),
    col('trips').aggregate([{ $match: { startTime: { $gte: startOfDay } } }, { $group: { _id: null, cm: { $sum: '$distanceCm' } } }]).toArray(),
    col('trips').countDocuments({ kind: 'ride', status: 'active' }),
    col('trips').countDocuments({ kind: 'ride', startTime: { $gte: startOfDay } }),
    col('user_live_points').countDocuments({ isOnline: true }),
  ]);
  const pMap = new Map(points.map((p) => [p.vehicleId, p]));
  const statusCounts = { moving: 0, idle: 0, offline: 0 };
  const availCounts = { available: 0, in_use: 0, maintenance: 0 };
  const typeCounts = new Map();
  let shared = 0;
  for (const v of vehicles) {
    statusCounts[getVehicleStatus(pMap.get(v.vehicleId))] += 1;
    availCounts[availabilityOf(v)] += 1;
    if (v.isShared) shared += 1;
    typeCounts.set(v.type, (typeCounts.get(v.type) || 0) + 1);
  }
  return {
    rides: { active: activeRides, today: ridesToday },
    vehicles: {
      total: vehicles.length,
      online: statusCounts.moving + statusCounts.idle,
      shared,
      available: availCounts.available,
      inUse: availCounts.in_use,
      maintenance: availCounts.maintenance,
      ...statusCounts,
      byType: VEHICLE_TYPES.map((t) => ({ type: t.id, label: t.label, emoji: t.emoji, count: typeCounts.get(t.id) || 0 })),
    },
    users: { total: users, admins, users: users - admins, online: usersOnline },
    trips: { active: activeTrips, today: tripsToday },
    history: { pointsToday, distanceKmToday: Math.round(((distAgg[0] && distAgg[0].cm) || 0) / 1000) / 100 },
  };
});

route('GET', '/api/admin/users', ADMIN, async () => {
  const users = await col('users').find({}).sort({ createdAt: -1 }).toArray();
  const counts = await col('vehicles').aggregate([{ $group: { _id: '$ownerUserId', n: { $sum: 1 } } }]).toArray();
  const cMap = new Map(counts.map((c) => [c._id, c.n]));
  return { users: users.map((u) => ({ ...publicUser(u), vehicleCount: cMap.get(u.userId) || 0 })) };
});

route('POST', '/api/admin/users', ADMIN, async ({ body }) => {
  const name = str(body.name, 80);
  const email = str(body.email, 120).toLowerCase();
  const phone = str(body.phone, 20) || null;
  const role = body.role === 'admin' ? 'admin' : 'user';
  if (!name) throw new HttpError(400, 'Name is required');
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'A valid email address is required');
  const pwError = validatePassword(body.password);
  if (pwError) throw new HttpError(400, pwError);
  if (await col('users').findOne({ email })) throw new HttpError(409, 'An account with this email already exists');
  const now = new Date();
  const user = {
    userId: newId('usr'),
    name,
    email,
    phone,
    passwordHash: await hashPassword(body.password),
    role,
    isActive: true,
    createdAt: now,
    updatedAt: now,
    lastLoginAt: null,
  };
  await col('users').insertOne(user);
  return { status: 201, body: { user: publicUser(user) } };
});

async function assertNotLastAdmin(target) {
  if (target.role !== 'admin') return;
  const admins = await col('users').countDocuments({ role: 'admin', isActive: { $ne: false } });
  if (admins <= 1) throw new HttpError(409, 'There must always be at least one active admin');
}

route('PUT', '/api/admin/users/:id', ADMIN, async ({ params, body }) => {
  const target = await col('users').findOne({ userId: params.id });
  if (!target) throw new HttpError(404, 'User not found');
  const set = { updatedAt: new Date() };
  if (body.role !== undefined) {
    if (!['admin', 'user'].includes(body.role)) throw new HttpError(400, 'role must be admin or user');
    if (body.role === 'user') await assertNotLastAdmin(target);
    set.role = body.role;
  }
  if (body.isActive !== undefined) {
    if (body.isActive === false) await assertNotLastAdmin(target);
    set.isActive = !!body.isActive;
  }
  if (body.name !== undefined) {
    const name = str(body.name, 80);
    if (!name) throw new HttpError(400, 'Name cannot be empty');
    set.name = name;
  }
  if (body.password !== undefined) {
    const pwError = validatePassword(body.password);
    if (pwError) throw new HttpError(400, pwError);
    set.passwordHash = await hashPassword(body.password);
  }
  await col('users').updateOne({ userId: target.userId }, { $set: set });
  return { user: publicUser(await col('users').findOne({ userId: target.userId })) };
});

route('DELETE', '/api/admin/users/:id', ADMIN, async ({ user, params }) => {
  if (params.id === user.userId) throw new HttpError(409, 'You cannot delete your own account');
  const target = await col('users').findOne({ userId: params.id });
  if (!target) throw new HttpError(404, 'User not found');
  await assertNotLastAdmin(target);
  // A ride in progress is ended where the vehicle was last seen, so the vehicle is free again.
  const riding = await currentRideOf(target);
  if (riding) await tracking.endRide(riding.vehicle.vehicleId, riding.trip.tripId, null);
  // Keep the fleet data: the user's vehicles are reassigned to the admin who deleted them.
  const r = await col('vehicles').updateMany(
    { ownerUserId: target.userId },
    { $set: { ownerUserId: user.userId, updatedAt: new Date() } },
  );
  await col('trips').updateMany({ ownerUserId: target.userId }, { $set: { ownerUserId: user.userId } });
  await userTracking.forgetUser(target.userId);
  await col('users').deleteOne({ userId: target.userId });
  return { status: 'deleted', userId: target.userId, vehiclesReassigned: r.modifiedCount };
});

// ---------- live tracking of users ----------

// The app sends the phone's live GNSS position while it is open (isActive=false when it closes).
route('POST', '/api/me/location', AUTH, async ({ user, body }) => {
  return userTracking.ingestUserLocation(user, body || {});
});

route('GET', '/api/admin/live-users', ADMIN, async () => ({ users: await userTracking.listUserPoints() }));

route('GET', '/api/admin/users/:id/track', ADMIN, async ({ params, query }) => {
  const target = await col('users').findOne({ userId: params.id }, { projection: { userId: 1, name: 1 } });
  if (!target) throw new HttpError(404, 'User not found');
  const track = await userTracking.userTrack(target.userId, {
    sessionId: query.get('sessionId') || undefined,
    limit: query.get('limit') || undefined,
  });
  return { userId: target.userId, name: target.name, ...track, sessions: await userTracking.userSessions(target.userId) };
});

// ---------- live stream (SSE) ----------

async function handleStream(req, res, user) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  const filter = user.role === 'admin' ? {} : { ownerUserId: user.userId };
  const vehicles = await vehiclesWithDetails(filter);
  const users = user.role === 'admin' ? await userTracking.listUserPoints() : [];
  res.write(`data: ${JSON.stringify({ type: 'snapshot', vehicles, users })}\n\n`);
  const remove = tracking.addSseClient(res, user);
  req.on('close', remove);
}

// ---------- dispatcher ----------

async function handleApi(req, res, url) {
  try {
    if (url.pathname === '/api/stream' && req.method === 'GET') {
      if (!isConnected()) throw new HttpError(503, 'Database is not connected');
      const user = await authenticate(req, url.searchParams);
      await handleStream(req, res, user);
      return;
    }

    const match = router.match(req.method, url.pathname);
    if (!match) throw new HttpError(404, 'API endpoint not found');
    if (match.methodNotAllowed) throw new HttpError(405, 'Method not allowed');
    const { handler: spec, params } = match;

    const worksWithoutDb = url.pathname === '/api/health' || url.pathname === '/api/vehicle-types';
    if (!isConnected() && !worksWithoutDb) {
      throw new HttpError(503, 'Database is not connected. Start MongoDB and restart the server.');
    }

    let user = null;
    if (spec.auth !== 'none') {
      user = await authenticate(req, url.searchParams);
      if (spec.auth === 'admin' && user.role !== 'admin') throw new HttpError(403, 'Admin access required');
    }

    const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readJsonBody(req) : {};
    const result = await spec.handler({ req, res, params, query: url.searchParams, body, user });
    if (result && result.status && typeof result.status === 'number' && result.body) {
      sendJson(res, result.status, result.body);
    } else {
      sendJson(res, 200, result);
    }
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error(`API error ${req.method} ${url.pathname}:`, err);
    sendJson(res, status, { error: status >= 500 && !err.status ? 'Internal server error' : err.message });
  }
}

module.exports = { handleApi };
