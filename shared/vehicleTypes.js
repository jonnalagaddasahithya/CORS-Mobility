/* eslint-env node */
// shared/vehicleTypes.js
// Single source of truth for electric-vehicle types and their emojis.
// Used by the Node server (require), the React Native app (import, typed by
// vehicleTypes.d.ts) and the web dashboard (served as JSON at /api/vehicle-types).
//
// The fleet has two kinds of vehicle only: e-bikes and e-cycles.

const VEHICLE_TYPES = [
  { id: 'e-bike', label: 'E-Bike', emoji: '🏍️', wheels: 2 },
  { id: 'e-cycle', label: 'E-Cycle', emoji: '🚲', wheels: 2 },
];

// Status emojis shown next to a vehicle everywhere (app + dashboard).
const STATUS_EMOJI = {
  moving: '🟢',
  idle: '🟡',
  offline: '🔴',
};

const DEFAULT_TYPE = 'e-bike';

function getVehicleType(typeId) {
  return VEHICLE_TYPES.find((t) => t.id === typeId) || VEHICLE_TYPES.find((t) => t.id === DEFAULT_TYPE);
}

function isValidVehicleType(typeId) {
  return VEHICLE_TYPES.some((t) => t.id === typeId);
}

/**
 * Derive a vehicle's live status from its last point.
 * moving  = online and > 1 km/h
 * idle    = online but stationary, or streaming paused
 * offline = no recent heartbeat
 */
function getVehicleStatus(lastPoint) {
  if (!lastPoint || !lastPoint.isOnline) return 'offline';
  if (lastPoint.isStreaming && (lastPoint.speedKmh || 0) > 1) return 'moving';
  return 'idle';
}

module.exports = {
  VEHICLE_TYPES,
  STATUS_EMOJI,
  DEFAULT_TYPE,
  getVehicleType,
  isValidVehicleType,
  getVehicleStatus,
};
