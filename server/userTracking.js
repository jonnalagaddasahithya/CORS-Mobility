/* eslint-env node */
// server/userTracking.js
// Live tracking of people. While the CorsMobility app is open, a logged-in user's phone sends its
// GNSS position here (POST /api/me/location). The server keeps each user's live point, stores the
// path in sessions (one session per continuous use of the app), and pushes every update to admin
// dashboards over Server-Sent Events so the admin map shows users moving in real time.

const { col, newId, toGeo } = require('./db');
const { parsePosition, minMoveMeters, broadcast, haversineMeters } = require('./tracking');

const USER_OFFLINE_AFTER_MS = Number(process.env.USER_OFFLINE_AFTER_MS) || 20000; // no update for 20 s -> offline
const NEW_SESSION_AFTER_MS = Number(process.env.NEW_SESSION_AFTER_MS) || 5 * 60 * 1000; // gap > 5 min -> new session
const MAX_STORE_INTERVAL_MS = 15000;
// Only fixes at least this good become part of the walked path (indoor "fixes" are 30–200 m off).
const PATH_MAX_ACCURACY_M = Number(process.env.PATH_MAX_ACCURACY_M) || 15;

// userId -> { lastStored: {lat, lng, at}, lastSeen: {lat, lng, at}, lastUpdate: ms, name }
const live = new Map();
// userId -> Promise (serialise packets per user)
const queues = new Map();

function enqueue(userId, fn) {
  const prev = queues.get(userId) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  queues.set(userId, next);
  next.finally(() => {
    if (queues.get(userId) === next) queues.delete(userId);
  }).catch(() => {});
  return next;
}

function bearingDeg(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) - Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
  return (((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360;
}

/** What admins see for one user on the live map. */
function publicUserPoint(p, user) {
  if (!p) return null;
  return {
    userId: p.userId,
    name: user ? user.name : undefined,
    role: user ? user.role : undefined,
    sessionId: p.sessionId || null,
    latitude: p.latitude,
    longitude: p.longitude,
    accuracyMeters: p.accuracyMeters ?? null,
    speedKmh: p.speedKmh || 0,
    headingDeg: p.headingDeg ?? null,
    fixType: p.fixType || null,
    gnss: p.gnss || null,
    isOnline: !!p.isOnline,
    sessionStartedAt: p.sessionStartedAt || null,
    updatedAt: p.updatedAt,
  };
}

function broadcastUser(point, user) {
  broadcast({ type: 'user_update', user: publicUserPoint(point, user) });
}

/**
 * payload: { position: { latitude, longitude, accuracyMeters?, fixType?, gnss? }, isActive?: boolean }
 * isActive=false: the app went to the background or the user logged out; the user goes offline.
 */
function ingestUserLocation(user, payload) {
  const pos = parsePosition(payload && payload.position);
  return enqueue(user.userId, () => processUserPacket(user, pos, payload.isActive !== false));
}

async function processUserPacket(user, { lat, lng, accuracy, fixType, gnss }, isActive) {
  const now = new Date();
  const uid = user.userId;
  const points = col('user_live_points');
  const existing = await points.findOne({ userId: uid });
  let state = live.get(uid);
  if (!state) {
    state = { lastStored: null, lastSeen: null, lastUpdate: 0 };
    live.set(uid, state);
  }
  state.name = user.name;

  // A new session when the user starts using the app again after a gap.
  let sessionId = existing ? existing.sessionId : null;
  let sessionStartedAt = existing ? existing.sessionStartedAt || null : null;
  const gap = existing ? now - existing.updatedAt : Infinity;
  if (!sessionId || gap > NEW_SESSION_AFTER_MS) {
    sessionId = newId('ses');
    sessionStartedAt = now;
    state.lastStored = null;
    state.lastSeen = null;
  }

  let speedKmh = 0;
  let headingDeg = existing ? existing.headingDeg ?? null : null;
  const minMove = minMoveMeters(accuracy);
  if (state.lastSeen) {
    const dt = (now - state.lastSeen.at) / 1000;
    const d = haversineMeters(state.lastSeen.lat, state.lastSeen.lng, lat, lng);
    if (dt >= 0.5) speedKmh = Math.round((d / dt) * 3.6 * 10) / 10;
    if (d >= minMove) headingDeg = Math.round(bearingDeg(state.lastSeen.lat, state.lastSeen.lng, lat, lng));
  }
  state.lastSeen = { lat, lng, at: now };

  // History: when moved enough (same rule as vehicles: 5 cm with RTK up to 0.5 m with phone GNSS),
  // at least every 15 s, and the last position when the app closes. Wi-Fi/cell estimates (tens of
  // metres off) only update the live marker: they never become part of the walked path.
  const moved = state.lastStored ? haversineMeters(state.lastStored.lat, state.lastStored.lng, lat, lng) : Infinity;
  const due =
    fixType !== 'network' &&
    accuracy != null &&
    accuracy <= PATH_MAX_ACCURACY_M &&
    (!state.lastStored || moved >= minMove - 0.001 || now - state.lastStored.at >= MAX_STORE_INTERVAL_MS || !isActive);
  if (due) {
    await col('user_location_history').insertOne({
      userId: uid,
      sessionId,
      location: toGeo(lat, lng),
      latitude: lat,
      longitude: lng,
      accuracyMeters: accuracy,
      speedKmh,
      fixType,
      gnss,
      recordedAt: now,
    });
    state.lastStored = { lat, lng, at: now };
  }

  const point = {
    userId: uid,
    sessionId,
    location: toGeo(lat, lng),
    latitude: lat,
    longitude: lng,
    accuracyMeters: accuracy,
    speedKmh: isActive ? speedKmh : 0,
    headingDeg,
    fixType,
    gnss,
    isOnline: isActive,
    sessionStartedAt,
    updatedAt: now,
  };
  await points.replaceOne({ userId: uid }, point, { upsert: true });
  state.lastUpdate = isActive ? Date.now() : 0;
  broadcastUser(point, user);
  return { status: isActive ? 'live' : 'offline', sessionId, stored: due };
}

/** Users whose phone stopped sending go offline; their dashboard marker turns grey. */
async function checkUserHeartbeats() {
  const nowMs = Date.now();
  for (const [uid, state] of live.entries()) {
    if (!state.lastUpdate || nowMs - state.lastUpdate <= USER_OFFLINE_AFTER_MS) continue;
    state.lastUpdate = 0;
    try {
      const p = await col('user_live_points').findOneAndUpdate(
        { userId: uid, isOnline: true },
        { $set: { isOnline: false, speedKmh: 0 } },
        { returnDocument: 'after' },
      );
      if (p) {
        const user = await col('users').findOne({ userId: uid }, { projection: { name: 1, role: 1 } });
        broadcastUser(p, user);
      }
    } catch (e) {
      console.error('User heartbeat check failed:', e.message);
    }
  }
}

async function resetUserLiveStateOnStartup() {
  await col('user_live_points').updateMany({ isOnline: true }, { $set: { isOnline: false, speedKmh: 0 } });
}

let watchdog = null;
function startUserWatchdog() {
  if (watchdog) return;
  watchdog = setInterval(checkUserHeartbeats, 3000);
}

/** Admin map: every user with a known position, online first, with their name. */
async function listUserPoints() {
  const pts = await col('user_live_points').find({}).sort({ isOnline: -1, updatedAt: -1 }).toArray();
  if (pts.length === 0) return [];
  const users = await col('users')
    .find({ userId: { $in: pts.map((p) => p.userId) } }, { projection: { userId: 1, name: 1, role: 1 } })
    .toArray();
  const byId = new Map(users.map((u) => [u.userId, u]));
  return pts.filter((p) => byId.has(p.userId)).map((p) => publicUserPoint(p, byId.get(p.userId)));
}

/** A user's path: one session (default: the latest one). */
async function userTrack(userId, { sessionId, limit = 5000 } = {}) {
  let sid = sessionId;
  if (!sid) {
    const p = await col('user_live_points').findOne({ userId }, { projection: { sessionId: 1 } });
    sid = p ? p.sessionId : null;
  }
  if (!sid) return { sessionId: null, points: [] };
  const pts = await col('user_location_history')
    .find({ userId, sessionId: sid })
    .sort({ recordedAt: 1 })
    .limit(Math.min(Math.max(Number(limit) || 5000, 1), 20000))
    .toArray();
  let distanceMeters = 0;
  for (let i = 1; i < pts.length; i++) {
    distanceMeters += haversineMeters(pts[i - 1].latitude, pts[i - 1].longitude, pts[i].latitude, pts[i].longitude);
  }
  return {
    sessionId: sid,
    distanceMeters: Math.round(distanceMeters * 100) / 100,
    points: pts.map((p) => ({
      latitude: p.latitude,
      longitude: p.longitude,
      accuracyMeters: p.accuracyMeters ?? null,
      speedKmh: p.speedKmh || 0,
      fixType: p.fixType || null,
      gnss: p.gnss || null,
      recordedAt: p.recordedAt,
    })),
  };
}

/** Recent sessions of a user (for picking an earlier walk). */
async function userSessions(userId, limit = 20) {
  return col('user_location_history')
    .aggregate([
      { $match: { userId } },
      { $group: { _id: '$sessionId', start: { $min: '$recordedAt' }, end: { $max: '$recordedAt' }, points: { $sum: 1 } } },
      { $sort: { start: -1 } },
      { $limit: limit },
      { $project: { _id: 0, sessionId: '$_id', start: 1, end: 1, points: 1 } },
    ])
    .toArray();
}

async function forgetUser(userId) {
  live.delete(userId);
  await Promise.all([
    col('user_live_points').deleteMany({ userId }),
    col('user_location_history').deleteMany({ userId }),
  ]);
}

module.exports = {
  ingestUserLocation,
  listUserPoints,
  userTrack,
  userSessions,
  startUserWatchdog,
  resetUserLiveStateOnStartup,
  forgetUser,
};
