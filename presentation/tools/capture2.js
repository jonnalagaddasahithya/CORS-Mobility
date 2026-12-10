// Re-captures the screens that need interaction: rider nearby (own location), trip replay, accuracy report.
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const SP = process.argv[2];
const sessions = JSON.parse(fs.readFileSync(path.join(SP, 'sessions.json'), 'utf8'));
const BASE = 'http://localhost:3099';
const OUT = path.join(__dirname, 'shots');
const CHROME = path.join(process.env.LOCALAPPDATA, 'ms-playwright', 'chromium-1234', 'chrome-win64', 'chrome.exe');
const HERE = { latitude: 13.62875, longitude: 79.41925 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  async function signedIn(who) {
    const c = await browser.newContext({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
      geolocation: HERE, permissions: ['geolocation'],
    });
    await c.addInitScript((s) => localStorage.setItem('cors_session_v2', s), JSON.stringify(sessions[who]));
    const p = await c.newPage();
    await p.goto(BASE);
    await p.waitForSelector('.nav-tab');
    await sleep(1500);
    return [c, p];
  }
  const shot = (p, name) => p.screenshot({ path: path.join(OUT, name + '.png') });

  // Rider: available bikes around the rider's own position
  let [ctx, page] = await signedIn('asha');
  await page.click('.nav-tab[data-page="nearby"]');
  await sleep(1500);
  await page.click('#btnUseMyLocation');
  await sleep(5000);
  await shot(page, 'rider-nearby');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await sleep(800);
  await shot(page, 'rider-nearby-list');
  await ctx.close();

  // Admin: trip replay, then the accuracy report
  [ctx, page] = await signedIn('admin');
  await page.click('.nav-tab[data-page="trips"]');
  await sleep(2500);
  const replay = page.locator('button', { hasText: 'Replay' });
  await replay.last().click();
  await sleep(4000);
  await shot(page, 'admin-replay');

  await page.click('.nav-tab[data-page="accuracy"]');
  await sleep(2500);
  const boxes = page.locator('#accTrips input[type="checkbox"]');
  console.log('accuracy rides listed:', await boxes.count());
  if (await boxes.count()) {
    await boxes.last().check();
    await sleep(2500);
    await page.click('#accModePath');
    // Click along the drawn route (first SVG path in the accuracy map), offset ~2 m to one side.
    const pts = await page.evaluate(() => {
      const svgPath = [...document.querySelectorAll('#accMap path.leaflet-interactive')].sort((a, b) => b.getTotalLength() - a.getTotalLength())[0];
      if (!svgPath) return [];
      const m = svgPath.getScreenCTM();
      const L = svgPath.getTotalLength();
      return [0, 0.25, 0.5, 0.75, 1].map((f) => {
        const q = svgPath.getPointAtLength(L * f);
        return { x: q.x * m.a + q.y * m.c + m.e + 6, y: q.x * m.b + q.y * m.d + m.f + 4 };
      });
    });
    for (const q of pts) {
      await page.mouse.click(q.x, q.y);
      await sleep(400);
    }
    await sleep(2000);
    await shot(page, 'admin-accuracy');
    {
      await page.evaluate(() => document.getElementById('accResults').scrollIntoView({ block: 'start' }));
      await sleep(800);
      await shot(page, 'admin-accuracy-results');
    }
  }
  await ctx.close();
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
