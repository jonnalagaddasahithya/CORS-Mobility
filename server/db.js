/* eslint-env node */
// server/db.js
// MongoDB connection, collection schemas (validators), indexes, migration and seed data.
//
// Collections (see docs/DB_SCHEMA.md for the full description):
//   users                - registrations (admin + user accounts)
//   vehicles             - registered electric vehicles, each owned by a user
//   vehicle_last_points  - exactly one document per vehicle: its latest known position
//   location_history     - every stored position sample (the vehicle's full history)
//   trips                - one document per tracking session, with start point and end point

const { MongoClient } = require('mongodb');
const { hashPassword, verifyPassword } = require('./auth');
const { VEHICLE_TYPES } = require('../shared/vehicleTypes');

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/cors_mobility';
const DB_NAME = process.env.DB_NAME || 'cors_mobility';

const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@corsmobility.local').toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Admin@12345';
const ADMIN_NAME = process.env.ADMIN_NAME || 'Fleet Administrator';

let client = null;
let db = null;
let connected = false;

// The Node driver stores whole numbers (e.g. 79) as int32, so numeric fields accept any number type.
const NUMBER = { bsonType: ['double', 'int', 'long'] };

const geoPointSchema = {
  bsonType: 'object',
  required: ['type', 'coordinates'],
  properties: {
    type: { enum: ['Point'] },
    coordinates: { bsonType: 'array', minItems: 2, maxItems: 2, items: NUMBER },
  },
};

const tripPointSchema = {
  bsonType: ['object', 'null'],
  required: ['latitude', 'longitude', 'at'],
  properties: {
    latitude: NUMBER,
    longitude: NUMBER,
    at: { bsonType: 'date' },
    accuracyMeters: { bsonType: ['double', 'int', 'long', 'null'] }, // e.g. 0.02 with an RTK fixed solution
    fixType: { bsonType: ['string', 'null'] },
  },
};

// Raw GNSS details behind a position (from the phone's satellite chip or an RTK receiver).
const gnssSchema = {
  bsonType: ['object', 'null'],
  properties: {
    source: { enum: ['phone-gnss', 'rtk-receiver', 'network', null] },
    satellitesUsed: { bsonType: ['int', 'long', 'double', 'null'] },
    satellitesVisible: { bsonType: ['int', 'long', 'double', 'null'] },
    meanCn0: { bsonType: ['int', 'long', 'double', 'null'] }, // average signal strength of used satellites, dB-Hz
    altitude: { bsonType: ['int', 'long', 'double', 'null'] }, // metres above the WGS84 ellipsoid
  },
};

const VEHICLE_TYPE_IDS = VEHICLE_TYPES.map((t) => t.id);

// MongoDB $jsonSchema validators: these ARE the database structure.
const SCHEMAS = {
  users: {
    bsonType: 'object',
    required: ['userId', 'name', 'email', 'passwordHash', 'role', 'createdAt'],
    properties: {
      userId: { bsonType: 'string' },
      name: { bsonType: 'string', minLength: 1 },
      email: { bsonType: 'string', pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$' },
      phone: { bsonType: ['string', 'null'] },
      passwordHash: { bsonType: 'string' },
      role: { enum: ['admin', 'user'] },
      isActive: { bsonType: 'bool' },
      createdAt: { bsonType: 'date' },
      updatedAt: { bsonType: 'date' },
      lastLoginAt: { bsonType: ['date', 'null'] },
    },
  },
  vehicles: {
    bsonType: 'object',
    required: ['vehicleId', 'name', 'type', 'ownerUserId', 'createdAt'],
    properties: {
      vehicleId: { bsonType: 'string' },
      name: { bsonType: 'string', minLength: 1 },
      type: { enum: VEHICLE_TYPE_IDS },
      plateNumber: { bsonType: ['string', 'null'] },
      ownerUserId: { bsonType: 'string' },
      isDemo: { bsonType: 'bool' },
      isShared: { bsonType: 'bool' }, // true: any registered user can take it (shared fleet)
      availability: { enum: ['available', 'in_use', 'maintenance'] },
      currentRideId: { bsonType: ['string', 'null'] }, // -> trips.tripId of the ride in progress
      currentRiderUserId: { bsonType: ['string', 'null'] }, // -> users.userId riding it now
      createdAt: { bsonType: 'date' },
      updatedAt: { bsonType: 'date' },
    },
  },
  vehicle_last_points: {
    bsonType: 'object',
    required: ['vehicleId', 'location', 'latitude', 'longitude', 'isOnline', 'isStreaming', 'updatedAt'],
    properties: {
      vehicleId: { bsonType: 'string' },
      location: geoPointSchema,
      latitude: NUMBER,
      longitude: NUMBER,
      accuracyMeters: { bsonType: ['double', 'int', 'null'] },
      speedKmh: { bsonType: ['double', 'int'] },
      headingDeg: { bsonType: ['double', 'int', 'null'] },
      fixType: { bsonType: ['string', 'null'] },
      gnss: gnssSchema,
      isOnline: { bsonType: 'bool' },
      isStreaming: { bsonType: 'bool' },
      activeTripId: { bsonType: ['string', 'null'] },
      updatedAt: { bsonType: 'date' },
    },
  },
  location_history: {
    bsonType: 'object',
    required: ['vehicleId', 'location', 'latitude', 'longitude', 'recordedAt'],
    properties: {
      vehicleId: { bsonType: 'string' },
      tripId: { bsonType: ['string', 'null'] },
      location: geoPointSchema,
      latitude: NUMBER,
      longitude: NUMBER,
      accuracyMeters: { bsonType: ['double', 'int', 'null'] },
      speedKmh: { bsonType: ['double', 'int'] },
      fixType: { bsonType: ['string', 'null'] },
      gnss: gnssSchema,
      recordedAt: { bsonType: 'date' },
    },
  },
  trips: {
    bsonType: 'object',
    required: ['tripId', 'vehicleId', 'status', 'startPoint', 'startTime'],
    properties: {
      tripId: { bsonType: 'string' },
      vehicleId: { bsonType: 'string' },
      ownerUserId: { bsonType: ['string', 'null'] },
      kind: { enum: ['tracking', 'ride'] }, // ride = a user took a shared vehicle
      riderUserId: { bsonType: ['string', 'null'] },
      riderName: { bsonType: ['string', 'null'] },
      title: { bsonType: ['string', 'null'] },
      status: { enum: ['active', 'completed'] },
      startPoint: tripPointSchema,
      endPoint: tripPointSchema,
      startTime: { bsonType: 'date' },
      endTime: { bsonType: ['date', 'null'] },
      distanceCm: { bsonType: ['double', 'int', 'long'] },
      pointCount: { bsonType: ['int', 'long', 'double'] },
      maxSpeedKmh: { bsonType: ['double', 'int'] },
      trail: { bsonType: 'array' }, // only on migrated legacy trips; new trips keep points in location_history
    },
  },
  // Live tracking of people: where each logged-in user's phone is right now (one doc per user).
  user_live_points: {
    bsonType: 'object',
    required: ['userId', 'location', 'latitude', 'longitude', 'isOnline', 'updatedAt'],
    properties: {
      userId: { bsonType: 'string' },
      sessionId: { bsonType: ['string', 'null'] }, // -> user_location_history.sessionId
      location: geoPointSchema,
      latitude: NUMBER,
      longitude: NUMBER,
      accuracyMeters: { bsonType: ['double', 'int', 'null'] },
      speedKmh: { bsonType: ['double', 'int'] },
      headingDeg: { bsonType: ['double', 'int', 'null'] },
      fixType: { bsonType: ['string', 'null'] },
      gnss: gnssSchema,
      isOnline: { bsonType: 'bool' },
      sessionStartedAt: { bsonType: ['date', 'null'] },
      updatedAt: { bsonType: 'date' },
    },
  },
  // Every stored position of a user's phone, grouped into sessions (one per continuous use of the app).
  user_location_history: {
    bsonType: 'object',
    required: ['userId', 'sessionId', 'location', 'latitude', 'longitude', 'recordedAt'],
    properties: {
      userId: { bsonType: 'string' },
      sessionId: { bsonType: 'string' },
      location: geoPointSchema,
      latitude: NUMBER,
      longitude: NUMBER,
      accuracyMeters: { bsonType: ['double', 'int', 'null'] },
      speedKmh: { bsonType: ['double', 'int'] },
      fixType: { bsonType: ['string', 'null'] },
      gnss: gnssSchema,
      recordedAt: { bsonType: 'date' },
    },
  },
};

const INDEXES = {
  users: [
    { key: { email: 1 }, options: { unique: true, name: 'email_unique' } },
    { key: { userId: 1 }, options: { unique: true, name: 'userId_unique' } },
    { key: { role: 1 }, options: { name: 'role' } },
  ],
  vehicles: [
    { key: { vehicleId: 1 }, options: { unique: true, name: 'vehicleId_unique' } },
    { key: { ownerUserId: 1 }, options: { name: 'owner' } },
    { key: { type: 1 }, options: { name: 'type' } },
    { key: { availability: 1, isShared: 1 }, options: { name: 'availability' } },
    { key: { currentRiderUserId: 1 }, options: { name: 'current_rider' } },
  ],
  vehicle_last_points: [
    { key: { vehicleId: 1 }, options: { unique: true, name: 'vehicleId_unique' } },
    { key: { location: '2dsphere' }, options: { name: 'location_2dsphere' } },
    { key: { isOnline: 1 }, options: { name: 'isOnline' } },
  ],
  location_history: [
    { key: { vehicleId: 1, recordedAt: -1 }, options: { name: 'vehicle_time' } },
    { key: { tripId: 1, recordedAt: 1 }, options: { name: 'trip_time' } },
    { key: { location: '2dsphere' }, options: { name: 'location_2dsphere' } },
  ],
  trips: [
    { key: { tripId: 1 }, options: { unique: true, name: 'tripId_unique' } },
    { key: { vehicleId: 1, startTime: -1 }, options: { name: 'vehicle_start' } },
    { key: { ownerUserId: 1, startTime: -1 }, options: { name: 'owner_start' } },
    { key: { riderUserId: 1, startTime: -1 }, options: { name: 'rider_start' } },
    { key: { status: 1 }, options: { name: 'status' } },
  ],
  user_live_points: [
    { key: { userId: 1 }, options: { unique: true, name: 'userId_unique' } },
    { key: { location: '2dsphere' }, options: { name: 'location_2dsphere' } },
    { key: { isOnline: 1 }, options: { name: 'isOnline' } },
  ],
  user_location_history: [
    { key: { userId: 1, recordedAt: -1 }, options: { name: 'user_time' } },
    { key: { sessionId: 1, recordedAt: 1 }, options: { name: 'session_time' } },
  ],
};

function newId(prefix) {
  const rand = require('crypto').randomBytes(6).toString('hex');
  return `${prefix}_${Date.now().toString(36)}${rand}`;
}

function toGeo(latitude, longitude) {
  return { type: 'Point', coordinates: [Number(longitude), Number(latitude)] };
}

async function ensureCollection(name) {
  const existing = await db.listCollections({ name }).toArray();
  const validator = { $jsonSchema: SCHEMAS[name] };
  if (existing.length === 0) {
    await db.createCollection(name, { validator, validationLevel: 'moderate', validationAction: 'error' });
  } else {
    await db.command({ collMod: name, validator, validationLevel: 'moderate', validationAction: 'error' });
  }
  for (const idx of INDEXES[name] || []) {
    await db.collection(name).createIndex(idx.key, idx.options);
  }
}

// The first version of this app stored trips as { id, title, deviceName, trail: [...] }.
// Convert those documents to the new trips structure, keeping their embedded trail for replay.
async function migrateLegacyTrips() {
  const exists = await db.listCollections({ name: 'trips' }).toArray();
  if (exists.length === 0) return;
  const trips = db.collection('trips');
  // Drop the old non-unique index situation before validators/unique indexes are applied.
  const legacy = await trips.find({ tripId: { $exists: false } }).toArray();
  if (legacy.length === 0) return;

  for (const t of legacy) {
    const trail = Array.isArray(t.trail) ? t.trail : [];
    const first = trail[0];
    const last = trail[trail.length - 1];
    const created = t.createdAt ? new Date(t.createdAt) : new Date();
    const startTime = isNaN(created.getTime()) ? new Date() : created;
    await trips.replaceOne(
      { _id: t._id },
      {
        tripId: t.id || newId('trip'),
        vehicleId: 'legacy',
        ownerUserId: null,
        title: t.title || 'Legacy trip',
        status: 'completed',
        startPoint: first ? { latitude: Number(first.latitude), longitude: Number(first.longitude), at: startTime } : null,
        endPoint: last ? { latitude: Number(last.latitude), longitude: Number(last.longitude), at: startTime } : null,
        startTime,
        endTime: startTime,
        distanceCm: Number(t.totalDistanceCm) || 0,
        pointCount: trail.length,
        maxSpeedKmh: 0,
        trail,
        legacyDeviceName: t.deviceName || null,
      },
    );
  }
  console.log(`🔁 Migrated ${legacy.length} legacy trip(s) to the new trips structure`);
}

/** Warn loudly while any active admin can still log in with the published example password. */
async function warnIfDefaultAdminPassword() {
  const admins = await db.collection('users').find({ role: 'admin', isActive: { $ne: false } }).toArray();
  for (const a of admins) {
    if (await verifyPassword('Admin@12345', a.passwordHash)) {
      console.warn('⚠️  ====================================================');
      console.warn(`⚠️  Admin ${a.email} still uses the example password from .env.example.`);
      console.warn('⚠️  Change it (web dashboard → 🔑) before exposing this server to the internet.');
      console.warn('⚠️  ====================================================');
    }
  }
}

async function seedAdmin() {
  const users = db.collection('users');
  const existingAdmin = await users.findOne({ role: 'admin' });
  if (existingAdmin) return existingAdmin;
  const now = new Date();
  const admin = {
    userId: newId('usr'),
    name: ADMIN_NAME,
    email: ADMIN_EMAIL,
    phone: null,
    passwordHash: await hashPassword(ADMIN_PASSWORD),
    role: 'admin',
    isActive: true,
    createdAt: now,
    updatedAt: now,
    lastLoginAt: null,
  };
  await users.insertOne(admin);
  console.log(`👤 Created default admin account: ${ADMIN_EMAIL} (password from ADMIN_PASSWORD, see .env.example)`);
  return admin;
}

// The fleet is e-bikes and e-cycles only. Demo vehicles (seeded by earlier versions around
// Tirupati) and vehicles of any other type are removed on start-up, with their last points,
// location history and trips, so maps only show real vehicles.
async function removeRetiredVehicles() {
  const vehicles = db.collection('vehicles');
  const retired = await vehicles
    .find({ $or: [{ isDemo: true }, { type: { $nin: VEHICLE_TYPE_IDS } }] }, { projection: { vehicleId: 1, name: 1, type: 1 } })
    .toArray();
  if (retired.length === 0) return;
  const ids = retired.map((v) => v.vehicleId);
  const [trips, points] = await Promise.all([
    db.collection('trips').deleteMany({ vehicleId: { $in: ids } }),
    db.collection('location_history').deleteMany({ vehicleId: { $in: ids } }),
    db.collection('vehicle_last_points').deleteMany({ vehicleId: { $in: ids } }),
  ]);
  await vehicles.deleteMany({ vehicleId: { $in: ids } });
  console.log(
    `🧹 Removed ${retired.length} vehicle(s) that are not e-bikes/e-cycles or were demo data ` +
      `(${retired.map((v) => `${v.name} [${v.type}]`).join(', ')}), ${trips.deletedCount} trip(s), ${points.deletedCount} history point(s)`,
  );
}
// Vehicles created before shared rides existed: admin-owned (fleet) and demo vehicles become
// shared and available; vehicles registered by users stay private to their owner.
async function migrateVehicleSharing() {
  const vehicles = db.collection('vehicles');
  const missing = await vehicles.find({ isShared: { $exists: false } }, { projection: { vehicleId: 1, ownerUserId: 1, isDemo: 1 } }).toArray();
  if (missing.length === 0) return;
  const adminIds = new Set((await db.collection('users').find({ role: 'admin' }, { projection: { userId: 1 } }).toArray()).map((u) => u.userId));
  for (const v of missing) {
    await vehicles.updateOne(
      { vehicleId: v.vehicleId },
      {
        $set: {
          isShared: !!v.isDemo || adminIds.has(v.ownerUserId),
          availability: 'available',
          currentRideId: null,
          currentRiderUserId: null,
        },
      },
    );
  }
  await db.collection('trips').updateMany({ kind: { $exists: false } }, { $set: { kind: 'tracking', riderUserId: null, riderName: null } });
  console.log(`🔁 Added sharing/availability fields to ${missing.length} vehicle(s)`);
}

async function connectDB() {
  try {
    client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 3000 });
    await client.connect();
    db = client.db(DB_NAME);

    await migrateLegacyTrips();
    for (const name of Object.keys(SCHEMAS)) {
      await ensureCollection(name);
    }
    await seedAdmin();
    await warnIfDefaultAdminPassword();
    await removeRetiredVehicles();
    await migrateVehicleSharing();

    connected = true;
    console.log(`✅ MongoDB connected: ${MONGODB_URI} (db: ${DB_NAME})`);
  } catch (err) {
    connected = false;
    console.error(`❌ MongoDB connection failed: ${err.message}`);
    console.error('   The API needs MongoDB. Start MongoDB or set MONGODB_URI, then restart the server.');
  }
  return connected;
}

function isConnected() {
  return connected && !!db;
}

function col(name) {
  if (!isConnected()) {
    const err = new Error('Database is not connected');
    err.status = 503;
    throw err;
  }
  return db.collection(name);
}

async function closeDB() {
  if (client) await client.close();
  connected = false;
  db = null;
}

module.exports = {
  connectDB,
  closeDB,
  isConnected,
  col,
  newId,
  toGeo,
  SCHEMAS,
};
