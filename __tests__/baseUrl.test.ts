import { baseUrl } from '../src/services/api';

describe('baseUrl (Server address field)', () => {
  it('keeps an explicit scheme', () => {
    expect(baseUrl('https://fleet.example.com/')).toBe('https://fleet.example.com');
    expect(baseUrl('http://10.0.0.5:3000')).toBe('http://10.0.0.5:3000');
    expect(baseUrl(' HTTPS://Fleet.example.com ')).toBe('https://Fleet.example.com');
  });

  it('uses http for LAN / USB addresses', () => {
    expect(baseUrl('localhost:3000')).toBe('http://localhost:3000');
    expect(baseUrl('192.168.1.5:3000')).toBe('http://192.168.1.5:3000');
    expect(baseUrl('10.0.2.2')).toBe('http://10.0.2.2');
    expect(baseUrl('mypc.local')).toBe('http://mypc.local');
  });

  it('uses https for a public domain (works over mobile data)', () => {
    expect(baseUrl('abc-def.trycloudflare.com')).toBe('https://abc-def.trycloudflare.com');
    expect(baseUrl('fleet.example.com')).toBe('https://fleet.example.com');
  });
});
