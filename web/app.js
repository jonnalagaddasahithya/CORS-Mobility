// web/app.js
// CorsMobility web dashboard: login / register, admin fleet dashboards, user nearby-vehicles view
// with start and end points, trips & history replay. Talks to the REST API in server/api.js.
/* eslint-env browser */
/* global L */
/* eslint-disable no-alert */

(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const SESSION_KEY = 'cors_session_v2';
  const DEFAULT_CENTER = [13.7172, 79.5913];

  const state = {
    token: null,
    user: null,
    types: [],
    typeMap: new Map(),
    statusEmoji: { moving: '🟢', idle: '🟡', offline: '🔴' },
    vehicles: new Map(), // vehicleId -> vehicle view
    users: new Map(), // userId -> live position of that user's phone (admin only)
    focusUserId: null,
    page: null,
    eventSource: null,
    focusVehicleId: null,
    audio: true,
    overspeedSpokenAt: new Map(),
  };

  // ------------------------------------------------------------------ utils

  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtDateTime(d) {
    if (!d) return '—';
    const date = new Date(d);
    return isNaN(date) ? '—' : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  function timeAgo(d) {
    if (!d) return 'never';
    const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
    if (s < 5) return 'just now';
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} d ago`;
  }

  function fmtMeters(m) {
    if (m == null || !isFinite(m)) return '—';
    return m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`;
  }

  function fmtCoord(p) {
    return p ? `${Number(p.latitude).toFixed(5)}, ${Number(p.longitude).toFixed(5)}` : '—';
  }

  function haversine(a, b) {
    const R = 6371000;
    const toRad = (x) => (x * Math.PI) / 180;
    const dLat = toRad(b.latitude - a.latitude);
    const dLon = toRad(b.longitude - a.longitude);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }

  let toastTimer = null;
  function toast(msg, isError = false) {
    const t = $('toast');
    t.textContent = msg;
    t.className = `toast${isError ? ' error' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 3500);
  }

  function speak(text) {
    if (!state.audio || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
    } catch (e) {}
  }

  function typeInfo(id) {
    return state.typeMap.get(id) || { id, label: id, emoji: '⚡' };
  }

  const AVAIL_LABEL = { available: '✅ Available', in_use: '🏍️ In use', maintenance: '🔧 Maintenance' };
  function availChip(v) {
    const a = v.availability || 'available';
    const rider = a === 'in_use' && v.currentRiderName ? ` · ${esc(v.currentRiderName)}` : '';
    return `<span class="status-chip avail-${esc(a)}">${AVAIL_LABEL[a] || esc(a)}${rider}</span>`;
  }

  function statusChip(status) {
    const label = { moving: 'Moving', idle: 'Idle', offline: 'Offline' }[status] || status;
    return `<span class="status-chip status-${esc(status)}">${state.statusEmoji[status] || ''} ${esc(label)}</span>`;
  }

  function showError(el, msg) {
    el.textContent = msg;
    el.classList.toggle('hidden', !msg);
  }

  // ------------------------------------------------------------------ API

  async function api(method, path, body) {
    const res = await fetch(path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try {
      data = await res.json();
    } catch (e) {}
    if (res.status === 401 && state.token) {
      logout('Your session has ended. Please log in again.');
    }
    if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
    return data;
  }

  // ------------------------------------------------------------------ session

  function saveSession() {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ token: state.token, user: state.user }));
  }

  function loadSession() {
    try {
      const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      if (s && s.token && s.user) {
        state.token = s.token;
        state.user = s.user;
        return true;
      }
    } catch (e) {}
    return false;
  }

  function logout(message) {
    state.token = null;
    state.user = null;
    localStorage.removeItem(SESSION_KEY);
    if (state.eventSource) state.eventSource.close();
    state.eventSource = null;
    state.vehicles.clear();
    stopNearbyPolling();
    Object.values(maps).forEach((ctx) => ctx && stopReplay(ctx));
    $('appView').classList.add('hidden');
    $('authView').classList.remove('hidden');
    if (message) toast(message, true);
  }

  // ------------------------------------------------------------------ auth screens

  function setAuthTab(which) {
    $('tabLogin').classList.toggle('active', which === 'login');
    $('tabRegister').classList.toggle('active', which === 'register');
    $('loginForm').classList.toggle('hidden', which !== 'login');
    $('registerForm').classList.toggle('hidden', which !== 'register');
  }

  function renderTypePicker(container, selected, onSelect) {
    container.innerHTML = state.types
      .map(
        (t) =>
          `<button type="button" class="type-option${t.id === selected ? ' selected' : ''}" data-type="${esc(t.id)}">
             <span class="emoji">${t.emoji}</span><span>${esc(t.label)}</span>
           </button>`,
      )
      .join('');
    container.querySelectorAll('.type-option').forEach((btn) => {
      btn.addEventListener('click', () => {
        container.querySelectorAll('.type-option').forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
        onSelect(btn.dataset.type);
      });
    });
  }

  function initAuth() {
    $('tabLogin').addEventListener('click', () => setAuthTab('login'));
    $('tabRegister').addEventListener('click', () => setAuthTab('register'));

    $('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      showError($('loginError'), '');
      const btn = e.submitter;
      if (btn) btn.disabled = true;
      try {
        const data = await api('POST', '/api/auth/login', {
          email: $('loginEmail').value,
          password: $('loginPassword').value,
        });
        $('loginPassword').value = '';
        onLoggedIn(data);
      } catch (err) {
        showError($('loginError'), err.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    $('registerForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      showError($('registerError'), '');
      const body = {
        name: $('regName').value,
        email: $('regEmail').value,
        phone: $('regPhone').value,
        password: $('regPassword').value,
      };
      const btn = e.submitter;
      if (btn) btn.disabled = true;
      try {
        const data = await api('POST', '/api/auth/register', body);
        $('registerForm').reset();
        toast(`Welcome, ${data.user.name}! Your account is ready.`);
        onLoggedIn(data);
      } catch (err) {
        showError($('registerError'), err.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });
  }

  function onLoggedIn(data) {
    state.token = data.token;
    state.user = data.user;
    saveSession();
    startApp();
  }

  // ------------------------------------------------------------------ shell / navigation

  const ADMIN_TABS = [
    ['overview', '📊 Overview'],
    ['livemap', '🗺️ Live map'],
    ['vehicles', '🚲 Vehicles'],
    ['users', '👥 Users'],
    ['trips', '📜 Trips'],
    ['accuracy', '🎯 Accuracy'],
  ];
  const USER_TABS = [
    ['nearby', '🚲 Available bikes'],
    ['trips', '📜 My rides'],
  ];

  function isAdmin() {
    return state.user && state.user.role === 'admin';
  }

  async function startApp() {
    $('authView').classList.add('hidden');
    $('appView').classList.remove('hidden');
    const tabs = isAdmin() ? ADMIN_TABS : USER_TABS;
    $('navTabs').innerHTML = tabs
      .map(([id, label]) => `<button class="nav-tab" data-page="${id}" type="button">${label}</button>`)
      .join('');
    $('navTabs')
      .querySelectorAll('.nav-tab')
      .forEach((b) => b.addEventListener('click', () => showPage(b.dataset.page)));
    $('whoAmI').innerHTML = `${esc(state.user.name)}<span class="role-badge role-${esc(state.user.role)}">${esc(state.user.role)}</span>`;

    try {
      const me = await api('GET', '/api/auth/me');
      state.user = me.user;
      saveSession();
      $('whoAmI').innerHTML = `${esc(state.user.name)}<span class="role-badge role-${esc(state.user.role)}">${esc(state.user.role)}</span>`;
    } catch (e) {
      return; // api() already logged out on 401
    }
    await reloadVehicles();
    connectStream();
    showPage(tabs[0][0]);
  }

  function showPage(page) {
    state.page = page;
    document.querySelectorAll('.page').forEach((p) => p.classList.add('hidden'));
    $(`page-${page}`).classList.remove('hidden');
    $('navTabs')
      .querySelectorAll('.nav-tab')
      .forEach((b) => b.classList.toggle('active', b.dataset.page === page));

    if (page !== 'nearby') stopNearbyPolling();
    if (page === 'overview') renderOverview();
    if (page === 'livemap') {
      ensureMap('adminMap');
      renderLiveMap(true);
    }
    if (page === 'vehicles') renderVehicleTable();
    if (page === 'users') renderUsers();
    if (page === 'trips') renderTrips();
    if (page === 'accuracy') showAccuracy();
    if (page === 'nearby') {
      ensureMap('userMap');
      startNearbyPolling();
    }
  }

  async function reloadVehicles() {
    try {
      const data = await api('GET', '/api/vehicles');
      state.vehicles = new Map(data.vehicles.map((v) => [v.vehicleId, v]));
    } catch (e) {
      toast(e.message, true);
    }
    populateVehicleFilters();
  }

  function populateVehicleFilters() {
    const typeOptions =
      '<option value="">All types</option>' +
      state.types.map((t) => `<option value="${esc(t.id)}">${t.emoji} ${esc(t.label)}</option>`).join('');
    ['liveFilterType', 'vehicleFilterType'].forEach((id) => {
      const el = $(id);
      const prev = el.value;
      el.innerHTML = typeOptions;
      el.value = prev;
    });
    const tf = $('tripFilterVehicle');
    const prev = tf.value;
    tf.innerHTML =
      '<option value="">All vehicles</option>' +
      [...state.vehicles.values()]
        .map((v) => `<option value="${esc(v.vehicleId)}">${v.emoji} ${esc(v.name)}</option>`)
        .join('');
    tf.value = prev;
  }

  // ------------------------------------------------------------------ live stream (SSE)

  function setLiveBadge(live, text) {
    $('liveBadge').className = `status-pill ${live ? 'live' : 'offline'}`;
    $('liveBadgeText').textContent = text;
  }

  function connectStream() {
    if (state.eventSource) state.eventSource.close();
    const es = new EventSource(`/api/stream?token=${encodeURIComponent(state.token)}`);
    state.eventSource = es;
    es.onopen = () => setLiveBadge(true, 'Live');
    es.onerror = () => {
      setLiveBadge(false, 'Reconnecting…');
      // If the token expired the server answers 401 and EventSource keeps retrying; check once.
      api('GET', '/api/auth/me').catch(() => {});
    };
    es.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch (e) {
        return;
      }
      handleStreamMessage(msg);
    };
  }

  let overviewRefreshTimer = null;
  function handleStreamMessage(msg) {
    if (msg.type === 'snapshot') {
      msg.vehicles.forEach((v) => state.vehicles.set(v.vehicleId, v));
      (msg.users || []).forEach((u) => state.users.set(u.userId, u));
      refreshLiveViews();
      return;
    }
    if (msg.type === 'user_update' && msg.user) {
      const prev = state.users.get(msg.user.userId);
      state.users.set(msg.user.userId, { ...(prev || {}), ...msg.user, name: msg.user.name || (prev && prev.name) });
      // People are not shown on the admin map (bikes only), so a user logging in or out changes nothing there.
      if (state.page === 'overview') scheduleOverviewRefresh();
      return;
    }
    if (msg.type === 'vehicle_update') {
      const v = state.vehicles.get(msg.vehicleId);
      if (!v) {
        reloadVehicles().then(refreshLiveViews);
        return;
      }
      const prevStatus = v.status;
      v.lastPoint = msg.lastPoint;
      v.status = msg.status;
      v.statusEmoji = state.statusEmoji[msg.status];
      if (msg.availability) v.availability = msg.availability;
      announce(v, prevStatus);
      refreshLiveViews(msg.vehicleId);
      return;
    }
    if (msg.type === 'ride_started' || msg.type === 'ride_ended') {
      // Reload so the rider's name and availability are current everywhere.
      reloadVehicles().then(refreshLiveViews);
      if (isAdmin()) {
        const v = state.vehicles.get(msg.vehicleId);
        if (v) speak(msg.type === 'ride_started' ? `${v.name} was taken` : `${v.name} is available again`);
      }
    }
    if (msg.type === 'trip_started' || msg.type === 'trip_completed' || msg.type === 'ride_started' || msg.type === 'ride_ended') {
      if (state.page === 'trips') renderTrips();
      if (state.page === 'overview') scheduleOverviewRefresh();
    }
  }

  function announce(v, prevStatus) {
    if (!isAdmin()) return;
    if (prevStatus === 'offline' && v.status !== 'offline') speak(`${v.name} is now online`);
    if (prevStatus !== 'offline' && v.status === 'offline') speak(`${v.name} went offline`);
    const speed = (v.lastPoint && v.lastPoint.speedKmh) || 0;
    const last = state.overspeedSpokenAt.get(v.vehicleId) || 0;
    if (speed > 50 && Date.now() - last > 60000) {
      state.overspeedSpokenAt.set(v.vehicleId, Date.now());
      speak(`Warning: ${v.name} is overspeeding at ${Math.round(speed)} kilometers per hour`);
    }
  }

  function scheduleOverviewRefresh() {
    if (overviewRefreshTimer) return;
    overviewRefreshTimer = setTimeout(() => {
      overviewRefreshTimer = null;
      if (state.page === 'overview') renderOverview();
    }, 5000);
  }

  function refreshLiveViews(changedId) {
    if (state.page === 'livemap') renderLiveMap(false);
    if (state.page === 'vehicles') renderVehicleTable();
    if (state.page === 'overview') scheduleOverviewRefresh();
    if (state.page === 'nearby' && changedId) refreshNearby();
  }

  // ------------------------------------------------------------------ maps

  // One map style everywhere, the same street map as the mobile app.
  const STREET_TILES = ['https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 20, maxNativeZoom: 19, attribution: '&copy; OpenStreetMap' }];

  const maps = { adminMap: null, userMap: null };

  function ensureMap(id) {
    if (maps[id]) {
      setTimeout(() => maps[id].map.invalidateSize(), 50);
      return maps[id];
    }
    const map = L.map(id, { zoomControl: true }).setView(DEFAULT_CENTER, 15);
    L.tileLayer(...STREET_TILES).addTo(map);
    const ctx = {
      id,
      map,
      vehicleLayer: L.layerGroup().addTo(map),
      markers: new Map(),
      replay: null,
      replayBar: $(id === 'adminMap' ? 'adminReplayBar' : 'userReplayBar'),
      fitted: false,
    };
    maps[id] = ctx;
    if (id === 'userMap') {
      map.on('click', onUserMapClick);
      map.on('moveend', onUserMapMoved);
    }
    setTimeout(() => map.invalidateSize(), 50);
    return ctx;
  }

  /**
   * What the admin cares about for each bike, from its availability (ride state) and its live status:
   * riding / ride paused / on a ride but no signal / parked and free / maintenance.
   */
  const FLEET_STATES = {
    riding: { label: 'Riding', emoji: '🚴', order: 0 },
    paused: { label: 'On ride · stopped', emoji: '⏸️', order: 1 },
    nosignal: { label: 'On ride · no signal', emoji: '📴', order: 2 },
    parked: { label: 'Parked · available', emoji: '🅿️', order: 3 },
    maintenance: { label: 'Maintenance', emoji: '🔧', order: 4 },
  };
  function fleetState(v) {
    const a = v.availability || 'available';
    if (a === 'maintenance') return 'maintenance';
    if (a === 'in_use') return v.status === 'moving' ? 'riding' : v.status === 'idle' ? 'paused' : 'nosignal';
    return 'parked';
  }
  function fleetChip(v) {
    const s = fleetState(v);
    return `<span class="status-chip fs-chip fs-${s}">${FLEET_STATES[s].emoji} ${FLEET_STATES[s].label}</span>`;
  }

  // The bike's own symbol (e-bike / e-cycle) at its exact last point, coloured by ride state, with its
  // number always written under it (and the rider's name while it is being ridden, for admins).
  function vehicleIcon(v, { focused = false, mine = false } = {}) {
    const s = fleetState(v);
    const rider = isAdmin() && v.currentRiderName && v.availability === 'in_use' ? `<span class="bike-rider">🧑 ${esc(v.currentRiderName)}</span>` : '';
    const tag = v.plateNumber || v.name;
    return L.divIcon({
      className: 'ev-marker',
      html: `<div class="bike-marker fs-${s}${focused ? ' focused' : ''}">
        <div class="ev-pin${mine ? ' mine' : ''}">${v.emoji}${s === 'riding' ? '<span class="pin-badge">🚴</span>' : ''}</div>
        <div class="bike-tag">${esc(tag)}${rider}</div></div>`,
      iconSize: [40, 40],
      iconAnchor: [20, 20],
      popupAnchor: [0, -18],
    });
  }

  // Anchor at the pixel that marks the exact spot: a round dot's centre, the pin's tip, the flag pole's foot.
  // A wrong anchor shifts the drawn point by metres at street zoom.
  const POINT_ANCHORS = { '🏁': [5, 30], '📍': [16, 31] };
  function pointIcon(emoji) {
    return L.divIcon({ className: 'ev-marker', html: `<div class="point-pin">${emoji}</div>`, iconSize: [32, 32], iconAnchor: POINT_ANCHORS[emoji] || [16, 16] });
  }

  function vehiclePopup(v, extra = '') {
    const p = v.lastPoint;
    return `
      <div style="font-weight:800;font-size:14px">${v.emoji} ${esc(v.plateNumber || v.name)}</div>
      <div>${esc(v.name)} · ${esc(v.typeLabel)}</div>
      <div>${fleetChip(v)}</div>
      ${v.availability === 'in_use' && v.currentRiderName ? `<div>🧑 Rider: <b>${esc(v.currentRiderName)}</b></div>` : ''}
      ${v.ownerName && !v.isShared ? `<div>Owner: ${esc(v.ownerName)}</div>` : ''}
      ${p ? `<div>Speed: ${(p.speedKmh || 0).toFixed(1)} km/h</div><div>Last point: ${esc(timeAgo(p.updatedAt))}</div><div>${esc(fmtCoord(p))}</div>` : '<div>No position yet</div>'}
      ${extra}`;
  }

  /** Sync vehicle markers on a map with a list of vehicles. */
  function syncMarkers(ctx, vehicles, { popupExtra, mineIds } = {}) {
    const seen = new Set();
    vehicles.forEach((v) => {
      if (!v.lastPoint) return;
      seen.add(v.vehicleId);
      const latlng = [v.lastPoint.latitude, v.lastPoint.longitude];
      const icon = vehicleIcon(v, { focused: state.focusVehicleId === v.vehicleId, mine: mineIds && mineIds.has(v.vehicleId) });
      const popup = vehiclePopup(v, popupExtra ? popupExtra(v) : '');
      let m = ctx.markers.get(v.vehicleId);
      if (!m) {
        m = L.marker(latlng, { icon }).bindPopup(popup);
        m.addTo(ctx.vehicleLayer);
        ctx.markers.set(v.vehicleId, m);
      } else {
        m.setLatLng(latlng);
        m.setIcon(icon);
        m.setPopupContent(popup);
      }
    });
    for (const [id, m] of ctx.markers) {
      if (!seen.has(id)) {
        ctx.vehicleLayer.removeLayer(m);
        ctx.markers.delete(id);
      }
    }
  }

  function fitToVehicles(ctx, vehicles, users = []) {
    const pts = vehicles
      .filter((v) => v.lastPoint)
      .map((v) => [v.lastPoint.latitude, v.lastPoint.longitude])
      .concat(users.filter((u) => u.latitude != null).map((u) => [u.latitude, u.longitude]));
    if (pts.length === 1) ctx.map.setView(pts[0], 17);
    else if (pts.length > 1) ctx.map.fitBounds(L.latLngBounds(pts), { padding: [60, 60], maxZoom: 17 });
  }

  // ------------------------------------------------------------------ ADMIN: overview

  async function renderOverview() {
    try {
      const [s, t] = await Promise.all([api('GET', '/api/admin/stats'), api('GET', '/api/trips?limit=8')]);
      const tiles = [
        ['Total vehicles', s.vehicles.total, `${s.vehicles.shared} shared · ${s.vehicles.online} online`],
        ['✅ Available', s.vehicles.available, `${s.vehicles.maintenance} in maintenance`],
        ['🏍️ Rides now', s.rides.active, `${s.rides.today} rides today`],
        ['🟢 Moving', s.vehicles.moving, 'streaming & > 1 km/h'],
        ['🟡 Idle', s.vehicles.idle, 'online, not moving'],
        ['🔴 Offline', s.vehicles.offline, 'no recent heartbeat'],
        ['📡 Users live now', s.users.online ?? 0, 'app open & sharing position'],
        ['👥 Users', s.users.total, `${s.users.admins} admin · ${s.users.users} user`],
        ['🛣️ Active trips', s.trips.active, `${s.trips.today} started today`],
        ['📍 Points today', s.history.pointsToday, 'stored in history'],
        ['📏 Distance today', `${s.history.distanceKmToday} km`, 'all vehicles'],
      ];
      $('statTiles').innerHTML = tiles
        .map(
          ([label, value, sub]) =>
            `<div class="stat-tile"><div class="stat-label">${esc(label)}</div><div class="stat-value">${esc(value)}</div><div class="stat-sub">${esc(sub)}</div></div>`,
        )
        .join('');
      $('typeTiles').innerHTML = s.vehicles.byType
        .map(
          (x) =>
            `<div class="type-tile"><div class="emoji">${x.emoji}</div><div class="count">${x.count}</div><div class="label">${esc(x.label)}</div></div>`,
        )
        .join('');
      renderTripItems($('overviewTrips'), t.trips);
    } catch (e) {
      toast(e.message, true);
    }
  }

  // ------------------------------------------------------------------ ADMIN: live map

  function matchesLiveSearch(v, q) {
    if (!q) return true;
    const plain = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const qq = plain(q);
    return (
      (qq && plain(v.plateNumber).includes(qq)) ||
      String(v.name || '').toLowerCase().includes(q.toLowerCase()) ||
      String(v.currentRiderName || '').toLowerCase().includes(q.toLowerCase())
    );
  }

  function filteredLiveVehicles({ ignoreState = false } = {}) {
    const st = $('liveFilterStatus').value;
    const ty = $('liveFilterType').value;
    const q = $('liveSearch').value.trim();
    return [...state.vehicles.values()].filter(
      (v) => (ignoreState || !st || fleetState(v) === st) && (!ty || v.type === ty) && matchesLiveSearch(v, q),
    );
  }

  function renderLiveCounts() {
    const all = filteredLiveVehicles({ ignoreState: true });
    const counts = {};
    all.forEach((v) => (counts[fleetState(v)] = (counts[fleetState(v)] || 0) + 1));
    const st = $('liveFilterStatus').value;
    $('liveCounts').innerHTML =
      `<button type="button" class="count-chip${!st ? ' active' : ''}" data-state="">All <b>${all.length}</b></button>` +
      Object.entries(FLEET_STATES)
        .map(
          ([k, s]) =>
            `<button type="button" class="count-chip fs-${k}${st === k ? ' active' : ''}" data-state="${k}">${s.emoji} ${s.label} <b>${counts[k] || 0}</b></button>`,
        )
        .join('');
    $('liveCounts')
      .querySelectorAll('.count-chip')
      .forEach((b) =>
        b.addEventListener('click', () => {
          $('liveFilterStatus').value = b.dataset.state;
          renderLiveMap(false);
        }),
      );
  }

  function renderLiveMap(fit) {
    const ctx = ensureMap('adminMap');
    const list = filteredLiveVehicles();
    // Like the mobile app's admin map: bikes only. People are not drawn; a ridden bike carries its rider's name.
    if (!ctx.replay) syncMarkers(ctx, list);
    renderLiveCounts();
    if (fit && !ctx.fitted && !ctx.replay) {
      fitToVehicles(ctx, list);
      ctx.fitted = true;
    }
    const sorted = list
      .slice()
      .sort(
        (a, b) =>
          FLEET_STATES[fleetState(a)].order - FLEET_STATES[fleetState(b)].order ||
          String(a.plateNumber || a.name).localeCompare(String(b.plateNumber || b.name)),
      );
    $('liveVehicleList').innerHTML = sorted.length
      ? sorted
          .map((v) => {
            const s = fleetState(v);
            const p = v.lastPoint;
            const where = p
              ? `📍 ${esc(fmtCoord(p))} · ${s === 'parked' ? 'parked' : `${(p.speedKmh || 0).toFixed(0)} km/h`} · ${esc(timeAgo(p.updatedAt))}`
              : '📍 No location yet';
            return `
        <div class="list-item fs-item fs-${s}${state.focusVehicleId === v.vehicleId ? ' focused' : ''}" data-id="${esc(v.vehicleId)}">
          <div class="list-emoji">${v.emoji}</div>
          <div class="list-main">
            <div class="list-title">${esc(v.plateNumber || v.name)} <span class="muted small">${esc(v.typeLabel)}</span></div>
            <div class="list-sub">${fleetChip(v)}${v.availability === 'in_use' && v.currentRiderName ? ` 🧑 <b>${esc(v.currentRiderName)}</b>` : ''}</div>
            <div class="list-sub">${where}</div>
          </div>
        </div>`;
          })
          .join('')
      : '<div class="empty">No bikes match. Clear the search or pick another state.</div>';
    $('liveVehicleList')
      .querySelectorAll('.list-item')
      .forEach((el) => el.addEventListener('click', () => focusVehicle(el.dataset.id)));
  }

  function focusVehicle(vehicleId) {
    const ctx = ensureMap(isAdmin() ? 'adminMap' : 'userMap');
    if (ctx.replay) stopReplay(ctx);
    state.focusVehicleId = vehicleId;
    state.focusUserId = null;
    const v = state.vehicles.get(vehicleId);
    if (isAdmin()) {
      if (state.page !== 'livemap') showPage('livemap');
      renderLiveMap(false);
    }
    if (v && v.lastPoint) {
      ctx.map.setView([v.lastPoint.latitude, v.lastPoint.longitude], 18);
      const m = ctx.markers.get(vehicleId);
      if (m) m.openPopup();
    } else {
      toast('This vehicle has not reported a position yet.');
    }
  }

  // ------------------------------------------------------------------ ADMIN: vehicles

  function renderVehicleTable() {
    const q = $('vehicleSearch').value.trim().toLowerCase();
    const ty = $('vehicleFilterType').value;
    const rows = [...state.vehicles.values()].filter(
      (v) =>
        (!ty || v.type === ty) &&
        (!q || [v.name, v.plateNumber, v.ownerName].some((x) => x && x.toLowerCase().includes(q))),
    );
    $('vehicleTableBody').innerHTML = rows.length
      ? rows
          .map(
            (v) => `
      <div class="m-card">
        <div class="m-row">
          <div class="list-emoji">${v.emoji}</div>
          <div class="list-main">
            <div class="list-title">${v.plateNumber ? `${esc(v.plateNumber)} · ` : ''}${esc(v.name)}</div>
            <div class="list-sub">${esc(v.typeLabel)}${v.ownerName ? ` · ${esc(v.ownerName)}` : ''}${v.isShared ? '' : ' · private'}</div>
            <div class="chip-row">${availChip(v)} ${statusChip(v.status)}
              <span class="list-sub">${v.lastPoint ? `${(v.lastPoint.speedKmh || 0).toFixed(0)} km/h · ${esc(timeAgo(v.lastPoint.updatedAt))}` : 'no position yet'}</span></div>
            ${v.currentRiderName ? `<div class="list-sub">🧑 Ridden by <b>${esc(v.currentRiderName)}</b></div>` : ''}
          </div>
        </div>
        <div class="btn-row">
          <button class="btn btn-sm" data-act="map" data-id="${esc(v.vehicleId)}">🗺️ Map</button>
          ${v.currentRideId ? `<button class="btn btn-sm btn-danger" data-act="endride" data-id="${esc(v.vehicleId)}">🏁 End ride</button>` : ''}
          <button class="btn btn-sm" data-act="trips" data-id="${esc(v.vehicleId)}">📜 Trips</button>
          <button class="btn btn-sm" data-act="edit" data-id="${esc(v.vehicleId)}">✏️ Edit</button>
          <button class="btn btn-sm btn-danger" data-act="delete" data-id="${esc(v.vehicleId)}" title="Delete">🗑️</button>
        </div>
      </div>`,
          )
          .join('')
      : '<div class="empty">No vehicles found.</div>';
    bindVehicleActions($('vehicleTableBody'));
  }

  function bindVehicleActions(container) {
    container.querySelectorAll('button[data-act]').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.dataset.id;
        if (b.dataset.act === 'map') focusVehicle(id);
        if (b.dataset.act === 'trips') {
          showPage('trips');
          $('tripFilterVehicle').value = id;
          renderTrips();
        }
        if (b.dataset.act === 'edit') openVehicleModal(state.vehicles.get(id));
        if (b.dataset.act === 'delete') deleteVehicle(id);
        if (b.dataset.act === 'endride') endRide(id);
      });
    });
  }

  async function endRide(id) {
    const v = state.vehicles.get(id);
    if (!v || !v.currentRideId) return;
    if (!confirm(`End ${v.currentRiderName || 'the'}'s ride on ${v.name}? It stays at its last known position and becomes available.`)) return;
    try {
      await api('POST', `/api/rides/${encodeURIComponent(v.currentRideId)}/end`, {});
      await reloadVehicles();
      refreshLiveViews();
      toast(`${v.name} is available again`);
    } catch (e) {
      toast(e.message, true);
    }
  }

  async function deleteVehicle(id) {
    const v = state.vehicles.get(id);
    if (!v) return;
    if (!confirm(`Delete ${v.name}? Its last point, location history and trips are deleted too. This cannot be undone.`)) return;
    try {
      await api('DELETE', `/api/vehicles/${encodeURIComponent(id)}`);
      state.vehicles.delete(id);
      populateVehicleFilters();
      refreshLiveViews();
      toast(`${v.name} deleted`);
    } catch (e) {
      toast(e.message, true);
    }
  }

  // Vehicle modal (admin + user)
  let editingVehicleId = null;
  let modalType = 'e-bike';

  async function openVehicleModal(vehicle) {
    editingVehicleId = vehicle ? vehicle.vehicleId : null;
    modalType = vehicle ? vehicle.type : 'e-bike';
    $('vehicleModalTitle').textContent = vehicle ? `Edit ${vehicle.name}` : 'Add vehicle';
    $('vehicleName').value = vehicle ? vehicle.name : '';
    $('vehiclePlate').value = vehicle ? vehicle.plateNumber || '' : '';
    // Admins add shared fleet vehicles by default; users' own vehicles are private by default.
    $('vehicleShared').checked = vehicle ? !!vehicle.isShared : isAdmin();
    $('vehicleMaintenance').checked = !!vehicle && vehicle.availability === 'maintenance';
    $('vehicleMaintenanceRow').classList.toggle('hidden', !!vehicle && vehicle.availability === 'in_use');
    renderTypePicker($('vehicleTypePicker'), modalType, (t) => (modalType = t));
    showError($('vehicleFormError'), '');
    $('vehicleOwnerGroup').classList.toggle('hidden', !isAdmin());
    if (isAdmin()) {
      try {
        const { users } = await api('GET', '/api/admin/users');
        $('vehicleOwner').innerHTML = users
          .map((u) => `<option value="${esc(u.userId)}">${esc(u.name)} (${esc(u.email)})</option>`)
          .join('');
        $('vehicleOwner').value = vehicle ? vehicle.ownerUserId : state.user.userId;
      } catch (e) {
        toast(e.message, true);
      }
    }
    $('vehicleModal').classList.add('active');
    $('vehicleName').focus();
  }

  function initVehicleModal() {
    $('btnCancelVehicle').addEventListener('click', () => $('vehicleModal').classList.remove('active'));
    $('vehicleForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = {
        name: $('vehicleName').value,
        type: modalType,
        plateNumber: $('vehiclePlate').value,
        isShared: $('vehicleShared').checked,
      };
      const current = editingVehicleId ? state.vehicles.get(editingVehicleId) : null;
      if (!current || current.availability !== 'in_use') {
        body.availability = $('vehicleMaintenance').checked ? 'maintenance' : 'available';
      }
      if (isAdmin()) body.ownerUserId = $('vehicleOwner').value;
      try {
        const res = editingVehicleId
          ? await api('PUT', `/api/vehicles/${encodeURIComponent(editingVehicleId)}`, body)
          : await api('POST', '/api/vehicles', body);
        const v = res.vehicle;
        if (!isAdmin() && v.ownerUserId !== state.user.userId) state.vehicles.delete(v.vehicleId);
        else state.vehicles.set(v.vehicleId, { ...(state.vehicles.get(v.vehicleId) || {}), ...v });
        $('vehicleModal').classList.remove('active');
        populateVehicleFilters();
        refreshLiveViews();
        toast(`${v.emoji} ${v.name} saved`);
      } catch (err) {
        showError($('vehicleFormError'), err.message);
      }
    });
  }

  // ------------------------------------------------------------------ ADMIN: users

  async function renderUsers() {
    try {
      const { users } = await api('GET', '/api/admin/users');
      $('userTableBody').innerHTML = users
        .map((u) => {
          const self = u.userId === state.user.userId;
          return `
        <div class="m-card">
          <div class="m-row m-between">
            <div class="list-main">
              <div class="list-title">${esc(u.name)}${self ? ' <span class="muted small">(you)</span>' : ''}</div>
              <div class="list-sub">${esc(u.email)}</div>
              <div class="list-sub">${esc(u.phone || 'no phone')} · registered ${esc(fmtDateTime(u.createdAt))} · last login ${esc(u.lastLoginAt ? timeAgo(u.lastLoginAt) : 'never')}</div>
            </div>
            <span class="role-badge role-${esc(u.role)}">${esc(u.role)}</span>
          </div>
          ${
            self
              ? ''
              : `<div class="m-row m-between">
            <button class="btn btn-sm" data-act="role" data-id="${esc(u.userId)}" data-role="${u.role === 'admin' ? 'user' : 'admin'}">${u.role === 'admin' ? '⬇️ Make user' : '⬆️ Make admin'}</button>
            <div class="m-row">
              <label class="switch-row"><input type="checkbox" data-act="active" data-id="${esc(u.userId)}" ${u.isActive ? 'checked' : ''} /> ${u.isActive ? 'Active' : 'Disabled'}</label>
              <button class="btn btn-sm btn-danger" data-act="delete" data-id="${esc(u.userId)}" data-name="${esc(u.name)}">🗑️</button>
            </div>
          </div>`
          }
        </div>`;
        })
        .join('');
      const body = $('userTableBody');
      body.querySelectorAll('[data-act="role"]').forEach((el) =>
        el.addEventListener('click', () => updateUser(el.dataset.id, { role: el.dataset.role })),
      );
      body.querySelectorAll('[data-act="active"]').forEach((el) =>
        el.addEventListener('change', () => updateUser(el.dataset.id, { isActive: el.checked })),
      );
      body.querySelectorAll('[data-act="delete"]').forEach((el) =>
        el.addEventListener('click', async () => {
          if (!confirm(`Delete ${el.dataset.name}? Their vehicles will be reassigned to you. This cannot be undone.`)) return;
          try {
            const r = await api('DELETE', `/api/admin/users/${encodeURIComponent(el.dataset.id)}`);
            toast(`User deleted · ${r.vehiclesReassigned} vehicle(s) reassigned to you`);
            await reloadVehicles();
            renderUsers();
          } catch (e) {
            toast(e.message, true);
          }
        }),
      );
    } catch (e) {
      toast(e.message, true);
    }
  }

  async function updateUser(userId, changes) {
    try {
      const { user } = await api('PUT', `/api/admin/users/${encodeURIComponent(userId)}`, changes);
      toast(`${user.name}: ${user.role}, ${user.isActive ? 'active' : 'disabled'}`);
    } catch (e) {
      toast(e.message, true);
    }
    renderUsers();
  }

  function initUserModal() {
    $('btnAddUser').addEventListener('click', () => {
      $('userForm').reset();
      showError($('userFormError'), '');
      $('userModal').classList.add('active');
      $('newUserName').focus();
    });
    $('btnCancelUser').addEventListener('click', () => $('userModal').classList.remove('active'));
    $('userForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const { user } = await api('POST', '/api/admin/users', {
          name: $('newUserName').value,
          email: $('newUserEmail').value,
          phone: $('newUserPhone').value,
          password: $('newUserPassword').value,
          role: $('newUserRole').value,
        });
        $('userModal').classList.remove('active');
        toast(`${user.name} created as ${user.role}`);
        renderUsers();
      } catch (err) {
        showError($('userFormError'), err.message);
      }
    });
  }

  function initPasswordModal() {
    $('btnPassword').addEventListener('click', () => {
      $('passwordForm').reset();
      showError($('passwordFormError'), '');
      $('passwordModal').classList.add('active');
      $('pwCurrent').focus();
    });
    $('btnCancelPassword').addEventListener('click', () => $('passwordModal').classList.remove('active'));
    $('passwordForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if ($('pwNew').value !== $('pwConfirm').value) {
        showError($('passwordFormError'), 'The new passwords do not match.');
        return;
      }
      try {
        await api('PUT', '/api/auth/me', { currentPassword: $('pwCurrent').value, newPassword: $('pwNew').value });
        $('passwordModal').classList.remove('active');
        $('passwordForm').reset();
        toast('Password changed');
      } catch (err) {
        showError($('passwordFormError'), err.message);
      }
    });
  }

  // ------------------------------------------------------------------ trips (admin + user)

  async function renderTrips() {
    const vid = $('tripFilterVehicle').value;
    try {
      const { trips } = await api('GET', `/api/trips?limit=200${vid ? `&vehicleId=${encodeURIComponent(vid)}` : ''}`);
      renderTripItems($('tripList'), trips);
    } catch (e) {
      toast(e.message, true);
    }
  }

  function renderTripItems(container, trips) {
    if (!trips.length) {
      container.innerHTML = `<div class="empty">No rides yet. Rides started in the mobile app appear here with their route, start and end points.</div>`;
      return;
    }
    container.innerHTML = trips
      .map((t) => {
        const dist = fmtMeters((t.distanceCm || 0) / 100);
        const live = t.status === 'active';
        return `
      <div class="list-item">
        <div class="list-emoji">${t.vehicleEmoji}</div>
        <div class="list-main">
          <div class="list-title">${t.kind === 'ride' ? '🚲 Ride · ' : ''}${t.vehiclePlate ? `${esc(t.vehiclePlate)} · ` : ''}${esc(t.title || t.vehicleName)} ${live ? '<span class="status-chip status-moving">🟢 LIVE</span>' : ''}</div>
          ${t.kind === 'ride' && t.riderName ? `<div class="list-sub">🧑 Rider: <b>${esc(t.riderName)}</b></div>` : ''}
          <div class="list-sub">🟢 Start ${esc(fmtCoord(t.startPoint))} · ${esc(fmtDateTime(t.startTime))}</div>
          <div class="list-sub">🏁 End ${live ? 'in progress…' : `${esc(fmtCoord(t.endPoint))} · ${esc(fmtDateTime(t.endTime))}`}</div>
          <div class="list-sub">📏 ${esc(dist)} · 📍 ${t.pointCount} points · 🚀 max ${(t.maxSpeedKmh || 0).toFixed(0)} km/h</div>
        </div>
        <div class="list-actions">
          <button class="btn btn-sm btn-primary" data-trip="${esc(t.tripId)}" data-act="replay">🎬 Replay</button>
          <button class="btn btn-sm" data-trip="${esc(t.tripId)}" data-act="csv">📊 CSV</button>
          ${live || (t.kind === 'ride' && !isAdmin() && t.riderUserId === state.user.userId) ? '' : `<button class="btn btn-sm btn-danger" data-trip="${esc(t.tripId)}" data-act="delete">🗑️</button>`}
        </div>
      </div>`;
      })
      .join('');
    container.querySelectorAll('button[data-trip]').forEach((b) =>
      b.addEventListener('click', async () => {
        const tripId = b.dataset.trip;
        if (b.dataset.act === 'delete') {
          if (!confirm('Delete this trip and its recorded points? This cannot be undone.')) return;
          try {
            await api('DELETE', `/api/trips/${encodeURIComponent(tripId)}`);
            toast('Trip deleted');
            if (state.page === 'overview') renderOverview();
            else renderTrips();
          } catch (e) {
            toast(e.message, true);
          }
          return;
        }
        try {
          const { trip } = await api('GET', `/api/trips/${encodeURIComponent(tripId)}`);
          if (b.dataset.act === 'csv') exportTripCSV(trip);
          else openReplay(trip);
        } catch (e) {
          toast(e.message, true);
        }
      }),
    );
  }

  function exportTripCSV(trip) {
    if (!trip.trail.length) return toast('This trip has no recorded points.', true);
    let csv = 'Index,Latitude,Longitude,Accuracy (m),Speed (km/h),Recorded at\n';
    trip.trail.forEach((p, i) => {
      csv += `${i + 1},${p.latitude},${p.longitude},${p.accuracyMeters ?? ''},${p.speedKmh ?? ''},${p.recordedAt || ''}\n`;
    });
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `trip-${trip.tripId}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportTripPDF(trip) {
    const w = window.open('', '_blank');
    if (!w) return toast('Allow pop-ups to print the PDF report.', true);
    const rows = trip.trail
      .map(
        (p, i) =>
          `<tr><td>${i + 1}</td><td>${Number(p.latitude).toFixed(6)}</td><td>${Number(p.longitude).toFixed(6)}</td><td>${p.accuracyMeters != null ? `± ${Number(p.accuracyMeters).toFixed(2)} m` : '—'}</td><td>${(p.speedKmh || 0).toFixed(1)}</td><td>${esc(p.recordedAt ? new Date(p.recordedAt).toLocaleTimeString() : '')}</td></tr>`,
      )
      .join('');
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(trip.title || 'Trip')} - Report</title>
      <style>body{font-family:Segoe UI,Roboto,sans-serif;padding:24px;color:#1E293B}h1{color:#0284C7;font-size:22px}
      .meta{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;background:#F8FAFC;border:1px solid #E2E8F0;padding:12px;border-radius:8px;margin:14px 0}
      .meta b{display:block;font-size:10px;color:#64748B;text-transform:uppercase}table{width:100%;border-collapse:collapse}
      th{background:#0284C7;color:#fff;text-align:left;padding:6px 10px;font-size:11px}td{padding:5px 10px;border-bottom:1px solid #E2E8F0;font-size:12px}</style></head><body>
      <h1>⚡ CorsMobility trip report</h1><div>${trip.vehicleEmoji} ${esc(trip.vehicleName)} · generated ${esc(new Date().toLocaleString())}</div>
      <div class="meta"><div><b>Trip</b>${esc(trip.title || trip.tripId)}</div><div><b>Distance</b>${esc(fmtMeters(trip.distanceCm / 100))}</div><div><b>Points</b>${trip.trail.length}</div>
      <div><b>🟢 Start point</b>${esc(fmtCoord(trip.startPoint))}<br>${esc(fmtDateTime(trip.startTime))}</div>
      <div><b>🏁 End point</b>${esc(fmtCoord(trip.endPoint))}<br>${esc(fmtDateTime(trip.endTime))}</div><div><b>Max speed</b>${(trip.maxSpeedKmh || 0).toFixed(1)} km/h</div></div>
      <table><thead><tr><th>#</th><th>Latitude</th><th>Longitude</th><th>Accuracy</th><th>Speed km/h</th><th>Time</th></tr></thead><tbody>${rows}</tbody></table>
      <script>window.onload=function(){setTimeout(function(){window.print()},300)}<\/script></body></html>`); // eslint-disable-line no-useless-escape
    w.document.close();
  }

  // ------------------------------------------------------------------ ADMIN: accuracy report
  //
  // Measures how far recorded positions were from where the tester really was.
  //  - True point: stand on a spot you can find exactly on the map (a corner, a gate) and click it.
  //    Error = distance of every recorded point from that spot; "wander" = spread around their own mean.
  //  - True path: click along the line you actually walked/rode (e.g. the left edge of the road).
  //    Error = sideways (cross-track) distance of every point from that line. With the road centre's
  //    side and distance set, points beyond the centre line count as "wrong side of the road".
  // The reference is kept in this browser (localStorage) so it survives a reload.

  const ACC_COLORS = ['#22D3EE', '#F472B6', '#A3E635', '#FB923C', '#C084FC', '#F87171', '#34D399', '#FACC15'];
  const acc = {
    map: null,
    refLayer: null,
    trackLayer: null,
    mode: 'point', // 'point' | 'path'
    ref: { point: null, path: [] },
    trips: [], // list from /api/trips
    selected: [], // tripIds in tick order (colour = index)
    cache: new Map(), // tripId -> trip with trail
    results: [],
    fittedFor: '',
  };

  function loadAccRef() {
    try {
      const saved = JSON.parse(localStorage.getItem('cors.accuracyRef') || 'null');
      if (saved) {
        acc.mode = saved.mode === 'path' ? 'path' : 'point';
        acc.ref = { point: saved.point || null, path: Array.isArray(saved.path) ? saved.path : [] };
        if (saved.side != null) $('accSide').value = saved.side;
        if (saved.sideDist) $('accSideDist').value = saved.sideDist;
      }
    } catch (e) {}
  }
  function saveAccRef() {
    localStorage.setItem(
      'cors.accuracyRef',
      JSON.stringify({ mode: acc.mode, point: acc.ref.point, path: acc.ref.path, side: $('accSide').value, sideDist: $('accSideDist').value }),
    );
  }

  function initAccuracy() {
    if (acc.map) return;
    acc.map = L.map('accMap', { zoomControl: true, maxZoom: 22 }).setView(DEFAULT_CENTER, 17);
    L.tileLayer(STREET_TILES[0], { ...STREET_TILES[1], maxZoom: 22 }).addTo(acc.map);
    acc.trackLayer = L.layerGroup().addTo(acc.map);
    acc.refLayer = L.layerGroup().addTo(acc.map);
    loadAccRef();
    acc.map.on('click', (e) => {
      const p = { latitude: e.latlng.lat, longitude: e.latlng.lng };
      if (acc.mode === 'point') acc.ref.point = p;
      else acc.ref.path.push(p);
      saveAccRef();
      updateAccuracy();
    });
    $('accModePoint').addEventListener('click', () => setAccMode('point'));
    $('accModePath').addEventListener('click', () => setAccMode('path'));
    $('accUndo').addEventListener('click', () => {
      if (acc.mode === 'point') acc.ref.point = null;
      else acc.ref.path.pop();
      saveAccRef();
      updateAccuracy();
    });
    $('accClear').addEventListener('click', () => {
      acc.ref = { point: null, path: [] };
      saveAccRef();
      updateAccuracy();
    });
    ['accSide', 'accSideDist', 'accTrimStart', 'accTrimEnd'].forEach((id) =>
      $(id).addEventListener('change', () => {
        saveAccRef();
        updateAccuracy();
      }),
    );
    $('accExport').addEventListener('click', exportAccuracyCSV);
  }

  function setAccMode(mode) {
    acc.mode = mode;
    saveAccRef();
    updateAccuracy();
  }

  async function showAccuracy() {
    initAccuracy();
    setTimeout(() => acc.map.invalidateSize(), 50);
    try {
      const { trips } = await api('GET', '/api/trips?limit=100');
      acc.trips = trips;
      acc.selected = acc.selected.filter((id) => trips.some((t) => t.tripId === id));
    } catch (e) {
      toast(e.message, true);
    }
    renderAccTrips();
    updateAccuracy();
    // First visit with a saved reference: show it.
    if (!acc.selected.length) fitAccuracy();
  }

  function accTripLabel(t) {
    const who = t.kind === 'ride' && t.riderName ? ` · ${t.riderName}` : '';
    return `${t.vehiclePlate || t.vehicleName}${who} · ${fmtDateTime(t.startTime)}`;
  }

  function renderAccTrips() {
    const el = $('accTrips');
    if (!acc.trips.length) {
      el.innerHTML = '<div class="empty">No rides yet. Do a test ride in the mobile app, then come back here.</div>';
      return;
    }
    el.innerHTML = acc.trips
      .map((t) => {
        const i = acc.selected.indexOf(t.tripId);
        const color = i >= 0 ? ACC_COLORS[i % ACC_COLORS.length] : 'transparent';
        return `
        <label class="list-item acc-trip${i >= 0 ? ' focused' : ''}">
          <input type="checkbox" data-trip="${esc(t.tripId)}" ${i >= 0 ? 'checked' : ''} />
          <span class="acc-swatch" style="background:${color}"></span>
          <div class="list-main">
            <div class="list-title">${esc(accTripLabel(t))}</div>
            <div class="list-sub">${t.pointCount} points · ${esc(fmtMeters((t.distanceCm || 0) / 100))}${t.status === 'active' ? ' · 🟢 live' : ''}</div>
          </div>
        </label>`;
      })
      .join('');
    el.querySelectorAll('input[data-trip]').forEach((cb) =>
      cb.addEventListener('change', async () => {
        const id = cb.dataset.trip;
        if (cb.checked) {
          if (!acc.cache.has(id)) {
            try {
              const { trip } = await api('GET', `/api/trips/${encodeURIComponent(id)}`);
              acc.cache.set(id, trip);
            } catch (e) {
              cb.checked = false;
              return toast(e.message, true);
            }
          }
          acc.selected.push(id);
        } else {
          acc.selected = acc.selected.filter((x) => x !== id);
        }
        renderAccTrips();
        updateAccuracy();
        fitAccuracy();
      }),
    );
  }

  // Local flat-earth projection (metres east/north of an origin): exact enough over a few km.
  function makeProjector(lat0, lng0) {
    const kLat = 111132.954 - 559.822 * Math.cos((2 * lat0 * Math.PI) / 180);
    const kLng = 111412.84 * Math.cos((lat0 * Math.PI) / 180);
    return (p) => ({ x: (p.longitude - lng0) * kLng, y: (p.latitude - lat0) * kLat });
  }

  /** Signed distance from P to polyline (positive = left of the drawing direction), in metres. */
  function crossTrack(P, line) {
    let best = null;
    for (let i = 0; i < line.length - 1; i++) {
      const A = line[i];
      const B = line[i + 1];
      const dx = B.x - A.x;
      const dy = B.y - A.y;
      const L2 = dx * dx + dy * dy;
      const t = L2 ? Math.max(0, Math.min(1, ((P.x - A.x) * dx + (P.y - A.y) * dy) / L2)) : 0;
      const qx = A.x + t * dx;
      const qy = A.y + t * dy;
      const d = Math.hypot(P.x - qx, P.y - qy);
      if (!best || d < best.d) {
        const side = Math.sign(dx * (P.y - A.y) - dy * (P.x - A.x)) || 1;
        best = { d, signed: d * side };
      }
    }
    return best;
  }

  const quant = (arr, q) => {
    if (!arr.length) return NaN;
    const s = arr.slice().sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1) + 0.5))];
  };
  const pct = (arr, f) => (arr.length ? (100 * arr.filter(f).length) / arr.length : NaN);

  function compassOf(dx, dy) {
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    return dirs[Math.round(((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360 / 45) % 8];
  }

  function trimmedTrail(trip) {
    const pts = (trip.trail || []).filter((p) => isFinite(p.latitude) && isFinite(p.longitude));
    const s = Math.max(0, Number($('accTrimStart').value) || 0) * 1000;
    const e = Math.max(0, Number($('accTrimEnd').value) || 0) * 1000;
    if (!pts.length || (!s && !e)) return pts;
    const t0 = new Date(pts[0].recordedAt).getTime();
    const t1 = new Date(pts[pts.length - 1].recordedAt).getTime();
    return pts.filter((p) => {
      const t = new Date(p.recordedAt).getTime();
      return !isFinite(t) || (t >= t0 + s && t <= t1 - e);
    });
  }

  function measureTrip(trip) {
    const pts = trimmedTrail(trip);
    const r = { trip, n: pts.length, mode: acc.mode, errors: [], wrong: null };
    const phoneAcc = pts.map((p) => p.accuracyMeters).filter((a) => a != null && a > 0);
    r.phoneAccMedian = quant(phoneAcc, 0.5);
    if (!pts.length) return r;
    if (acc.mode === 'point' && acc.ref.point) {
      const proj = makeProjector(acc.ref.point.latitude, acc.ref.point.longitude);
      const xy = pts.map(proj);
      r.errors = xy.map((p) => Math.hypot(p.x, p.y));
      const mx = xy.reduce((a, p) => a + p.x, 0) / xy.length;
      const my = xy.reduce((a, p) => a + p.y, 0) / xy.length;
      r.bias = Math.hypot(mx, my);
      r.biasDir = compassOf(mx, my);
      r.wander = Math.sqrt(xy.reduce((a, p) => a + (p.x - mx) ** 2 + (p.y - my) ** 2, 0) / xy.length);
    } else if (acc.mode === 'path' && acc.ref.path.length >= 2) {
      const o = acc.ref.path[0];
      const proj = makeProjector(o.latitude, o.longitude);
      const line = acc.ref.path.map(proj);
      const ct = pts.map((p) => crossTrack(proj(p), line));
      r.errors = ct.map((c) => c.d);
      const meanSigned = ct.reduce((a, c) => a + c.signed, 0) / ct.length;
      r.bias = Math.abs(meanSigned);
      r.biasDir = meanSigned >= 0 ? 'left' : 'right';
      const side = $('accSide').value;
      const D = Number($('accSideDist').value) || 0;
      if (side && D > 0) {
        // Positive "towards centre" offset beyond D = past the centre line = wrong side of the road.
        r.wrong = pct(ct, (c) => (side === 'left' ? c.signed : -c.signed) > D);
      }
    }
    r.median = quant(r.errors, 0.5);
    r.p95 = quant(r.errors, 0.95);
    r.max = r.errors.length ? Math.max(...r.errors) : NaN;
    r.in1 = pct(r.errors, (d) => d <= 1);
    r.in3 = pct(r.errors, (d) => d <= 3);
    r.in5 = pct(r.errors, (d) => d <= 5);
    return r;
  }

  function updateAccuracy() {
    if (!acc.map) return;
    $('accModePoint').classList.toggle('btn-primary', acc.mode === 'point');
    $('accModePath').classList.toggle('btn-primary', acc.mode === 'path');
    $('accSideGroup').classList.toggle('acc-dim', acc.mode !== 'path');
    const haveRef = acc.mode === 'point' ? !!acc.ref.point : acc.ref.path.length >= 2;
    $('accHint').textContent =
      acc.mode === 'point'
        ? acc.ref.point
          ? 'True point set. Click the map again to move it.'
          : 'Click the exact spot where the phone was standing (zoom in first).'
        : acc.ref.path.length >= 2
          ? `True path: ${acc.ref.path.length} points. Click to extend it, ↶ Undo to remove the last.`
          : 'Click along the line you actually walked or rode, in the direction you went (zoom in first).';

    // Reference drawing
    acc.refLayer.clearLayers();
    if (acc.mode === 'point' && acc.ref.point) {
      const ll = [acc.ref.point.latitude, acc.ref.point.longitude];
      [5, 3, 1].forEach((m) =>
        L.circle(ll, { radius: m, color: '#FACC15', weight: 1, fill: false, dashArray: '3,4', interactive: false }).addTo(acc.refLayer),
      );
      L.circleMarker(ll, { radius: 6, color: '#0F172A', weight: 2, fillColor: '#FACC15', fillOpacity: 1 })
        .bindTooltip('True point · rings at 1, 3 and 5 m')
        .addTo(acc.refLayer);
    }
    if (acc.mode === 'path' && acc.ref.path.length) {
      const ll = acc.ref.path.map((p) => [p.latitude, p.longitude]);
      L.polyline(ll, { color: '#FACC15', weight: 4, dashArray: '8,6' }).addTo(acc.refLayer);
      ll.forEach((x, i) =>
        L.circleMarker(x, { radius: i === 0 ? 6 : 4, color: '#0F172A', weight: 2, fillColor: '#FACC15', fillOpacity: 1 }).addTo(acc.refLayer),
      );
    }

    // Tracks
    acc.trackLayer.clearLayers();
    acc.results = acc.selected.map((id, i) => {
      const trip = acc.cache.get(id);
      const color = ACC_COLORS[i % ACC_COLORS.length];
      const pts = trimmedTrail(trip);
      const ll = pts.map((p) => [p.latitude, p.longitude]);
      if (ll.length > 1) L.polyline(ll, { color, weight: 2, opacity: 0.8 }).addTo(acc.trackLayer);
      ll.forEach((x) => L.circleMarker(x, { radius: 3, color, weight: 1, fillColor: color, fillOpacity: 0.9 }).addTo(acc.trackLayer));
      return { ...measureTrip(trip), color };
    });

    // Results table
    if (!acc.selected.length) {
      $('accResults').innerHTML = '<div class="empty">Tick one or more rides on the left.</div>';
      return;
    }
    if (!haveRef) {
      $('accResults').innerHTML = `<div class="empty">Now mark ${acc.mode === 'point' ? 'the true point' : 'the true path'} on the map (step 1).</div>`;
      return;
    }
    const f = (v, d = 1) => (isFinite(v) ? v.toFixed(d) : '—');
    const p = (v) => (isFinite(v) ? `${Math.round(v)}%` : '—');
    const pathMode = acc.mode === 'path';
    $('accResults').innerHTML = `
      <div class="acc-table-wrap"><table class="acc-table">
        <thead><tr>
          <th>Ride</th><th>Points</th><th>Typical error</th><th>95% within</th><th>Worst</th>
          <th>Within 1 m / 3 m / 5 m</th><th>Shift</th>${pathMode ? '<th>Wrong side</th>' : '<th>Wander</th>'}<th>Phone said</th>
        </tr></thead>
        <tbody>${acc.results
          .map(
            (r) => `<tr>
          <td><span class="acc-swatch" style="background:${r.color}"></span>${esc(accTripLabel(r.trip))}</td>
          <td>${r.n}</td>
          <td><b>${f(r.median)} m</b></td>
          <td>${f(r.p95)} m</td>
          <td>${f(r.max)} m</td>
          <td>${p(r.in1)} / ${p(r.in3)} / ${p(r.in5)}</td>
          <td>${isFinite(r.bias) ? `${f(r.bias)} m ${esc(r.biasDir)}` : '—'}</td>
          ${pathMode ? `<td>${r.wrong == null ? '<span class="muted">set road centre</span>' : `<b>${p(r.wrong)}</b>`}</td>` : `<td>${f(r.wander)} m</td>`}
          <td>±${f(r.phoneAccMedian)} m</td>
        </tr>`,
          )
          .join('')}</tbody></table></div>
      <div class="acc-legend">
        <b>Typical error</b> = half the points are closer than this (median). <b>95% within</b> = 19 of 20 points.
        <b>Shift</b> = average offset of the whole track (${pathMode ? 'to the left or right of your path' : 'compass direction from the true point'}).
        ${pathMode ? '<b>Wrong side</b> = points beyond the road centre line.' : '<b>Wander</b> = how much the points scatter around their own average while you stood still.'}
        <b>Phone said</b> = the accuracy the phone itself reported (median).
      </div>`;
  }

  function fitAccuracy() {
    const b = L.latLngBounds([]);
    acc.trackLayer.eachLayer((l) => l.getLatLng && b.extend(l.getLatLng()));
    acc.refLayer.eachLayer((l) => l.getLatLng && b.extend(l.getLatLng()));
    if (b.isValid()) acc.map.fitBounds(b, { padding: [40, 40], maxZoom: 20 });
  }

  function exportAccuracyCSV() {
    if (!acc.results.length) return toast('Tick at least one ride first.', true);
    const ref =
      acc.mode === 'point'
        ? acc.ref.point
          ? `true point ${acc.ref.point.latitude.toFixed(7)} ${acc.ref.point.longitude.toFixed(7)}`
          : 'true point not set'
        : `true path of ${acc.ref.path.length} points; road centre ${$('accSide').value || 'not set'} ${$('accSide').value ? `${$('accSideDist').value} m` : ''}`;
    const rows = [
      ['Accuracy report', new Date().toISOString(), ref],
      [],
      ['Ride', 'Bike', 'Rider', 'Start', 'Points', 'Typical error m', '95% within m', 'Worst m', 'Within 1 m %', 'Within 3 m %', 'Within 5 m %', 'Shift m', 'Shift direction', acc.mode === 'path' ? 'Wrong side %' : 'Wander m', 'Phone said m'],
      ...acc.results.map((r) => [
        r.trip.tripId,
        r.trip.vehiclePlate || r.trip.vehicleName,
        r.trip.riderName || '',
        r.trip.startTime,
        r.n,
        r.median,
        r.p95,
        r.max,
        r.in1,
        r.in3,
        r.in5,
        r.bias,
        r.biasDir || '',
        acc.mode === 'path' ? r.wrong : r.wander,
        r.phoneAccMedian,
      ]),
    ];
    const cell = (v) => {
      if (typeof v === 'number') return isFinite(v) ? String(Math.round(v * 100) / 100) : '';
      const s = String(v ?? '');
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = rows.map((r) => r.map(cell).join(',')).join('\n') + '\n';
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `accuracy-report-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // ------------------------------------------------------------------ replay (on admin or user map)

  function openReplay(trip) {
    if (!trip.trail.length) return toast('This trip has no recorded points yet.', true);
    const mapId = isAdmin() ? 'adminMap' : 'userMap';
    showPage(isAdmin() ? 'livemap' : 'nearby');
    const ctx = ensureMap(mapId);
    stopReplay(ctx);
    stopNearbyPolling();
    ctx.map.removeLayer(ctx.vehicleLayer);
    if (!isAdmin()) userPoints.layer.remove();

    const coords = trip.trail.map((p) => [p.latitude, p.longitude]);
    const r = {
      trip,
      index: 0,
      timer: null,
      speed: 5,
      layer: L.layerGroup().addTo(ctx.map),
    };
    L.polyline(coords, { color: '#FF2D55', weight: 3, opacity: 0.35, dashArray: '6, 8' }).addTo(r.layer);
    r.line = L.polyline([], { color: '#FF2D55', weight: 5, opacity: 0.9 }).addTo(r.layer);
    const start = trip.startPoint || trip.trail[0];
    const end = trip.endPoint || trip.trail[trip.trail.length - 1];
    const who = `${trip.riderName ? `🧑 ${esc(trip.riderName)}<br>` : ''}${trip.vehiclePlate ? `🔢 ${esc(trip.vehiclePlate)}<br>` : ''}`;
    L.marker([start.latitude, start.longitude], { icon: pointIcon('🟢') })
      .bindPopup(`🟢 Start point (bike taken)<br>${who}${esc(fmtDateTime(trip.startTime))}<br>${esc(fmtCoord(start))}`)
      .addTo(r.layer);
    if (trip.status !== 'active') {
      L.marker([end.latitude, end.longitude], { icon: pointIcon('🏁') })
        .bindPopup(`🏁 End point (bike dropped here)<br>${who}${esc(fmtDateTime(trip.endTime))}<br>${esc(fmtCoord(end))}`)
        .addTo(r.layer);
    }
    r.vehicle = L.marker(coords[0], {
      icon: vehicleIcon({ emoji: trip.vehicleEmoji, status: 'moving' }),
      zIndexOffset: 1000,
    }).addTo(r.layer);
    ctx.replay = r;
    ctx.map.fitBounds(L.latLngBounds(coords), { padding: [60, 60], maxZoom: 19 });

    ctx.replayBar.innerHTML = `
      <div class="replay-row">
        <span class="replay-title">🎬 ${trip.vehicleEmoji} ${trip.vehiclePlate ? `${esc(trip.vehiclePlate)} · ` : ''}${esc(trip.title || trip.vehicleName)}${trip.riderName ? ` · 🧑 ${esc(trip.riderName)}` : ''}</span>
        <span>
          <button class="btn btn-sm" data-r="csv">📊 CSV</button>
          <button class="btn btn-sm" data-r="pdf">📄 PDF</button>
          <select class="form-input" data-r="speed" style="width:auto;padding:4px 8px;font-size:12px">
            <option value="1">1x</option><option value="2">2x</option><option value="5" selected>5x</option><option value="10">10x</option>
          </select>
          <button class="btn btn-sm" data-r="close">✖ Exit replay</button>
        </span>
      </div>
      <div class="replay-row">
        <button class="btn btn-sm btn-primary" data-r="play">⏸️ Pause</button>
        <input type="range" min="0" max="${coords.length - 1}" value="0" data-r="slider" />
        <span class="small" data-r="progress" style="min-width:150px;text-align:right"></span>
      </div>`;
    ctx.replayBar.classList.remove('hidden');
    const q = (k) => ctx.replayBar.querySelector(`[data-r="${k}"]`);
    q('close').addEventListener('click', () => stopReplay(ctx));
    q('csv').addEventListener('click', () => exportTripCSV(trip));
    q('pdf').addEventListener('click', () => exportTripPDF(trip));
    q('speed').addEventListener('change', (e) => {
      r.speed = Number(e.target.value) || 5;
      if (r.timer) {
        pauseReplay(ctx);
        playReplay(ctx);
      }
    });
    q('play').addEventListener('click', () => {
      if (r.timer) pauseReplay(ctx);
      else {
        if (r.index >= coords.length - 1) r.index = 0;
        playReplay(ctx);
      }
    });
    q('slider').addEventListener('input', (e) => {
      pauseReplay(ctx);
      renderReplayFrame(ctx, Number(e.target.value));
    });
    r.q = q;
    renderReplayFrame(ctx, 0);
    playReplay(ctx);
  }

  function renderReplayFrame(ctx, index) {
    const r = ctx.replay;
    if (!r) return;
    const trail = r.trip.trail;
    r.index = Math.max(0, Math.min(index, trail.length - 1));
    const p = trail[r.index];
    r.line.setLatLngs(trail.slice(0, r.index + 1).map((x) => [x.latitude, x.longitude]));
    r.vehicle.setLatLng([p.latitude, p.longitude]);
    r.q('slider').value = r.index;
    r.q('progress').textContent = `${r.index + 1}/${trail.length} · ${(p.speedKmh || 0).toFixed(0)} km/h${p.recordedAt ? ` · ${new Date(p.recordedAt).toLocaleTimeString()}` : ''}`;
  }

  function playReplay(ctx) {
    const r = ctx.replay;
    if (!r || r.timer) return;
    r.q('play').textContent = '⏸️ Pause';
    r.timer = setInterval(() => {
      if (r.index >= r.trip.trail.length - 1) return pauseReplay(ctx);
      renderReplayFrame(ctx, r.index + 1);
    }, Math.max(60, Math.round(500 / r.speed)));
  }

  function pauseReplay(ctx) {
    const r = ctx.replay;
    if (!r) return;
    clearInterval(r.timer);
    r.timer = null;
    r.q('play').textContent = '▶️ Play';
  }

  function stopReplay(ctx) {
    if (!ctx || !ctx.replay) return;
    clearInterval(ctx.replay.timer);
    ctx.map.removeLayer(ctx.replay.layer);
    ctx.replay = null;
    ctx.replayBar.classList.add('hidden');
    ctx.replayBar.innerHTML = '';
    ctx.vehicleLayer.addTo(ctx.map);
    if (ctx.id === 'userMap') {
      userPoints.layer.addTo(ctx.map);
      if (state.page === 'nearby') startNearbyPolling();
    } else if (state.page === 'livemap') {
      renderLiveMap(false);
    }
  }

  // ------------------------------------------------------------------ USER: available bikes

  // Riders see the available bikes nearest to them (or to the map centre). Rides are started in the
  // mobile app by typing the number written on the bike.
  const userPoints = {
    me: null, // the rider's own location, when the browser shares it
    layer: L.layerGroup(),
    timer: null,
  };

  function nearbyCentre() {
    if (userPoints.me) return userPoints.me;
    const c = ensureMap('userMap').map.getCenter();
    return { latitude: c.lat, longitude: c.lng };
  }

  function drawMe() {
    const ctx = ensureMap('userMap');
    if (!ctx.map.hasLayer(userPoints.layer) && !ctx.replay) userPoints.layer.addTo(ctx.map);
    userPoints.layer.clearLayers();
    const me = userPoints.me;
    if (me) {
      L.marker([me.latitude, me.longitude], { icon: pointIcon('📍'), zIndexOffset: 900 }).bindPopup('📍 You').addTo(userPoints.layer);
    }
  }

  async function refreshNearby() {
    const ctx = ensureMap('userMap');
    if (ctx.replay) return;
    drawMe();
    const c = nearbyCentre();
    const params = new URLSearchParams({ lat: c.latitude, lng: c.longitude, radiusKm: 5, rideable: 'true' });
    $('nearbyHint').textContent = userPoints.me
      ? 'NEAREST TO YOU · START WITHIN 50 M OF THE BIKE'
      : 'AROUND THE MAP CENTRE · MOVE THE MAP OR USE YOUR LOCATION';
    try {
      const data = await api('GET', `/api/vehicles/nearby?${params}`);
      syncMarkers(ctx, data.vehicles, {
        popupExtra: (v) =>
          `<div>🔢 Bike number: <b>${esc(v.plateNumber || '—')}</b></div><div>📍 ${fmtMeters(v.distanceMeters)} away</div>`,
      });
      $('nearbyList').innerHTML = data.vehicles.length
        ? data.vehicles
            .map(
              (v) => `
          <div class="list-item" data-id="${esc(v.vehicleId)}">
            <div class="list-emoji">${v.emoji}</div>
            <div class="list-main">
              <div class="list-title">${esc(v.plateNumber || v.name)}</div>
              <div class="list-sub">${esc(v.name)} · ${esc(v.typeLabel)}</div>
              <div class="list-sub">📍 ${fmtMeters(v.distanceMeters)} away</div>
            </div>
          </div>`,
            )
            .join('')
        : '<div class="empty">No available bikes within 5 km.</div>';
      $('nearbyList')
        .querySelectorAll('.list-item')
        .forEach((el) =>
          el.addEventListener('click', () => {
            const v = data.vehicles.find((x) => x.vehicleId === el.dataset.id);
            if (v && v.lastPoint) {
              ctx.map.setView([v.lastPoint.latitude, v.lastPoint.longitude], 18);
              const m = ctx.markers.get(v.vehicleId);
              if (m) m.openPopup();
            }
          }),
        );
    } catch (e) {
      $('nearbyList').innerHTML = `<div class="empty">${esc(e.message)}</div>`;
    }
  }

  function startNearbyPolling() {
    stopNearbyPolling();
    refreshNearby();
    userPoints.timer = setInterval(refreshNearby, 5000);
  }

  function stopNearbyPolling() {
    clearInterval(userPoints.timer);
    userPoints.timer = null;
  }

  function useMyLocation() {
    if (!navigator.geolocation) return toast('This browser cannot share its location. Move the map instead.', true);
    toast('📡 Getting your location…');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        userPoints.me = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
        ensureMap('userMap').map.setView([pos.coords.latitude, pos.coords.longitude], 16);
        refreshNearby();
      },
      (err) => {
        const insecure = !window.isSecureContext ? ' Browsers only share location on https:// or localhost.' : '';
        toast(`Could not get your location (${err.message}).${insecure} Move the map instead.`, true);
      },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }

  let nearbyMoveTimer = null;
  function initNearby() {
    $('btnUseMyLocation').addEventListener('click', useMyLocation);
  }

  // Without the rider's location, the list follows the map: refresh shortly after it stops moving.
  function onUserMapMoved() {
    if (userPoints.me || state.page !== 'nearby') return;
    clearTimeout(nearbyMoveTimer);
    nearbyMoveTimer = setTimeout(refreshNearby, 400);
  }

  function onUserMapClick() {}

  // ------------------------------------------------------------------ boot

  async function boot() {
    try {
      const t = await api('GET', '/api/vehicle-types');
      state.types = t.types;
      state.typeMap = new Map(t.types.map((x) => [x.id, x]));
      state.statusEmoji = t.statusEmoji;
    } catch (e) {
      toast('Cannot reach the server API.', true);
    }

    initAuth();
    initVehicleModal();
    initUserModal();
    initPasswordModal();
    initNearby();

    $('btnLogout').addEventListener('click', () => logout());
    $('btnRefreshOverview').addEventListener('click', renderOverview);
    $('btnAddVehicleAdmin').addEventListener('click', () => openVehicleModal(null));
    $('vehicleSearch').addEventListener('input', renderVehicleTable);
    $('vehicleFilterType').addEventListener('change', renderVehicleTable);
    $('liveFilterStatus').addEventListener('change', () => renderLiveMap(false));
    $('liveFilterType').addEventListener('change', () => renderLiveMap(false));
    $('liveSearch').addEventListener('input', () => renderLiveMap(false));
    // Enter on an exact bike number jumps straight to that bike.
    $('liveSearch').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const list = filteredLiveVehicles();
      if (list.length === 1) focusVehicle(list[0].vehicleId);
      else if (list.length > 1) fitToVehicles(ensureMap('adminMap'), list);
    });
    $('tripFilterVehicle').addEventListener('change', renderTrips);
    $('btnFitFleet').addEventListener('click', () =>
      fitToVehicles(ensureMap('adminMap'), filteredLiveVehicles(), [...state.users.values()]),
    );

    // Audio toggle lives in the top bar for admins.
    const audioBtn = document.createElement('button');
    audioBtn.className = 'btn btn-ghost';
    audioBtn.type = 'button';
    audioBtn.textContent = '🔊';
    audioBtn.title = 'Voice alerts (online/offline/overspeed)';
    audioBtn.addEventListener('click', () => {
      state.audio = !state.audio;
      audioBtn.textContent = state.audio ? '🔊' : '🔇';
      if (state.audio) speak('Voice alerts on');
    });
    $('btnLogout').before(audioBtn);

    if (loadSession()) startApp();
    else $('authView').classList.remove('hidden');
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
