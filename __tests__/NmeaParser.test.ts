import { NmeaState, buildGGA, nmeaChecksumOk } from '../src/services/NmeaParser';

function cs(body: string) {
  let c = 0;
  for (const ch of body) c ^= ch.charCodeAt(0);
  return `$${body}*${c.toString(16).toUpperCase().padStart(2, '0')}`;
}

describe('NmeaParser', () => {
  it('round-trips a generated GGA', () => {
    const gga = buildGGA(13.7168123, 79.5909456, 152.3, 18);
    expect(nmeaChecksumOk(gga)).toBe(true);
    const fix = new NmeaState().push(gga)!;
    expect(fix.latitude).toBeCloseTo(13.7168123, 7);
    expect(fix.longitude).toBeCloseTo(79.5909456, 7);
    expect(fix.satellites).toBe(18);
  });

  it('uses GST sigma for an RTK fixed epoch', () => {
    const p = new NmeaState();
    expect(p.push(cs('GNGST,101500.00,0.01,0.012,0.009,45,0.008,0.011,0.02'))).toBeNull();
    const fix = p.push(cs('GNGGA,101500.00,1343.0088,N,07935.4567,E,4,24,0.6,152.3,M,-90.1,M,1.0,0123'))!;
    expect(fix.fixQuality).toBe(4);
    expect(fix.sigmaNorth).toBeCloseTo(0.008);
    expect(fix.sigmaEast).toBeCloseTo(0.011);
    expect(fix.correctionAgeSec).toBe(1);
  });

  it('rejects bad checksums', () => {
    expect(new NmeaState().push('$GNGGA,101500.00,1343.0088,N,07935.4567,E,4,24,0.6,152.3,M,-90.1,M,1.0,0123*00')).toBeNull();
  });
});
