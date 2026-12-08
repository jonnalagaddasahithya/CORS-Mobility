// REST client for the CorsMobility server (server/api.js).
import { AdminStats, Availability, Position, Ride, Session, Trip, User, Vehicle } from '../types/fleet';
import type { VehicleTypeId } from '../../shared/vehicleTypes';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Turn the "Server address" field into a URL.
 *  - "https://…" or "http://…" is used as typed.
 *  - A LAN address (IP, localhost, or anything with a :port) gets http://, e.g. 192.168.1.5:3000.
 *  - A plain domain gets https://, e.g. my-fleet.trycloudflare.com: a public server reachable over
 *    mobile data from anywhere, no USB cable or shared Wi-Fi needed.
 */
export function baseUrl(host: string): string {
  const trimmed = host.trim().replace(/\/+$/, '');
  const scheme = trimmed.match(/^(https?):\/\//i);
  if (scheme) return `${scheme[1].toLowerCase()}://${trimmed.slice(scheme[0].length)}`;
  const isLan =
    /:\d+$/.test(trimmed) ||
    /^(localhost|\d{1,3}(\.\d{1,3}){3})$/i.test(trimmed) ||
    /\.(local|lan|home)$/i.test(trimmed);
  return `${isLan ? 'http' : 'https'}://${trimmed}`;
}

/** Called when the server says the session is no longer valid (expired, disabled, deleted). */
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null) {
  onUnauthorized = fn;
}

async function request<T>(
  host: string,
  method: string,
  path: string,
  body?: unknown,
  token?: string,
  timeoutMs = 10000,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${baseUrl(host)}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch {
    throw new ApiError(
      0,
      `Cannot reach the server at ${baseUrl(host)}. Check the address and your internet connection` +
        (/^https:/.test(baseUrl(host)) ? '.' : ' (a LAN address only works on the same Wi-Fi or over USB).'),
    );
  } finally {
    clearTimeout(timer);
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch {}
  if (res.status === 401 && token && onUnauthorized) onUnauthorized();
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || `Request failed (${res.status})`);
  return data as T;
}

export interface AuthResponse {
  token: string;
  user: User;
  vehicle?: Vehicle | null;
}

export interface RegisterInput {
  name: string;
  email: string;
  phone?: string;
  password: string;
  vehicle?: { name: string; type: VehicleTypeId; plateNumber?: string } | null;
}

export interface VehicleInput {
  name: string;
  type: VehicleTypeId;
  plateNumber?: string;
  ownerUserId?: string;
  isShared?: boolean;
  availability?: Exclude<Availability, 'in_use'>;
}

export interface HealthResponse {
  status: string;
  database: 'connected' | 'disconnected';
}

export const authApi = {
  /** Public: is the server reachable, and is it connected to MongoDB? */
  health: (host: string) => request<HealthResponse>(host, 'GET', '/api/health', undefined, undefined, 5000),
  login: (host: string, email: string, password: string) =>
    request<AuthResponse>(host, 'POST', '/api/auth/login', { email, password }),
  register: (host: string, input: RegisterInput) => request<AuthResponse>(host, 'POST', '/api/auth/register', input),
};

/** All calls that need a logged-in session. */
export function createApi(session: Pick<Session, 'host' | 'token'>) {
  const { host, token } = session;
  const call = <T>(method: string, path: string, body?: unknown) => request<T>(host, method, path, body, token);
  return {
    me: () => call<{ user: User; vehicles: Vehicle[]; currentRide: Ride | null }>('GET', '/api/auth/me'),
    vehicles: () => call<{ vehicles: Vehicle[] }>('GET', '/api/vehicles'),
    createVehicle: (input: VehicleInput) => call<{ vehicle: Vehicle }>('POST', '/api/vehicles', input),
    updateVehicle: (id: string, input: Partial<VehicleInput>) =>
      call<{ vehicle: Vehicle }>('PUT', `/api/vehicles/${encodeURIComponent(id)}`, input),
    deleteVehicle: (id: string) => call<{ status: string }>('DELETE', `/api/vehicles/${encodeURIComponent(id)}`),
    nearby: (lat: number, lng: number, radiusKm: number, opts: { onlineOnly?: boolean; rideable?: boolean } = {}) =>
      call<{ vehicles: Vehicle[]; radiusKm: number; pickupRadiusMeters: number }>(
        'GET',
        `/api/vehicles/nearby?lat=${lat}&lng=${lng}&radiusKm=${radiusKm}` +
          `${opts.onlineOnly ? '&onlineOnly=true' : ''}${opts.rideable ? '&rideable=true' : ''}`,
      ),
    parkVehicle: (id: string, position: Position) =>
      call<{ vehicle: Vehicle }>('POST', `/api/vehicles/${encodeURIComponent(id)}/park`, { position }),
    // Rides: take a shared vehicle, ride anywhere, end anywhere.
    /** Start a ride on the bike in front of you, by the number written on it. */
    startRide: (plateNumber: string, position: Position) =>
      call<{ ride: Ride }>('POST', '/api/rides', { plateNumber, position }),
    currentRide: () => call<{ ride: Ride | null }>('GET', '/api/rides/current'),
    rides: () => call<{ rides: Trip[] }>('GET', '/api/rides'),
    endRide: (rideId: string, position?: Position) =>
      call<{ ride: Ride }>('POST', `/api/rides/${encodeURIComponent(rideId)}/end`, position ? { position } : {}),
    trips: (vehicleId?: string) =>
      call<{ trips: Trip[] }>('GET', `/api/trips?limit=100${vehicleId ? `&vehicleId=${encodeURIComponent(vehicleId)}` : ''}`),
    trip: (tripId: string) => call<{ trip: Trip }>('GET', `/api/trips/${encodeURIComponent(tripId)}`),
    deleteTrip: (tripId: string) => call<{ status: string }>('DELETE', `/api/trips/${encodeURIComponent(tripId)}`),
    stats: () => call<AdminStats>('GET', '/api/admin/stats'),
    users: () => call<{ users: User[] }>('GET', '/api/admin/users'),
    updateUser: (userId: string, changes: { role?: 'admin' | 'user'; isActive?: boolean }) =>
      call<{ user: User }>('PUT', `/api/admin/users/${encodeURIComponent(userId)}`, changes),
    sendLocation: (payload: {
      vehicleId: string;
      position: Position;
      isStreaming: boolean;
    }) =>
      call<{ status: string; tripId: string | null; rideId: string | null; receivedAt: string }>(
        'POST',
        '/api/location',
        payload,
      ),
    /** Live tracking of this user's phone while the app is open (isActive=false when it closes). */
    sendMyLocation: (position: Position, isActive: boolean) =>
      call<{ status: 'live' | 'offline'; sessionId: string; stored: boolean }>('POST', '/api/me/location', {
        position,
        isActive,
      }),
  };
}

export type Api = ReturnType<typeof createApi>;
