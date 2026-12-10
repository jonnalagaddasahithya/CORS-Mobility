// Rough local preview: each slide's <section> with deck.css at 1920x1080; /_blob ids map to local screenshots.
const fs = require('fs'), path = require('path');
const { chromium } = require('playwright-core');
const P = path.resolve(__dirname, '../project');
const MAP = { aeb7cdf2cc3ab839d19ac23b3fa0bf8c:'login', d98bf008b8360aeae4fe263292f400fd:'admin-overview', d164bb2c119efe8e5dcb4aac29ee0b3a:'admin-livemap', '0a16e960a235e8341f5ead2d52dafe75':'admin-vehicles', f8d2dda282a60d581196516e819d341f:'admin-replay', '1d41abb9f261873accc14657b278ca7a':'admin-trips', '060ec39739b2b9363f819966868b8f42':'admin-accuracy', '4fc352cd1988c8b8e9e3e7811b13f716':'admin-accuracy-results', f6e61d32cb6695a215f5c1e37d1f3022:'rider-nearby', '2ec05baf23f13527af7333b77cf24b41':'rider-trips' };
const deck = JSON.parse(fs.readFileSync(path.join(P, 'deck.json'), 'utf8'));
const css = fs.readFileSync(path.join(P, 'deck.css'), 'utf8');
const only = process.argv.slice(2);
(async () => {
  const b = await chromium.launch({ executablePath: path.join(process.env.LOCALAPPDATA, 'ms-playwright/chromium-1234/chrome-win64/chrome.exe') });
  const pg = await b.newPage({ viewport: { width: 1920, height: 1080 } });
  for (const id of deck.order) {
    if (only.length && !only.includes(id)) continue;
    let html = fs.readFileSync(path.join(P, 'slides', id + '.html'), 'utf8').replace(/<aside>[\s\S]*?<\/aside>/, '');
    html = html.replace(/\/_blob\/(\w+)/g, (m, k) => 'file:///' + path.resolve(__dirname, '../screens', MAP[k] + '.jpg').replace(/\\/g, '/'));
    const fonts = Object.values(deck.faces).map((f) => `<link rel="stylesheet" href="${f.href}">`).join('');
    const doc = `<html><head>${fonts}<style>*{animation:none!important} body{margin:0} section{position:relative;width:1920px;height:1080px;box-sizing:border-box;overflow:hidden} ${css}</style></head><body>${html}</body></html>`;
    const f = path.join(__dirname, 'tmp.html'); fs.writeFileSync(f, doc);
    await pg.goto('file:///' + f.replace(/\\/g, '/')); await pg.waitForTimeout(1200);
    const over = await pg.evaluate(() => { const s = document.querySelector('section').getBoundingClientRect(); return [...document.querySelectorAll('section *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.bottom > s.bottom - 40 || r.right > s.right - 40); }).map(e => e.tagName + '.' + e.className + ' ' + Math.round(e.getBoundingClientRect().bottom)).slice(0, 4); });
    await pg.screenshot({ path: path.resolve(__dirname, '../preview', id + '.jpg'), type: 'jpeg', quality: 60 });
    console.log(id, over.length ? 'NEAR EDGE: ' + over.join(' | ') : 'ok');
  }
  await b.close();
})();
