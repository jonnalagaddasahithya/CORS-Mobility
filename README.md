# CORS Mobility: EV fleet tracking POC

A proof of concept for tracking a shared fleet of **e-bikes and e-cycles**, built towards
centimetre-level positioning for autonomous e-bikes using CORS (RTK) corrections.

| Part | Where | What it does |
|------|-------|--------------|
| **Mobile app** | `App.tsx`, `src/`, `android/` | React Native 0.87 app for riders and admins. Reads the phone's GNSS (native Kotlin module), starts and ends rides, streams the live position, connects to a CORS/NTRIP caster, records raw GNSS for post-processing. |
| **Server** | `server/` | Node.js HTTP API + MongoDB. Users, vehicles, rides, live points, location history, Server-Sent Events. Also serves the web dashboard. |
| **Web dashboard** | `web/` | Same look as the app. Admin live map of all bikes, vehicles, users, trips with replay, and the 🎯 **Accuracy** report. |

In this POC the **phone carried by a person acts as the e-bike**: the rider walks or rides with the
phone, and its position is the bike's position.

More documentation:

* [`docs/WORKFLOW.md`](docs/WORKFLOW.md): the detailed step-by-step workflow (setup, admin, rider,
  tracking, accuracy checks, troubleshooting).
* [`docs/DB_SCHEMA.md`](docs/DB_SCHEMA.md): database collections and fields.
* [Project documentation for the lead](https://claude.ai/artifact/NK2Dqdr7AvVhbB9YZxhEUN):
  architecture, test results, risks and roadmap.

---

# Architecture

```mermaid
flowchart LR
    subgraph Phone["📱 Mobile app (Android, React Native)"]
        GNSS["GnssModule.kt<br/>GPS + raw measurements"]
        ENGINE["PositionEngine<br/>jitter filter, fix type"]
        UI["Screens<br/>Ride · Map · Admin"]
        NTRIP["NtripClient<br/>CORS corrections"]
        REC["RawGnssRecorder<br/>GnssLogger + RTCM files"]
    end

    CORS[("📡 CORS caster<br/>Tirupati, NTRIP")]
    TUNNEL["☁️ Cloudflare tunnel<br/>public HTTPS"]

    subgraph Laptop["💻 Laptop / server"]
        API["Node.js server<br/>REST API /api"]
        TRACK["Tracking<br/>bike states, rides, routes"]
        SSE["Server-Sent Events<br/>/api/stream"]
        DB[("MongoDB<br/>cors_mobility")]
        WEBFILES["Static web files<br/>web/"]
    end

    WEB["🖥️ Web dashboard (browser)<br/>Live map · Trips · Accuracy"]
    TOOLS["🛠️ tools/gnss<br/>RINEX converter, phase check"]
    RTK["🚲 RTK receiver on bike<br/>(future)"]

    GNSS --> ENGINE --> UI
    CORS -- RTCM --> NTRIP --> ENGINE
    GNSS --> REC
    UI <-- HTTPS --> TUNNEL <-- HTTP --> API
    API --> TRACK --> DB
    TRACK --> SSE --> WEB
    SSE --> UI
    WEBFILES --> WEB
    REC -. log files .-> TOOLS
    CORS -. corrections .-> RTK
    RTK -. cm positions .-> API
```

| Layer | Component | Technology | Code |
|-------|-----------|------------|------|
| Phone | Native GNSS | Kotlin, Android `LocationManager` (GPS provider) and `GnssMeasurements` | `android/app/src/main/java/com/corsmobilityapp/gnss/` |
| Phone | App logic and screens | React Native 0.87, TypeScript; map = Leaflet in a WebView | `App.tsx`, `src/` |
| Phone | Corrections | NTRIP client over TCP (`react-native-tcp-socket`); Bluetooth RTK receiver (`react-native-ble-plx`) | `src/services/NtripClientService.ts`, `BluetoothRTKService.ts` |
| Network | Public access | Cloudflare quick tunnel (HTTPS → `localhost:3000`) | `cloudflared` |
| Server | API and tracking | Node.js `http` server, JWT login, scrypt password hashes | `server/` |
| Server | Live updates | Server-Sent Events (`vehicle_update`, `user_update`) | `server/http.js`, `server/tracking.js` |
| Data | Database | MongoDB 8 with schema validators and 2dsphere indexes | `server/db.js`, [`docs/DB_SCHEMA.md`](docs/DB_SCHEMA.md) |
| Web | Dashboard | Plain HTML/CSS/JavaScript, Leaflet, OpenStreetMap tiles | `web/` |
| Tools | GNSS post-processing prep | Node.js scripts | `tools/gnss/` |
| Shared | Vehicle types | One list used by app, server and web | `shared/vehicleTypes.js` |

### How one position travels

```mermaid
sequenceDiagram
    participant P as Phone (rider)
    participant S as Server
    participant D as MongoDB
    participant W as Admin dashboard
    P->>S: POST /api/rides {plateNumber, position}
    S->>D: check bike, 50 m rule, mark in_use, create ride
    S-->>W: vehicle_update (Riding)
    loop every position change
        P->>S: POST /api/location {position, fixType, accuracy}
        S->>D: update last point, store route sample (0.5 m / 5 cm step)
        S-->>W: vehicle_update (pin moves)
    end
    P->>S: POST /api/rides/:id/end {position}
    S->>D: save end point, park bike there, available
    S-->>W: vehicle_update (Parked)
```

---

# Execution commands

All commands are for **Windows PowerShell**, run from the project folder unless noted:

```powershell
cd "C:\Users\j.sahithya\Downloads\CorsMobilityApp 1\CorsMobilityApp"
```

### Prerequisites (once)

| Tool | Version used | Check |
|------|--------------|-------|
| Node.js | ≥ 22.11 (tested on 24) | `node --version` |
| MongoDB | 8.x, installed as the Windows service **MongoDB** (starts automatically) | `Get-Service MongoDB` |
| JDK | 17 (`C:\Program Files\Microsoft\jdk-17.0.21.103-hotspot`) | `& "C:\Program Files\Microsoft\jdk-17.0.21.103-hotspot\bin\java.exe" -version` |
| Android SDK | via Android Studio, in `%LOCALAPPDATA%\Android\Sdk` | `& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" version` |
| cloudflared | in `%LOCALAPPDATA%\cloudflared` | `& "$env:LOCALAPPDATA\cloudflared\cloudflared.exe" --version` |
| Git | in `%LOCALAPPDATA%\Programs\Git` | `git --version` |

### 1. Install dependencies (once, and after `package.json` changes)

```powershell
npm install
```

### 2. Start the database (only if it is stopped)

```powershell
Start-Service MongoDB
```

### 3. Start the server (terminal 1, keep open)

```powershell
npm run server
```

Check it: open `http://localhost:3000/api/health` → `{"status":"ok","database":"connected"}`.
The web dashboard is at `http://localhost:3000`.

Optional settings for this terminal session, before `npm run server` (see [`.env.example`](.env.example)):

```powershell
$env:PORT = '3000'
$env:PICKUP_RADIUS_METERS = '50'
```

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

### 4. Start the tunnel so the phone can reach the server (terminal 2, keep open)

```powershell
& "$env:LOCALAPPDATA\cloudflared\cloudflared.exe" tunnel --no-autoupdate --protocol http2 --url http://localhost:3000
```

Copy the printed `https://<random-words>.trycloudflare.com` address into the app's **Server address**.
Check it from any browser: `https://<random-words>.trycloudflare.com/api/health`.

* The address **changes every time the tunnel restarts**, and stops working if the laptop's
  internet drops: restart this command and enter the new address in the app.
* On the same Wi-Fi you can use the laptop's IP instead, e.g. `192.168.1.23:3000`.
* The tunnel makes the server public: keep the admin password strong.

### 5. Build the Android app (after app code changes)

The project path contains a space, which breaks the native build, so the build runs from a `subst`
drive `X:`.

```powershell
# 5a. Bundle the JavaScript into the app
npx react-native bundle --platform android --dev false --entry-file index.js --bundle-output android\app\src\main\assets\index.android.bundle --assets-dest "$env:TEMP\cors-bundle-assets" --reset-cache

# 5b. Build the release APK
if (-not (Test-Path X:\)) { subst X: (Get-Location).Path }
$env:JAVA_HOME = 'C:\Program Files\Microsoft\jdk-17.0.21.103-hotspot'
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
Set-Location X:\android
.\gradlew.bat app:assembleRelease -PreactNativeArchitectures=arm64-v8a --console=plain
Set-Location "C:\Users\j.sahithya\Downloads\CorsMobilityApp 1\CorsMobilityApp"
```

The APK is at `android\app\build\outputs\apk\release\app-release.apk`.

### 6. Install the app on the phone

With USB (USB debugging on):

```powershell
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" devices
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" install -r --user 0 X:\android\app\build\outputs\apk\release\app-release.apk
```

Without USB (phone and laptop on the same Wi-Fi; phone: *Developer options → Wireless debugging*):

```powershell
$adb = "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
& $adb pair <phone-ip>:<pairing-port>      # once; enter the pairing code shown on the phone
& $adb connect <phone-ip>:<port>
& $adb install -r --user 0 X:\android\app\build\outputs\apk\release\app-release.apk
```

Or copy `app-release.apk` to the phone (Drive, email) and open it there (allow *install unknown apps*).

Development mode with live reload instead of steps 5–6:

```powershell
npm start            # terminal A: Metro bundler
npm run android      # terminal B: build, install and launch the debug app
```

### 7. Run the tests

```powershell
npx jest             # unit tests
npx tsc --noEmit     # TypeScript type check
npm run lint         # ESLint
```

### 8. Work with raw GNSS logs

```powershell
# Pull logs from the phone (USB or wireless adb)
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" pull /sdcard/Android/data/com.corsmobilityapp/files/gnss_logs ..\gnss_logs

# Convert to RINEX 3.03 and check the carrier phase
node tools/gnss/gnsslog2rinex.js ..\gnss_logs\gnss_log_<date>.txt
node tools/gnss/phasecheck.js ..\gnss_logs\gnss_log_<date>.txt
```

### 9. Save and share code changes (Git)

```powershell
git status
git add .
git commit -m "Describe what changed"
git push
```

The code is on GitHub (private): `https://github.com/jonnalagaddasahithya/CORS-Mobility`.

### 10. Stop everything

* Server and tunnel: press **Ctrl+C** in their terminals.
* Remove the build drive (optional): `subst X: /D`

---

# 1. Current development

Everything in this part is built and working today.

## 1.1 The whole workflow

```
 Laptop setup ──► Admin adds and parks bikes ──► Rider starts a ride ──► Live tracking
                                                                              │
 Accuracy check ◄── Admin reviews the ride ◄── Rider ends the ride anywhere ◄─┘
```

1. **Setup (laptop):** start MongoDB, the server (`npm run server`) and the Cloudflare tunnel. Install
   the app on the phone and enter the tunnel address as the **Server address**.
2. **Admin adds bikes:** each with a name, type (🏍️ e-bike or 🚲 e-cycle) and its **bike number**
   (plate, unique). Standing at each bike, the admin taps **📍 Park here** to save its exact spot.
3. **Rider starts a ride:** logs in, walks to a bike, **types its bike number** and taps
   **▶ Start ride**. This only works within **50 m** of the bike's parked point
   (`PICKUP_RADIUS_METERS`, plus the GPS accuracy of both fixes). Spaces, dashes and case don't
   matter. Nobody else can take the bike now.
4. **Live tracking:** while riding, the phone streams its position. The server stores the bike's
   last point and the route (every 0.5 m with phone GPS, every 5 cm with an RTK fix) and pushes live
   updates to the admin map.
5. **Rider ends the ride anywhere:** **🏁 End ride** saves the exact end point. The bike is parked
   there and is available to the next rider.
6. **Admin reviews:** the rider, bike, start and end points, route, distance and times, with replay
   and CSV/PDF export.
7. **Accuracy check (admin web):** in **🎯 Accuracy**, draw the path the rider really took and read
   the error, shift and wrong-side-of-road share.
8. **Precision data (optional):** the app's **raw GNSS recorder** saves satellite measurements and
   CORS corrections for post-processing with the tools in `tools/gnss/`.

The detailed version of each step, with screens, checks and fixes for common problems, is in
[`docs/WORKFLOW.md`](docs/WORKFLOW.md).

## 1.2 Admin live map (web and app)

* Shows **bikes only** (no user pins), each at its exact last point, with its bike number under the
  pin and, while in use, the rider's name.
* Street map only (OpenStreetMap).
* Bike states:

  | State | Meaning |
  |-------|---------|
  | 🟢 **Riding** | In a ride and moving (above 1 km/h) |
  | 🟠 **Paused** | In a ride, not moving |
  | 🔴 **No signal** | In a ride, no position for 10 s (`OFFLINE_AFTER_MS`) |
  | 🔵 **Parked** | Available, not in a ride |
  | 🟣 **Maintenance** | Taken out of service by an admin |

* Search by **bike number or rider** (Enter jumps to the bike); filter by state and type; the count
  chips are clickable filters.
* Admins also manage vehicles (add, edit, park, share, maintenance), users (promote, disable,
  delete) and trips (replay, export, end any ride).

## 1.3 Positioning today

| Mode | Typical accuracy | Status |
|------|------------------|--------|
| Phone GNSS | 3–5 m in open sky, worse near buildings/trees | **In use** |
| Phone + CORS corrections (**📡 CORS / RTK** panel) | Sub-metre to metre on L1-only phones | Built; waiting for the Tirupati CORS account |
| RTK receiver on the bike + CORS | 1–2 cm | Supported by the server and app; no hardware yet |

Findings on the test phone (Samsung Galaxy A56):

* It reports carrier phase, but only on **L1/E1/B1** signals (no L5), and the phase often slips.
  Phone GNSS alone **cannot** give reliable centimetre positions, and can put a rider on the wrong
  side of the road.
* The nearest free NTRIP station found is about 330 km away, too far to use. The plan is the local
  Tirupati CORS network. **The CORS password is entered in the app only**, never in code or files.

## 1.4 Precision tools

### Raw GNSS recording

In the app: **📡 CORS / RTK → Raw GNSS recorder → ⏺ Start**, walk, **⏹ Stop**. Files are written on
the phone to `Android/data/com.corsmobilityapp/files/gnss_logs/`:

* `gnss_log_<date>.txt`: GnssLogger format (`Raw,` and `Fix,` rows)
* `gnss_log_<date>.rtcm3`: CORS corrections received during the log (if connected)

Copy them to the laptop, then:

```powershell
node tools/gnss/gnsslog2rinex.js ..\gnss_logs\gnss_log_20261204_183721.txt   # → .obs (RINEX 3.03) + _phone_fixes.csv
node tools/gnss/phasecheck.js ..\gnss_logs\gnss_log_20261204_183721.txt      # carrier-phase arcs, cycle slips, C/N0
```

The `.obs` file plus the CORS base data can be post-processed with RTKLIB (RTKPOST).

### 🎯 Accuracy report (admin web)

1. Open the dashboard as admin → **🎯 Accuracy**.
2. Tick one or more rides (each gets its own colour).
3. Mark the true path: **Path** mode (click points along the line you walked) or **Point** mode
   (a single surveyed point).
4. Optional: tick **Side of road** and enter the distance from your line to the road centre.
5. Trim the start/end seconds if needed. Read the results, or **Export CSV**.

| Metric | Meaning |
|--------|---------|
| Median / p95 / max error | Distance of each point from the true path |
| Within 1 / 3 / 5 m | Share of points inside that distance |
| Shift | Average offset (bias) and its direction |
| Wander | Spread of points around their own centre (RMS) |
| Cross-track | Signed side offset (left +, right −) |
| Wrong side % | Points on the other side of the road centre |

---

# 2. Future development

Planned work, in this order. Nothing in this part is built yet.

| # | Feature | Depends on |
|---|---------|------------|
| 2.1 | Direct CORS data into the system | Tirupati CORS account |
| 2.2 | System to mobile without USB | Stable server address |
| 2.3 | Route and lane tracking | **RTK receiver (router) on the bike**: develop only after it is installed |

## 2.1 Direct CORS data

**Goal:** corrections reach every phone or bike automatically, with no manual steps (no recording,
copying files or post-processing) and no CORS details typed on each phone.

* The **server** connects once to the Tirupati CORS caster with the organisation's account, kept in
  server settings (environment variables), never in code.
* It chooses the nearest base station (mount point) and keeps the connection alive, reconnecting on
  failure.
* It **relays the RTCM corrections** to each logged-in phone or bike over the existing connection.
  Phones use them through the app's current NTRIP pipeline; a bike's RTK receiver uses them to reach
  a centimetre fix.
* The admin dashboard shows the correction status: connected, base station, data age, and how many
  devices have an RTK fix.
* Each stored position keeps its fix type (`gnss`, `dgnss`, `rtk-float`, `rtk-fixed`), so the
  improvement is visible in the Accuracy report.

## 2.2 System to mobile without USB

**Goal:** install, update and test the app with no cable.

* **App updates over the air:** the server hosts the latest APK and its version. The app checks the
  version at start-up and offers **Update**, which downloads and installs it (Android asks once to
  allow installs from this app).
* **Stable server address:** a named Cloudflare tunnel or a hosted server, so the address no longer
  changes and does not need re-entering in the app.
* **Remote diagnostics:** the app reports its version, GNSS status and connection health to the
  server, and raw GNSS logs upload from the phone to the server instead of being copied by hand.
* Until then: Android **Wireless debugging** (pair once over the same Wi-Fi), or copy the APK to the
  phone and install it.

## 2.3 Route and lane tracking (after the RTK router)

**Goal:** check that each bike stays on its assigned route and lane, and track it along that route.

**Develop this only after the RTK receiver (router) is on the bike.** A lane is 1–3 m wide; phone
GNSS at 3–5 m would raise constant false alarms. Centimetre positions make lane checks reliable.

* **Define routes:** the admin draws a route on the map and sets its lane width (corridor).
* **Assign:** a route is attached to a bike or a ride.
* **Live check:** for each position the server computes the distance from the route centre line
  (cross-track) and which side the bike is on, reusing the Accuracy report's calculations.
* **Alerts:** if a bike leaves its lane or route for longer than a set time, the admin map highlights
  it and raises an alert.
* **Tracking along the route:** progress along the route, distance remaining, and the route drawn on
  the live map next to the actual track.
* **Report per ride:** share of time in lane, the biggest deviation, and where the deviations
  happened.

---

# Reference

All run, build, install and test commands are in **Execution commands** near the top. Changes to
`web/` or `server/` need no app rebuild, only a server restart (web: a browser refresh).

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
docs/                        WORKFLOW.md, DB_SCHEMA.md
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

## Known limits of the POC

* Phone-only positioning is metre-level; centimetre accuracy needs RTK hardware on the bike.
* The quick tunnel has no uptime guarantee and a new address on each restart.
* One admin-defined fleet; no payments, bookings or bike locks.
