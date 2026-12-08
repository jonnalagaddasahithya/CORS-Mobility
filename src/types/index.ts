// Shared type definitions used across services and components

export interface RouteCoordinate {
  latitude: number;
  longitude: number;
}

/**
 * Where a position came from, best to worst:
 *  - rtk-fixed : external RTK receiver with CORS corrections, integer ambiguities fixed (~1–2 cm)
 *  - rtk-float : external RTK receiver with CORS corrections, float solution (~10–50 cm)
 *  - dgnss     : external receiver with code-differential corrections (~0.3–1 m)
 *  - gnss      : external receiver or phone GNSS chip, no corrections (~1–5 m)
 *  - network   : Wi-Fi / cell estimate (~20–100 m), only used until the first GNSS fix
 */
export type FixType = 'rtk-fixed' | 'rtk-float' | 'dgnss' | 'gnss' | 'network';
export type PositionSource = 'rtk-receiver' | 'phone-gnss' | 'network';

/** One satellite the phone's GNSS chip can see. */
export interface SatelliteInfo {
  svid: number;
  constellation: string;
  /** Carrier-to-noise density, dB-Hz. < 20 weak, 20–30 usable, > 30 good. */
  cn0: number;
  elevation: number;
  azimuth: number;
  used: boolean;
  /** Carrier frequency, MHz (-1 if unknown). ~1575 L1/E1, ~1176 L5/E5a. */
  frequencyMHz: number;
}

/** Live snapshot of the GNSS sky, ~1 Hz. */
export interface GnssSky {
  satellites: SatelliteInfo[];
  satellitesUsed: number;
  satellitesVisible: number;
  dualFrequency: boolean;
  /** Time to first fix of this session, ms (-1 = no fix yet). */
  ttffMs: number;
  searchingForMs: number;
  /** -1 = no GNSS fix yet this session. */
  lastGpsFixAgoMs: number;
}

/** GNSS details stored with every location point on the server. */
export interface GnssMeta {
  source: PositionSource;
  satellitesUsed?: number;
  satellitesVisible?: number;
  meanCn0?: number;
  altitude?: number;
  dualFrequency?: boolean;
  constellations?: string[];
}

/** A single measurement fed into the PositionEngine. */
export interface GnssFix {
  latitude: number;
  longitude: number;
  altitude?: number;
  /** 1-sigma horizontal error per axis, metres (north / east). */
  sigmaNorth: number;
  sigmaEast: number;
  /** Ground speed in m/s if the receiver reports it, else undefined. */
  speed?: number;
  speedAccuracy?: number;
  timestamp: number;
  fixType: FixType;
  source: PositionSource;
  satellites?: number;
  satellitesVisible?: number;
  meanCn0?: number;
  hdop?: number;
  /** Seconds since the last differential correction was applied (RTK only). */
  correctionAgeSec?: number;
}

export type MotionState = 'stationary' | 'moving' | 'unknown';

/** What the UI shows — filtered, motion-gated output of the PositionEngine. */
export interface CorrectedPosition {
  latitude: number;
  longitude: number;
  rawLatitude: number;
  rawLongitude: number;
  /** Horizontal 1-sigma radius (CEP68-like), metres. */
  accuracyMeters: number;
  source: PositionSource;
  fixType: FixType;
  motion: MotionState;
  /** Number of fixes averaged into the held position while stationary. */
  averagedSamples: number;
  altitude?: number;
  satellites?: number;
  satellitesVisible?: number;
  meanCn0?: number;
  correctionAgeSec?: number;
  timestamp: number;
}

export interface RTKFix {
  latitude: number;
  longitude: number;
  altitude: number;
  accuracyMeters: number;
  sigmaNorth: number;
  sigmaEast: number;
  fixQuality: number;
  satellites: number;
  hdop: number;
  correctionAgeSec?: number;
  speed?: number;
  /** The raw GGA sentence, re-sent to the NTRIP caster for VRS / nearest-base mountpoints. */
  gga: string;
}

export interface NtripConfig {
  host: string;
  port: number;
  mountpoint: string;
  username?: string;
  password?: string;
}

export interface ReceiverConfig {
  /** Advertised BLE name (prefix match). */
  deviceName: string;
  serviceUUID: string;
  /** Characteristic the receiver streams NMEA on (notify). */
  rxCharacteristicUUID: string;
  /** Characteristic RTCM corrections are written to. Often the same as rx on UART bridges. */
  txCharacteristicUUID: string;
}

export interface GnssCapabilities {
  dualFrequency: boolean;
  rawMeasurements: boolean;
  constellations: string[];
  satellitesUsed: number;
  satellitesVisible: number;
  hardwareModel?: string;
}

export type Unsubscribe = () => void;
