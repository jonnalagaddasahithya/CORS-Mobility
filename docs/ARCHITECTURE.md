# CORS Mobility: architecture and project artifacts

How the system is built, and where the project documents and presentation live.
For setup and run commands see the [README](../README.md); for the step-by-step flow see
[WORKFLOW.md](WORKFLOW.md).

---

## Project artifacts

| Artifact | What it holds | Link |
|----------|---------------|------|
| Project documentation for the lead | Architecture, workflow, test results, risks and roadmap | [Open](https://claude.ai/artifact/NK2Dqdr7AvVhbB9YZxhEUN) |
| Application demo presentation | 15 slides with speaker notes: goal, architecture, live demo steps, findings, roadmap, decisions | [Open](https://claude.ai/artifact/AMi5ASkLThz6hebWTEgL5z) |
| Detailed workflow | Setup, admin, rider, tracking, accuracy checks, troubleshooting | [WORKFLOW.md](WORKFLOW.md) |
| Database schema | Collections and fields | [DB_SCHEMA.md](DB_SCHEMA.md) |

The two online artifacts are private; share them from their pages when needed.

---

## Architecture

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
| Data | Database | MongoDB 8 with schema validators and 2dsphere indexes | `server/db.js`, [`docs/DB_SCHEMA.md`](DB_SCHEMA.md) |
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
