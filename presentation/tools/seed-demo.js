// Seeds the throwaway demo server (port 3099, db cors_demo_shots) with fake fleet data for screenshots.
const fs = require('fs');
const path = require('path');
const env = Object.fromEntries(
  fs.readFileSync(path.join(__dirname, 'demo-shots.env'), 'utf8').trim().split(/\r?\n/).map((l) => l.split(/=(.*)/s).slice(0, 2)),
);
const BASE = 'http://localhost:3099';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, url, body, token) {
  const r = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
}
const pos = (lat, lng, acc = 3.4) => ({ latitude: lat, longitude: lng, accuracyMeters: acc, fixType: 'gps' });

(async () => {
  const admin = (await api('POST', '/api/auth/login', { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD })).token;
  const riders = {};
  for (const [key, name] of [['asha', 'Asha Reddy'], ['kiran', 'Kiran Rao'], ['meera', 'Meera Naidu']]) {
    try {
      riders[key] = (await api('POST', '/api/auth/register', { name, email: `${key}@demo.test`, password: env.RIDER_PASSWORD })).token;
    } catch {
      riders[key] = (await api('POST', '/api/auth/login', { email: `${key}@demo.test`, password: env.RIDER_PASSWORD })).token;
    }
  }

  // Fleet parked along streets near Tirupati bus station (demo positions).
  const fleet = [
    ['City E-Bike 1', 'e-bike', 'AP03 EB 1001', 13.62865, 79.41918],
    ['City E-Bike 2', 'e-bike', 'AP03 EB 1002', 13.62882, 79.41935],
    ['City E-Bike 3', 'e-bike', 'AP03 EB 1003', 13.63045, 79.42210],
    ['City E-Bike 4', 'e-bike', 'AP03 EB 1004', 13.62690, 79.41650],
    ['Campus E-Cycle 1', 'e-cycle', 'TPT EC 2001', 13.62950, 79.41720],
    ['Campus E-Cycle 2', 'e-cycle', 'TPT EC 2002', 13.63120, 79.41980],
    ['Campus E-Cycle 3', 'e-cycle', 'TPT EC 2003', 13.62770, 79.42080],
  ];
  const existing = (await api('GET', '/api/vehicles', null, admin)).vehicles;
  const ids = {};
  for (const [name, type, plate, lat, lng] of fleet) {
    let v = existing.find((x) => x.plateNumber === plate);
    if (!v) v = (await api('POST', '/api/vehicles', { name, type, plateNumber: plate, isShared: true }, admin)).vehicle;
    ids[plate] = v.vehicleId;
    if (!v.currentRideId) await api('POST', `/api/vehicles/${v.vehicleId}/park`, { position: pos(lat, lng, 2.8) }, admin);
  }
  await api('PUT', `/api/vehicles/${ids['AP03 EB 1004']}`, { availability: 'maintenance' }, admin);

  async function ride(token, plate, start, steps, dLat, dLng, end) {
    const r = (await api('POST', '/api/rides', { plateNumber: plate, position: pos(...start) }, token)).ride;
    let [lat, lng] = start;
    for (let i = 0; i < steps; i++) {
      lat += dLat + Math.sin(i / 3) * 0.00001;
      lng += dLng;
      await sleep(600);
      await api('POST', '/api/location', { vehicleId: ids[plate], position: pos(lat, lng, 3 + (i % 3) * 0.6) }, token);
    }
    if (end) await api('POST', `/api/rides/${r.rideId || r.tripId}/end`, { position: pos(lat, lng, 3.1) }, token);
    return r;
  }
  // Two finished rides, then two live ones (left running for the live map).
  await ride(riders.meera, 'TPT EC 2003', [13.62770, 79.42080], 12, 0.00008, -0.00006, true);
  await ride(riders.kiran, 'AP03 EB 1003', [13.63045, 79.42210], 14, -0.00007, -0.00009, true);
  await ride(riders.asha, 'AP03 EB 1001', [13.62865, 79.41918], 10, 0.00009, 0.00005, false);
  await ride(riders.kiran, 'TPT EC 2002', [13.63120, 79.41980], 8, -0.00005, 0.00008, false);
  console.log('seeded', Object.keys(ids).length, 'vehicles');
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
