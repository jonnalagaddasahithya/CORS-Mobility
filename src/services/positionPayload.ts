// What the app sends to the server for one position: the precise coordinates plus the raw
// GNSS details behind them (source, satellites, signal strength, altitude).
import { CorrectedPosition } from '../types';
import { Position } from '../types/fleet';

export function toPositionPayload(p: CorrectedPosition): Position {
  return {
    latitude: p.latitude,
    longitude: p.longitude,
    accuracyMeters: p.accuracyMeters,
    fixType: p.fixType,
    gnss: {
      source: p.source,
      satellitesUsed: p.satellites,
      satellitesVisible: p.satellitesVisible,
      meanCn0: p.meanCn0,
      altitude: p.altitude,
    },
  };
}
