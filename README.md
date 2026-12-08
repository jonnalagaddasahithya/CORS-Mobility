# CorsMobility: EV fleet tracking POC

A proof of concept for tracking a shared fleet of **e-bikes and e-cycles** with phone GNSS, built
towards centimetre-level positioning for autonomous e-bikes using CORS (RTK) corrections.

It has three parts:

| Part | Where | What it does |
|------|-------|--------------|
| **Mobile app** | `App.tsx`, `src/`, `android/` | React Native 0.87 app for riders and admins. Reads the phone's GNSS (native Kotlin module), starts and ends rides, streams the live position, connects to a CORS/NTRIP caster, records raw GNSS for post-processing. |
| **Server** | `server/` | Node.js HTTP API + MongoDB. Users, vehicles, rides, live points, location history, Server-Sent Events. Also serves the web dashboard. |
| **Web dashboard** | `web/` | Same look as the app. Admin live map of all bikes, vehicles, users, trips with replay, and the 🎯 **Accuracy** report. |

In this POC the **phone carried by a person acts as the e-bike**: the rider walks or rides with the
phone, and its position is the bike's position.

Detailed project documentation (architecture, test results, risks, next steps):
[CorsMobility — Project Documentation](https://claude.ai/artifact/NK2Dqdr7AvVhbB9YZxhEUN).
The database structure is in [`docs/DB_SCHEMA.md`](docs/DB_SCHEMA.md).

---

## How a ride works

1. An admin adds bikes, each with its **bike number** (plate, unique) and type (🏍️ e-bike or
   🚲 e-cycle), and taps **📍 Park here** at the spot where the bike stands.
2. The rider logs in, walks to a bike, **types its bike number** and taps **▶ Start ride**. This only
   works within **50 m** of the bike's parked point (`PICKUP_RADIUS_METERS`, plus the GPS accuracy
   of both fixes). Spaces, dashes and case in the number don't matter.
3. While riding, the phone streams its position. The server stores the last point and the route
   (every 0.5 m with phone GPS, every 5 cm with an RTK fix).
4. **🏁 End ride** works anywhere. The bike is parked at that end point and is available again.
5. The admin sees the rider, bike, start and end points and the whole route.

## Admin live map (web and app)

* Shows **bikes only** (no user pins), each at its exact last point, with its bike number under the
  pin and, while in use, the rider's name.
* Street map only (OpenStreetMap).
* Bike states:

  | State | Meaning |
  |-------|---------|
  | 🟢 **Riding** | In a ride and moving |
  | 🟠 **Paused** | In a ride, not moving |
  | 🔴 **No signal** | In a ride, no position for 10 s (`OFFLINE_AFTER_MS`) |
  | 🔵 **Parked** | Available, not in a ride |
  | 🟣 **Maintenance** | Taken out of service by an admin |

* Search by **bike number or rider** (Enter jumps to the bike); filter by state and type; the count
  chips are clickable filters.

---

## Positioning and accuracy

| Mode | Typical accuracy | Needs |
|------|------------------|-------|
| Phone GNSS (default) | 3–5 m in open sky, worse near buildings/trees | Nothing |
| Phone + CORS corrections (**📡 CORS / RTK**) | Sub-metre to metre on L1-only phones | A CORS/NTRIP account |
| External RTK receiver (Bluetooth) + CORS | 1–2 cm | RTK receiver (e.g. u-blox ZED-F9P / F9R, Unicore UM980) |

Notes from testing on the Galaxy A56:

* It reports carrier phase, but only **L1/E1/B1** signals (no L5), and the phase often slips. Phone
  GNSS alone therefore **cannot** give reliable centimetre positions, and can put you on the wrong
  side of the road.
* Centimetre positioning for an autonomous e-bike needs **RTK hardware on the bike** (dual-band
  receiver + antenna, ideally with an IMU) and CORS corrections. The app and server already accept
  `fixType: 'rtk_fixed' | 'rtk_float'` positions with cm accuracy.
* The nearest free NTRIP station found was about 330 km away, which is too far. Use a local CORS
  account (for example the Tirupati CORS network). **Enter the CORS password in the app yourself**;
  never put it in code, chat or files.

### Raw GNSS recording (for post-processing)

In the app: **📡 CORS / RTK → Raw GNSS recorder → ⏺ Start**, walk, **⏹ Stop**. The status shows how
many signals have carrier phase and how much CORS data was saved.

Files are written on the phone to
`Android/data/com.corsmobilityapp/files/gnss_logs/`:

* `gnss_log_<date>.txt`: GnssLogger format (`Raw,` and `Fix,` rows)
* `gnss_log_<date>.rtcm3`: CORS corrections received during the log (if connected)

Copy them to the laptop (USB, email, Drive), then:

```powershell
node tools/gnss/gnsslog2rinex.js ..\gnss_logs\gnss_log_20261204_183721.txt   # → .obs (RINEX 3.03) + _phone_fixes.csv
node tools/gnss/phasecheck.js ..\gnss_logs\gnss_log_20261204_183721.txt      # carrier-phase arcs, cycle slips, C/N0
```

The `.obs` file plus the CORS base data can be post-processed with RTKLIB (RTKPOST) to measure
what accuracy is reachable.

### 🎯 Accuracy report (admin web)

Measures how far a recorded ride was from where the rider really walked.

1. Open the dashboard as admin → **🎯 Accuracy**.
2. Tick one or more rides (each gets its own colour).
3. Mark the true path: **Path** mode (click points along the line you walked) or **Point** mode
   (a single surveyed point you stood on).
4. Optional: tick **Side of road** and enter the distance from your line to the road centre, to get
   the *wrong side %*.
5. Trim the start/end seconds if needed. Read the results, or **Export CSV**.

| Metric | Meaning |
|--------|---------|
| Median / p95 / max error | Distance of each point from the true path |
| Within 1 / 3 / 5 m | Share of points inside that distance |
| Shift | Average offset (bias) and its direction |
| Wander | Spread of points around their own centre (RMS) |
| Cross-track | Signed side offset (left +, right −) |
| Wrong side % | Points on the other side of the road centre |

The true path is saved in the browser (`localStorage`), so it can be reused for later rides on the
same route.

---

## Run it (laptop)

Requires **Node.js ≥ 22.11** and **MongoDB** running locally (or set `MONGODB_URI`).

```powershell
npm install
npm run server      # API + web dashboard on http://localhost:3000
```

Settings come from environment variables; see [`.env.example`](.env.example):

| Variable | Default | Meaning |
|----------|---------|---------|
| `MONGODB_URI` / `DB_NAME` | `mongodb://localhost:27017/cors_mobility` / `cors_mobility` | Database |
| `PORT` | `3000` | HTTP port |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME` | see `.env.example` | First admin, created only if there is no admin yet. **Change the password after first login.** |
| `JWT_SECRET` | random, kept in `server/.jwt-secret` | Login token signing |
| `TOKEN_TTL_SECONDS` | `604800` (7 days) | Login lifetime |
| `PICKUP_RADIUS_METERS` | `50` | How close a rider must be to start a ride |
| `OFFLINE_AFTER_MS` | `10000` | No position for this long = no signal |
| `CLOSE_TRIP_AFTER_MS` | `120000` | Auto-close an idle tracking trip |

### Reach the server from the phone anywhere (tunnel)

The phone can use mobile data via a Cloudflare quick tunnel:

```powershell
& "$env:LOCALAPPDATA\cloudflared\cloudflared.exe" tunnel --no-autoupdate --protocol http2 --url http://localhost:3000
```

It prints a `https://<random-words>.trycloudflare.com` address. Put it in the app's **Server
address** field and open it in a browser for the dashboard.

* The address **changes every time the tunnel restarts** (and if the laptop's internet drops, the
  old one stops working). Enter the new one in the app.
* The laptop must stay on with the server and tunnel running during tests.
* The tunnel makes the server public: keep the admin password strong.

On the same Wi-Fi you can use the laptop's IP instead, e.g. `192.168.1.23:3000`.

---

## Build the Android app

Needs Android Studio (SDK), **JDK 17**, and a phone with USB or wireless debugging.

The project path contains a space, which breaks the native build, so build from a `subst` drive:

```powershell
# 1. Bundle the JavaScript (from the project folder)
npx react-native bundle --platform android --dev false --entry-file index.js --bundle-output android\app\src\main\assets\index.android.bundle --assets-dest "$env:TEMP\cors-bundle-assets" --reset-cache

# 2. Build the release APK from X:
if (-not (Test-Path X:\)) { subst X: (Get-Location).Path }
$env:JAVA_HOME = 'C:\Program Files\Microsoft\jdk-17.0.21.103-hotspot'
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
Set-Location X:\android
.\gradlew.bat app:assembleRelease -PreactNativeArchitectures=arm64-v8a --console=plain

# 3. Install
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" install -r --user 0 X:\android\app\build\outputs\apk\release\app-release.apk
```

For development with live reload instead: `npm start` and `npm run android`.

**Updating the phone without a USB cable:** turn on *Developer options → Wireless debugging*, pair
once with `adb pair <ip:port>` on the same Wi-Fi, then `adb connect <ip:port>` and install as above.
Or copy the APK to the phone and install it (allow *install unknown apps*).

Changes to `web/` or `server/` need no app rebuild, only a server restart (web: a browser refresh).

---

## Field test checklist (no USB needed)

1. Laptop: server and tunnel running; check `https://<tunnel>/api/health` returns `"status":"ok"`.
2. Phone: set **Server address** to the tunnel URL; the status pill shows **Online**.
3. Go outside under open sky and wait ~30 s for a GPS fix (accuracy should drop below ~5 m;
   70–100 m means it's still a Wi-Fi/cell estimate).
4. Admin: make sure the bike is **Shared**, **available** and parked near you.
5. Rider: type the bike number, **▶ Start ride**, optionally **⏺ Start** the raw recorder.
6. Walk 3–5 minutes along **one side** of a straight road. Note the side and the distance to the
   road centre.
7. **🏁 End ride**.
8. Dashboard → Live map: the route and end point show. Dashboard → 🎯 Accuracy: draw the true path
   and read the numbers.

---

## Project layout

```
App.tsx, index.js            App entry
src/screens/                 Auth, UserHome, Ride, Map, AdminDashboard
src/components/              FleetMapView (Leaflet in a WebView), CorsSettingsPanel, GnssSkyPanel, …
src/hooks/                   useDeviceLocation, useLiveTracking, usePrecisePosition
src/services/                api, PhoneGnssService, NtripClientService, BluetoothRTKService,
                             NmeaParser, PositionEngine, SessionStore, SettingsStore
android/app/src/main/java/com/corsmobilityapp/gnss/
                             GnssModule.kt (GNSS + raw measurements), RawGnssRecorder.kt
server/                      index.js, http.js, api.js, auth.js, db.js, tracking.js, userTracking.js
web/                         index.html, app.js, styles.css (served by the server)
shared/vehicleTypes.js       The two vehicle types (e-bike, e-cycle)
tools/gnss/                  gnsslog2rinex.js, phasecheck.js
docs/DB_SCHEMA.md            Database collections and fields
```

## API overview

JSON under `/api`. Send `Authorization: Bearer <token>` except where marked public.

| Method | Path | Who |
|--------|------|-----|
| GET | `/api/health`, `/api/vehicle-types` | public |
| POST | `/api/auth/register`, `/api/auth/login` | public |
| GET/PUT | `/api/auth/me` | logged in |
| GET | `/api/vehicles` | admin: all · user: own |
| POST | `/api/vehicles` `{ name, type, plateNumber }` | admin |
| GET | `/api/vehicles/nearby?lat=&lng=&radiusKm=&onlineOnly=&rideable=&type=` | logged in |
| GET/PUT/DELETE | `/api/vehicles/:id` (`isShared`, `availability: available\|maintenance`) | admin or owner |
| POST | `/api/vehicles/:id/park` `{ position }` | admin or owner |
| GET | `/api/vehicles/:id/history?from=&to=&limit=` | admin or owner |
| POST | `/api/rides` `{ plateNumber, position }` (start; within 50 m) | logged in |
| GET | `/api/rides/current` · `/api/rides` | rider (admin: all) |
| POST | `/api/rides/:id/end` `{ position }` (end anywhere) | rider, or admin |
| POST | `/api/location` `{ vehicleId, position: { latitude, longitude, accuracyMeters, fixType }, isStreaming }` | the rider (or admin/owner) |
| GET | `/api/trips?vehicleId=&status=` · `/api/trips/:id` (with trail) | admin: all · user: own |
| DELETE | `/api/trips/:id` | admin or owner |
| POST | `/api/me/location` `{ position, isActive }` | logged in |
| GET | `/api/admin/live-users` · `/api/admin/users/:id/track` | admin |
| GET | `/api/stream?token=` (Server-Sent Events: `vehicle_update`, `user_update`) | logged in |
| GET | `/api/admin/stats` | admin |
| GET/POST | `/api/admin/users` · PUT/DELETE `/api/admin/users/:id` | admin |

## Tests

```powershell
npx jest          # unit tests
npx tsc --noEmit  # type check
```

## Known limits of the POC

* Phone-only positioning is metre-level; centimetre accuracy needs RTK hardware on the bike.
* The quick tunnel has no uptime guarantee and a new address on each restart. For a longer pilot,
  use a named Cloudflare tunnel or a hosted server.
* Only one admin-defined fleet; no payments, bookings or bike locks.
