// Captures phone-size screenshots of the CORS Mobility web app from the throwaway demo server.
// Usage: node capture.js <scratchpad-dir>
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const SP = process.argv[2];
const sessions = JSON.parse(fs.readFileSync(path.join(SP, 'sessions.json'), 'utf8'));
const BASE = 'http://localhost:3099';
const OUT = path.join(__dirname, 'shots');
fs.mkdirSync(OUT, { recursive: true });
const CHROME = path.join(process.env.LOCALAPPDATA, 'ms-playwright', 'chromium-1234', 'chrome-win64', 'chrome.exe');
const HERE = { latitude: 13.62875, longitude: 79.41925 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Keep the two live rides moving so they show as Riding.
const env = Object.fromEntries(fs.readFileSync(path.join(SP, 'demo-shots.env'), 'utf8').trim().split(/\r?\n/).map((l) => l.split(/=(.*)/s).slice(0, 2)));
async function login(email, password) {
  const r = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  return (await r.json()).token;
}
let feeding = true;
async function feeder() {
  const riders = [await login('asha@demo.test', env.RIDER_PASSWORD), await login('kiran@demo.test', env.RIDER_PASSWORD)];
  const state = [];
  for (const t of riders) {
    const cur = await (await fetch(BASE + '/api/rides/current', { headers: { Authorization: 'Bearer ' + t } })).json();
    if (cur.ride) state.push({ t, id: cur.ride.vehicle.vehicleId, lat: cur.ride.vehicle.latitude, lng: cur.ride.vehicle.longitude, last: null });
  }
  // Fall back to the vehicles' last points when the ride view has no position.
  const adminV = await (await fetch(BASE + '/api/vehicles', { headers: { Authorization: 'Bearer ' + sessions.admin.token } })).json();
  for (const s of state) {
    const v = adminV.vehicles.find((x) => x.vehicleId === s.id);
    s.lat = s.lat || v.latitude || (v.lastPoint && v.lastPoint.latitude);
    s.lng = s.lng || v.longitude || (v.lastPoint && v.lastPoint.longitude);
  }
  let i = 0;
  while (feeding) {
    for (const s of state) {
      if (!s.lat) continue;
      s.lat += 0.00003;
      s.lng += 0.00002 * Math.cos(i / 4);
      await fetch(BASE + '/api/location', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.t },
        body: JSON.stringify({ vehicleId: s.id, position: { latitude: s.lat, longitude: s.lng, accuracyMeters: 3.2, fixType: 'gps' } }),
      }).catch(() => {});
    }
    i++;
    await sleep(1000);
  }
}

async function phone(browser) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    geolocation: HERE,
    permissions: ['geolocation'],
  });
  return ctx;
}

(async () => {
  const feed = feeder();
  const browser = await chromium.launch({ executablePath: CHROME });

  // Login screen
  let ctx = await phone(browser);
  let page = await ctx.newPage();
  await page.goto(BASE);
  await page.waitForSelector('#loginForm');
  await page.fill('#loginEmail', 'asha@demo.test');
  await sleep(500);
  await page.screenshot({ path: path.join(OUT, 'login.png') });
  await ctx.close();

  async function signedIn(who) {
    const c = await phone(browser);
    await c.addInitScript((s) => localStorage.setItem('cors_session_v2', s), JSON.stringify(sessions[who]));
    const p = await c.newPage();
    await p.goto(BASE);
    await p.waitForSelector('.nav-tab');
    await sleep(1500);
    return [c, p];
  }
  async function tab(p, id, name, wait = 2500) {
    await p.click(`.nav-tab[data-page="${id}"]`);
    await sleep(wait);
    await p.screenshot({ path: path.join(OUT, name + '.png') });
  }

  // Admin
  [ctx, page] = await signedIn('admin');
  await tab(page, 'overview', 'admin-overview');
  await tab(page, 'livemap', 'admin-livemap', 5000);
  await tab(page, 'vehicles', 'admin-vehicles');
  await tab(page, 'trips', 'admin-trips');
  await tab(page, 'accuracy', 'admin-accuracy');
  fs.writeFileSync(path.join(OUT, 'admin-dom.html'), await page.content());
  await ctx.close();

  // Rider
  [ctx, page] = await signedIn('asha');
  await tab(page, 'nearby', 'rider-nearby', 5000);
  await tab(page, 'trips', 'rider-trips');
  await ctx.close();

  await browser.close();
  feeding = false;
  await feed;
  console.log(fs.readdirSync(OUT).join('\n'));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
