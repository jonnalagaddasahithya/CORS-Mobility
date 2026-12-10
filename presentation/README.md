# Application demo presentation

Source files for the CORS Mobility demo deck: 16 slides with speaker notes, dark theme,
real app screens in phone frames.

* Finished PowerPoint: [`../CORS Mobility — Application Demo.pptx`](../CORS%20Mobility%20—%20Application%20Demo.pptx)
* Online deck (private, with animations): https://claude.ai/artifact/AMi5ASkLThz6hebWTEgL5z

| Folder | What it holds |
|--------|---------------|
| `project/` | The deck: `deck.json` (slide order, sections, fonts), `deck.css` (theme), `slides/*.html` (one slide each, speaker notes in `<aside>`) |
| `screens/` | Phone-size screenshots (390 × 844, saved at 2×) of the app in mobile view |
| `tools/` | Scripts used to make the screenshots and preview the slides |

## The screenshots use demo data only

They were taken from a **separate throwaway server and database** (`cors_demo_shots`, port 3099),
never from the real fleet. Riders (Asha Reddy, Kiran Rao, Meera Naidu), bikes and rides are made
up; bikes are placed near Tirupati bus station.

## Retake the screenshots

Run from the project folder. The test logins live in a local file `tools/demo-shots.env`, which
git ignores; create it with your own throwaway values:

```text
ADMIN_EMAIL=admin@demo.test
ADMIN_PASSWORD=<any test password>
RIDER_PASSWORD=<any test password>
JWT_SECRET=<any random string>
```

```powershell
cd presentation\tools
npm install
# 1. Start a throwaway server on port 3099 with its own database (keep this terminal open)
Get-Content demo-shots.env | ForEach-Object { $k, $v = $_ -split '=', 2; Set-Item "env:$k" $v }
$env:PORT = '3099'; $env:DB_NAME = 'cors_demo_shots'; $env:MONGODB_URI = 'mongodb://localhost:27017/cors_demo_shots'
node ..\..\server\index.js
```

```powershell
# 2. In a second terminal: seed demo data, log in, capture
cd presentation\tools
node seed-demo.js
node sessions.js
node capture.js .
node capture2.js .
```

Screenshots are written to `tools/shots/` (ignored by git). Shrink them to 780 × 1688 JPEGs for
`screens/`.

## Preview the slides locally

`node tools/preview.js` renders every slide at 1920 × 1080 into `preview/` and flags anything
near the edges. It needs the Chromium that Playwright installs (`npx playwright install chromium`).
Connector lines and shapes (`x-connector`, `x-shape`) are not drawn in this preview.
