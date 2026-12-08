# CORS Mobility: detailed workflow

This is the step-by-step workflow of the POC as it works today, from setting up the laptop to
checking how accurate a ride was. The [README](../README.md) gives the overview and the future
development plan.

In the POC the **phone carried by a person acts as the e-bike**.

```
 A. Laptop setup
        │
 B. Phone setup ──────────────► C. Admin: add and park bikes
                                         │
                                D. Rider: start a ride (bike number, within 50 m)
                                         │
                                E. Live tracking (phone → server → admin map)
                                         │
                                F. Rider: end the ride anywhere
                                         │
                                G. Admin: review the ride
                                         │
                                H. Accuracy check  ──►  I. Precision data (optional)
```

---

## A. Laptop setup (once per test session)

| Step | Action | Check |
|------|--------|-------|
| A1 | Make sure MongoDB is running on the laptop. | `mongodb://127.0.0.1:27017` reachable |
| A2 | In the project folder run `npm run server`. | `http://localhost:3000/api/health` returns `"status":"ok"` and `"database":"connected"` |
| A3 | Start the tunnel: `& "$env:LOCALAPPDATA\cloudflared\cloudflared.exe" tunnel --no-autoupdate --protocol http2 --url http://localhost:3000` | It prints `https://<random-words>.trycloudflare.com` |
| A4 | Open `https://<tunnel>/api/health` in a browser. | Same `"status":"ok"` answer through the tunnel |
| A5 | Keep the laptop on and online for the whole test. | If its internet drops, restart the tunnel (A3) and use the new address |

First run only: the server creates the admin account from `ADMIN_EMAIL` / `ADMIN_PASSWORD`. Log in
and change that password straight away.

## B. Phone setup

| Step | Action | Check |
|------|--------|-------|
| B1 | Install the app (APK). See README → *Execution commands*, steps 5–6. Without a cable: Wireless debugging, or copy the APK to the phone. | App opens on the login screen |
| B2 | On the login screen, set **Server address** to the tunnel address from A3. | The status pill shows **Online** |
| B3 | Allow **location** permission ("While using the app", precise). | The app shows a position |
| B4 | Log in (admin) or register / log in (rider). | Admin sees the admin tabs; rider sees **🚲 Ride** and **📜 My rides** |

## C. Admin: add and park bikes

In the app (**🚲 Vehicles**) or the web dashboard (**🚲 Vehicles**):

1. **Add a bike:** name, type (🏍️ e-bike or 🚲 e-cycle) and **Bike number** (the number written on
   the bike; riders type it to start). Bike numbers are unique.
2. Make sure the bike is **Shared** (riders can take it) and **available** (not maintenance).
3. **Park it:** stand next to the bike with the admin phone, wait for a good fix, and tap
   **📍 Park here**. This saves the bike's exact spot. It appears on the live map as 🔵 **Parked**.

## D. Rider: start a ride

1. Go outside under open sky and wait about 30 seconds for a GPS fix.
   * Accuracy under ~5 m = a satellite fix, good to go.
   * 70–100 m = still a Wi-Fi / mobile-network estimate; wait longer.
2. Walk to the bike. The rider must be **within 50 m** of its parked spot (plus the GPS accuracy of
   both fixes).
3. Open **🚲 Ride**, type the **Bike number** (spaces, dashes and upper/lower case don't matter) and
   tap **▶ Start ride**.
4. The ride screen opens. The bike turns 🟢 **Riding** on the admin map with the rider's name.

If starting fails, the app says why: no bike with that number, the bike is private, under
maintenance or already being ridden, the rider is already on a ride, or the rider is too far away
("You are N m from … Walk to the vehicle").

## E. Live tracking

What happens while the ride is on:

| Where | What |
|-------|------|
| Phone | Reads GNSS (native module), filters jitter, sends each position change to `POST /api/location` |
| Server | Updates the bike's last point; stores a route sample when the bike moved by its accuracy step (0.5 m phone GPS, 5 cm RTK) or at least every 15 s |
| Server | Works out the state: 🟢 Riding (moving > 1 km/h), 🟠 Paused (not moving), 🔴 No signal (no position for 10 s) |
| Admin map | Receives each change live (Server-Sent Events) and moves the bike pin |

Screen off, signal loss or a server restart **pause** the ride; they never end it.

Optional during the ride: **📡 CORS / RTK → Raw GNSS recorder → ⏺ Start** to save raw satellite data
(see I).

## F. Rider: end the ride

1. Tap **🏁 End ride here** and confirm.
2. The exact end point is saved. The bike is parked there, turns 🔵 **Parked**, and is available to
   the next rider.
3. The ride appears in the rider's **📜 My rides** with its start and end points.

An admin can also end any ride (**🏁 End ride** on the bike); the last known position is used.

## G. Admin: review the ride

On the web dashboard (or app):

* **🗺️ Live map:** every bike at its exact last point; search by bike number or rider; filter by
  state and type.
* **📜 Trips:** each ride with rider, bike, start and end points and times, distance, point count and
  top speed. Open a ride to replay its route; export CSV or PDF.
* **📊 Overview:** fleet counts and today's distance.

## H. Accuracy check (web dashboard, admin)

Purpose: measure how far the recorded route was from where the rider really went.

1. During the ride, the rider notes the path taken: which side of the road, and roughly how far from
   the road centre.
2. Open **🎯 Accuracy** and tick the ride (several rides can be compared, each in its own colour).
3. Draw the true path: **Path** mode (click points along the line walked) or **Point** mode (one
   surveyed point stood on).
4. Optional: tick **Side of road** and enter the distance to the road centre.
5. Trim the first/last seconds if the start or end was messy.
6. Read the results, or **Export CSV**.

| Metric | Meaning | Good for phone GNSS |
|--------|---------|---------------------|
| Median / p95 / max error | Distance of each point from the true path | median ≈ 2–4 m |
| Within 1 / 3 / 5 m | Share of points inside that distance | most points within 5 m |
| Shift | Average offset and its direction | small, no fixed direction |
| Wander | Spread around the points' own centre | ≈ 1–3 m |
| Cross-track | Signed side offset (left +, right −) | near 0 |
| Wrong side % | Points across the road centre | 0% |

The true path is saved in the browser, so the same route can be reused for later rides.

## I. Precision data (optional)

1. On the phone: **📡 CORS / RTK → Raw GNSS recorder → ⏺ Start**, walk, **⏹ Stop**. The panel shows
   how many signals have carrier phase and how much CORS data was saved.
2. Files are saved in `Android/data/com.corsmobilityapp/files/gnss_logs/` on the phone. Copy them to
   the laptop (USB, email or Drive).
3. Convert and check:

   ```powershell
   node tools/gnss/gnsslog2rinex.js <path>\gnss_log_<date>.txt   # RINEX 3.03 .obs + _phone_fixes.csv
   node tools/gnss/phasecheck.js <path>\gnss_log_<date>.txt      # carrier-phase arcs, slips, signal strength
   ```

4. With CORS base data for the same time, post-process the `.obs` file in RTKLIB (RTKPOST) to see
   the best accuracy the phone's measurements can reach.

---

## Troubleshooting

| Problem | Cause | Fix |
|---------|-------|-----|
| App shows **Offline** | Wrong server address, or the tunnel stopped (laptop internet dropped) | Check `https://<tunnel>/api/health`; restart the tunnel and enter the new address |
| Position accuracy 70–100 m | Indoors or no satellite fix yet | Go outside under open sky and wait ~30 s |
| "You are N m from … Walk to the vehicle" | Rider more than 50 m (plus accuracy) from the parked spot | Walk closer, or re-park the bike at its real spot |
| "This vehicle is private" or "under maintenance" | Bike not shared, or in maintenance | Admin: make it **Shared** and **available** |
| Bike shows 🔴 No signal | Phone sent nothing for 10 s (no network, app closed) | Reopen the app; the ride continues |
| Route on the wrong side of the road | Phone GNSS error of 3–5 m | Expected without CORS/RTK; measure it in 🎯 Accuracy |
| Web dashboard "fetch failing" | Server or tunnel not running | Restart `npm run server` and the tunnel |

## Roles at a glance

| Role | Can do |
|------|--------|
| **Admin** | Add, edit, park, share, maintain and delete bikes; see the live map; review, replay, export and end any ride; manage users; run accuracy checks |
| **Rider** | Start a ride by bike number near the bike; ride; end anywhere; see own rides |
