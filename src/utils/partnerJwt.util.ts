import { createHmac, randomUUID, timingSafeEqual } from 'crypto';

// Bearer token LAH issues to VietQR (partner-side token_generate) and later verifies on transaction-sync.
export const PARTNER_JWT_TTL_SECONDS = 300;
export const PARTNER_JWT_MIN_SECRET_LENGTH = 32;
const ISSUER = 'lah-api';
const AUDIENCE = 'vietqr';
const HEADER = Buffer.from(JSON.stringify({ alg: 'HS512', typ: 'JWT' })).toString('base64url');

const sign = (secret: string, data: string) => createHmac('sha512', secret).update(data).digest();

export function signPartnerJwt(secret: string, nowSec: number): { token: string; expiresIn: number } {
  const payload = { iss: ISSUER, aud: AUDIENCE, iat: nowSec, exp: nowSec + PARTNER_JWT_TTL_SECONDS, jti: randomUUID() };
  const data = HEADER + '.' + Buffer.from(JSON.stringify(payload)).toString('base64url');
  return { token: data + '.' + sign(secret, data).toString('base64url'), expiresIn: PARTNER_JWT_TTL_SECONDS };
}

const decode = (part: string): Record<string, unknown> | null => {
  try {
    const value = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
};

export function verifyPartnerJwt(secret: string, token: string, nowSec: number): boolean {
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) return false;
  const header = decode(parts[0]);
  if (!header || header.alg !== 'HS512') return false;
  const expected = sign(secret, parts[0] + '.' + parts[1]);
  const actual = Buffer.from(parts[2], 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return false;
  const payload = decode(parts[1]);
  return !!payload && payload.iss === ISSUER && payload.aud === AUDIENCE
    && typeof payload.exp === 'number' && nowSec < payload.exp;
}
