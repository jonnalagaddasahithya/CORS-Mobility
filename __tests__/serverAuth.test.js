/**
 * @jest-environment node
 */
/* eslint-env node */
process.env.JWT_SECRET = 'test-secret-for-jest-only-0123456789abcdef';
const { hashPassword, verifyPassword, createToken, verifyToken } = require('../server/auth');

describe('server auth', () => {
  it('hashes passwords with a random salt and verifies them', async () => {
    const a = await hashPassword('Passw0rd!');
    const b = await hashPassword('Passw0rd!');
    expect(a).not.toBe(b);
    expect(a.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('Passw0rd!', a)).toBe(true);
    expect(await verifyPassword('wrong', a)).toBe(false);
    expect(await verifyPassword('Passw0rd!', 'garbage')).toBe(false);
  });

  it('issues tokens that verify and carry the role', () => {
    const token = createToken({ userId: 'usr_1', role: 'admin', name: 'A' });
    const payload = verifyToken(token);
    expect(payload.sub).toBe('usr_1');
    expect(payload.role).toBe('admin');
  });

  it('rejects tampered tokens', () => {
    const token = createToken({ userId: 'usr_1', role: 'user', name: 'A' });
    const [h, , sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ sub: 'usr_1', role: 'admin', exp: 9999999999 })).toString('base64url');
    expect(verifyToken(`${h}.${forged}.${sig}`)).toBeNull();
    expect(verifyToken('not-a-token')).toBeNull();
    expect(verifyToken(undefined)).toBeNull();
  });
});
