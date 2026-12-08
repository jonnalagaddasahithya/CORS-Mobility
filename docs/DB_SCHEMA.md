# CorsMobility database structure (MongoDB)

Database: `cors_mobility` (set with `DB_NAME`). The server creates every collection with a
`$jsonSchema` validator and its indexes on start-up (`server/db.js`), so the structure below is
enforced by MongoDB itself.

```
users ──1───n── vehicles ──1───1── vehicle_last_points
                   │
                   ├──1───n── trips ──1───n── location_history
                   └──1───n── location_history
```

## 1. `users` — registrations

| Field          | Type              | Notes                                             |
|----------------|-------------------|---------------------------------------------------|
| `userId`       | string            | `usr_…`, unique                                   |
| `name`         | string            | required                                          |
| `email`        | string            | lower-case, unique                                |
| `phone`        | string \| null    |                                                   |
| `passwordHash` | string            | `scrypt$<salt hex>$<key hex>`; never sent to clients |
| `role`         | `admin` \| `user` | self-registration always creates `user`           |
| `isActive`     | bool              | disabled accounts cannot log in                   |
| `createdAt`, `updatedAt`, `lastLoginAt` | date |                                    |

Indexes: `email` (unique), `userId` (unique), `role`.

## 2. `vehicles` — registered electric vehicles

| Field         | Type           | Notes                                                    |
|---------------|----------------|----------------------------------------------------------|
| `vehicleId`   | string         | `veh_…`, unique                                          |
| `name`        | string         |                                                          |
| `type`        | enum           | `e-bike` 🏍️, `e-cycle` 🚲 (other types are deleted on start-up) |
| `plateNumber` | string \| null | upper-case                                               |
| `ownerUserId` | string         | → `users.userId`                                         |
| `isDemo`      | bool           | legacy: demo vehicles are no longer seeded and are deleted on start-up |
| `isShared`    | bool           | shared fleet vehicle: any registered user can find and take it. Admin-added vehicles default to `true`, user-added to `false` |
| `availability`| `available` \| `in_use` \| `maintenance` | `in_use` is only set by taking the vehicle |
| `currentRideId` | string \| null | → `trips.tripId` of the ride in progress            |
| `currentRiderUserId` | string \| null | → `users.userId` riding it now                 |
| `createdAt`, `updatedAt` | date |                                                       |

The emoji is not stored: it is derived from `type` using `shared/vehicleTypes.js`, which the
server, mobile app and web dashboard all share.

Indexes: `vehicleId` (unique), `ownerUserId`, `type`, `{ availability, isShared }`, `currentRiderUserId`.

## 3. `vehicle_last_points` — one document per vehicle, its latest position

| Field            | Type                 | Notes                                             |
|------------------|----------------------|---------------------------------------------------|
| `vehicleId`      | string               | unique                                            |
| `location`       | GeoJSON Point        | `{ type: 'Point', coordinates: [lng, lat] }`      |
| `latitude`, `longitude` | number        | same position, for easy reading                   |
| `accuracyMeters` | number \| null       | from the phone (RTK can be ~0.02 m)               |
| `speedKmh`       | number               | computed by the server between packets            |
| `headingDeg`     | number \| null       | 0–360, computed when the vehicle moved ≥ 0.5 m    |
| `fixType`        | string \| null       | `rtk-fixed`, `rtk-float`, `dgnss`, `gnss`         |
| `isOnline`       | bool                 | false after 10 s without a heartbeat              |
| `isStreaming`    | bool                 | false when the phone taps Stop streaming          |
| `activeTripId`   | string \| null       | → `trips.tripId` while a trip is recording        |
| `updatedAt`      | date                 |                                                   |

Indexes: `vehicleId` (unique), `location` (**2dsphere**, powers "nearby vehicles"), `isOnline`.

Status shown in the apps: 🟢 **moving** (online, streaming, > 1 km/h) · 🟡 **idle** (online but
stationary or paused) · 🔴 **offline**.

## 4. `location_history` — every stored position sample

| Field            | Type           | Notes                                  |
|------------------|----------------|----------------------------------------|
| `vehicleId`      | string         |                                        |
| `tripId`         | string \| null | → `trips.tripId`                       |
| `location`       | GeoJSON Point  |                                        |
| `latitude`, `longitude` | number  |                                        |
| `accuracyMeters`, `speedKmh`, `fixType` |  |                                 |
| `recordedAt`     | date           |                                        |

A sample is stored when the vehicle moved far enough since the last stored sample, or at least
every 15 s while streaming, so a parked vehicle doesn't fill the database. "Far enough" follows the
fix quality: the reported accuracy, clamped between **5 cm** and 0.5 m. An RTK fixed solution
(±2 cm) is therefore stored every 5 cm of movement; a phone-only fix (±3–5 m) every 0.5 m.
Coordinates are stored as full doubles (sub-millimetre resolution), never rounded.

Indexes: `{ vehicleId, recordedAt }`, `{ tripId, recordedAt }`, `location` (2dsphere).

## 5. `trips` — one per tracking session, with start point and end point

| Field          | Type                         | Notes                                        |
|----------------|------------------------------|----------------------------------------------|
| `tripId`       | string                       | unique                                       |
| `vehicleId`    | string                       |                                              |
| `ownerUserId`  | string \| null               | owner when the trip was recorded             |
| `kind`         | `tracking` \| `ride`         | `ride` = a user took a shared vehicle        |
| `riderUserId`, `riderName` | string \| null   | who rode it (rides only)                     |
| `title`        | string                       | e.g. `My Scooter · 3 Dec 2026, 2:24 pm`      |
| `status`       | `active` \| `completed`      |                                              |
| `startPoint`   | `{ latitude, longitude, at, accuracyMeters, fixType }`| first precise position |
| `endPoint`     | same \| null                 | set when the trip/ride completes; for a ride it is also where the vehicle is now parked |
| `startTime`, `endTime` | date                 |                                              |
| `distanceCm`   | number                       | sum of stored movements                      |
| `pointCount`   | number                       | samples in `location_history`                |
| `maxSpeedKmh`  | number                       |                                              |
| `trail`        | array                        | only on trips migrated from the old format   |

Tracking trip lifecycle (owner/admin streams a vehicle):

- **Starts** on the first streamed packet of a vehicle with no active trip.
- **Completes** when the phone taps *Stop streaming* or leaves the app, when the vehicle has been
  offline for 2 minutes, or when the server restarts.
- Trips with fewer than 2 samples are discarded as noise.

Ride lifecycle (a user takes a shared vehicle, no destination):

1. The user finds the nearest available vehicle (`GET /api/vehicles/nearby?rideable=true`, sorted
   nearest first) and walks to it.
2. **Take** (`POST /api/rides`): allowed only within `PICKUP_RADIUS_METERS` (default 50 m, plus the
   GPS accuracy of both fixes) of the vehicle. The vehicle is claimed atomically: one rider at a
   time, one ride per user. `availability` becomes `in_use`; the ride's `startPoint` is the
   rider's precise position.
3. **Ride**: the rider's phone streams every position change. Only the rider's phone may report the
   vehicle's position. Screen off, signal loss or a server restart **pause** the ride; they never end it.
4. **End anywhere** (`POST /api/rides/:id/end`): the rider's final precise position becomes the
   ride's `endPoint` **and** the vehicle's last point (its new parked spot), and the vehicle is
   `available` again. Admins can end any ride (last known position is used).
5. Rides are never discarded or deleted by riders: they are the usage record.

Indexes: `tripId` (unique), `{ vehicleId, startTime }`, `{ ownerUserId, startTime }`,
`{ riderUserId, startTime }`, `status`.

## 6. `user_live_points` — one document per user, their phone's latest position

Written while the user is logged in with the mobile app open (`POST /api/me/location`).

| Field              | Type            | Notes                                                  |
|--------------------|-----------------|--------------------------------------------------------|
| `userId`           | string          | unique, → `users.userId`                               |
| `sessionId`        | string          | `ses_…`; a new session starts after 5 min without data |
| `location`         | GeoJSON Point   |                                                        |
| `latitude`, `longitude` | number     | full doubles                                           |
| `accuracyMeters`, `speedKmh`, `headingDeg`, `fixType` | | `fixType` `network` = Wi-Fi/cell estimate |
| `gnss`             | object \| null  | `{ source, satellitesUsed, satellitesVisible, meanCn0, altitude }` |
| `isOnline`         | bool            | false when the app closes, or after 20 s without data  |
| `sessionStartedAt`, `updatedAt` | date |                                                    |

Indexes: `userId` (unique), `location` (2dsphere), `isOnline`.

## 7. `user_location_history` — the path each user walked/rode

Same position fields plus `userId`, `sessionId`, `recordedAt`. A sample is stored when the user
moved by the accuracy-based step (5 cm – 0.5 m), at least every 15 s, and when the app closes.

Indexes: `{ userId, recordedAt }`, `{ sessionId, recordedAt }`.

## Migration from the first version

The first version stored trips as `{ id, title, deviceName, trail: [...] }`. On start-up these are
converted in place to the structure above (`tripId = id`, start and end points taken from the
trail, `vehicleId = 'legacy'`), and the trail is kept so they can still be replayed.
