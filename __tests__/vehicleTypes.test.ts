import {
  VEHICLE_TYPES,
  STATUS_EMOJI,
  getVehicleType,
  getVehicleStatus,
  isValidVehicleType,
} from '../shared/vehicleTypes';

describe('electric vehicle types', () => {
  it('gives every type a unique id and an emoji', () => {
    const ids = VEHICLE_TYPES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    VEHICLE_TYPES.forEach((t) => {
      expect(t.emoji.length).toBeGreaterThan(0);
      expect(t.label.length).toBeGreaterThan(0);
    });
  });

  it('has only e-bikes and e-cycles', () => {
    expect(VEHICLE_TYPES.map((t) => t.id)).toEqual(['e-bike', 'e-cycle']);
    expect(getVehicleType('e-bike').emoji).toBe('🏍️');
    expect(getVehicleType('e-cycle').emoji).toBe('🚲');
  });

  it('falls back to the default type for unknown or removed ids', () => {
    expect(getVehicleType('rocket').id).toBe('e-bike');
    expect(getVehicleType('e-scooter').id).toBe('e-bike');
    expect(isValidVehicleType('rocket')).toBe(false);
    expect(isValidVehicleType('e-truck')).toBe(false);
    expect(isValidVehicleType('e-cycle')).toBe(true);
  });

  it('derives status from the last point', () => {
    expect(getVehicleStatus(null)).toBe('offline');
    expect(getVehicleStatus({ isOnline: false, isStreaming: false })).toBe('offline');
    expect(getVehicleStatus({ isOnline: true, isStreaming: true, speedKmh: 0 })).toBe('idle');
    expect(getVehicleStatus({ isOnline: true, isStreaming: false, speedKmh: 20 })).toBe('idle');
    expect(getVehicleStatus({ isOnline: true, isStreaming: true, speedKmh: 12 })).toBe('moving');
    expect(STATUS_EMOJI.moving).toBe('🟢');
  });
});
