/* eslint-env node */
// server/index.js
// CorsMobility server: REST API + live SSE stream + static web dashboard.
// Only dependency is the MongoDB driver; HTTP, routing, auth and hashing use Node built-ins.

const http = require('http');
const fs = require('fs');
const path = require('path');

const { connectDB } = require('./db');
const { handleApi } = require('./api');
const tracking = require('./tracking');
const userTracking = require('./userTracking');

const PORT = Number(process.env.PORT) || 3000;
const WEB_ROOT = path.join(__dirname, '..', 'web');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const filePath = path.normalize(path.join(WEB_ROOT, rel));
  // Block path traversal outside web/.
  if (!filePath.startsWith(WEB_ROOT + path.sep) && filePath !== WEB_ROOT) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, content) => {
    if (err) {
      // Single-page app: unknown non-file routes fall back to index.html.
      if (err.code === 'ENOENT' && !path.extname(filePath)) {
        return serveStatic(req, res, '/');
      }
      res.writeHead(err.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/html' });
      res.end(err.code === 'ENOENT' ? '<h1>404 Not Found</h1>' : `Server Error: ${err.code}`);
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
    res.end(content);
  });
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url);
    return;
  }
  serveStatic(req, res, url.pathname);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`❌ Port ${PORT} is already in use — the server is probably already running in another terminal.`);
    console.error('   Stop it with Ctrl+C there, or start this one on another port:  $env:PORT=3001; npm run server');
    process.exit(1);
  }
  throw err;
});

async function start() {
  const ok = await connectDB();
  if (ok) {
    await tracking.resetLiveStateOnStartup();
    tracking.startWatchdog();
    await userTracking.resetUserLiveStateOnStartup();
    userTracking.startUserWatchdog();
  }
  server.listen(PORT, '0.0.0.0', () => {
    console.log('====================================================');
    console.log('🚀 CorsMobility server running');
    console.log(`📊 Web dashboard:  http://localhost:${PORT}`);
    console.log(`📱 Mobile app:     use <YOUR-LAPTOP-IP>:${PORT} as the server address`);
    console.log('====================================================');
  });
}

start();
