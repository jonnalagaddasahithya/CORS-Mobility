// Types for the fleet API (server/api.js).
import type { VehicleStatus, VehicleTypeId } from '../../shared/vehicleTypes';
import type { GnssMeta } from './index';

export type Role = 'admin' | 'user';

export interface LatLng {
  latitude: number;
  longitude: number;
}

export interface User {
  userId: string;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  isActive: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  vehicleCount?: number;
}

export interface LastPoint extends LatLng {
  accuracyMeters: number | null;
  speedKmh: number;
  headingDeg: number | null;
  fixType: string | null;
  gnss?: GnssMeta | null;
  isOnline: boolean;
  isStreaming: boolean;
  activeTripId: string | null;
  updatedAt: string;
}

export type Availability = 'available' | 'in_use' | 'maintenance';

export interface Vehicle {
  vehicleId: string;
  name: string;
  type: VehicleTypeId;
  typeLabel: string;
  emoji: string;
  status: VehicleStatus;
  statusEmoji: string;
  /** Shared fleet vehicle: any registered user can take it. */
  isShared: boolean;
  availability: Availability;
  lastPoint: LastPoint | null;
  plateNumber?: string | null;
  ownerUserId?: string;
  ownerName?: string | null;
  isDemo?: boolean;
  currentRideId?: string | null;
  currentRiderUserId?: string | null;
  currentRiderName?: string | null;
  createdAt?: string;
  // nearby search only
  distanceMeters?: number;
  isMine?: boolean;
  canTake?: boolean;
}

export interface TripPoint extends LatLng {
  at: string;
  accuracyMeters?: number | null;
  fixType?: string | null;
  gnss?: GnssMeta | null;
}

export interface Trip {
  tripId: string;
  vehicleId: string;
  vehicleName: string;
  vehiclePlate?: string | null;
  vehicleEmoji: string;
  title: string | null;
  kind: 'tracking' | 'ride';
  riderUserId: string | null;
  riderName: string | null;
  status: 'active' | 'completed';
  startPoint: TripPoint | null;
  endPoint: TripPoint | null;
  startTime: string;
  endTime: string | null;
  distanceCm: number;
  pointCount: number;
  maxSpeedKmh: number;
  trail?: Array<LatLng & { speedKmh: number; recordedAt: string | null; accuracyMeters: number | null }>;
}

/** A ride: a user took a shared vehicle. Same shape as a trip, plus the vehicle. */
export interface Ride extends Trip {
  vehicle: Vehicle | null;
}

export interface Position extends LatLng {
  accuracyMeters?: number;
  fixType?: string;
  /** Raw GNSS details for this point (source, satellites, signal strength, altitude). */
  gnss?: GnssMeta;
}

export interface AdminStats {
  rides: { active: number; today: number };
  vehicles: {
    total: number;
    online: number;
    shared: number;
    available: number;
    inUse: number;
    maintenance: number;
    moving: number;
    idle: number;
    offline: number;
    byType: Array<{ type: VehicleTypeId; label: string; emoji: string; count: number }>;
  };
  users: { total: number; admins: number; users: number };
  trips: { active: number; today: number };
  history: { pointsToday: number; distanceKmToday: number };
}

export interface Session {
  host: string;
  token: string;
  user: User;
}
