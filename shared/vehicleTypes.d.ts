// Type declarations for shared/vehicleTypes.js (consumed by the React Native app).

export type VehicleTypeId = 'e-bike' | 'e-cycle';

export type VehicleStatus = 'moving' | 'idle' | 'offline';

export interface VehicleTypeInfo {
  id: VehicleTypeId;
  label: string;
  emoji: string;
  wheels: number;
}

export const VEHICLE_TYPES: VehicleTypeInfo[];
export const STATUS_EMOJI: Record<VehicleStatus, string>;
export const DEFAULT_TYPE: VehicleTypeId;
export function getVehicleType(typeId: string | undefined | null): VehicleTypeInfo;
export function isValidVehicleType(typeId: string): boolean;
export function getVehicleStatus(
  lastPoint: { isOnline?: boolean; isStreaming?: boolean; speedKmh?: number } | null | undefined,
): VehicleStatus;
