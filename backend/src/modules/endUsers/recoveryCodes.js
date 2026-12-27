import crypto from 'node:crypto';
import { env } from '../../config/env.js';

export const RECOVERY_CODE_COUNT = 10;
export const RECOVERY_CODE_LENGTH = 12;
// 32-character alphabet omitting ambiguous glyphs (0, O, 1, I)
export const RECOVERY_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function deriveRecoveryPepper() {
  if (!env.V2_ENCRYPTION_KEY) {
    throw new Error('V2_ENCRYPTION_KEY is required for recovery code hashing');
  }
  return crypto
    .createHmac('sha256', Buffer.from(env.V2_ENCRYPTION_KEY, 'hex'))
    .update('authguard-recovery-code-v1')
    .digest();
}

export function formatRecoveryCode(raw) {
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

export function generateRecoveryCode() {
  let raw = '';
  for (let i = 0; i < RECOVERY_CODE_LENGTH; i += 1) {
    raw += RECOVERY_CODE_ALPHABET[crypto.randomInt(RECOVERY_CODE_ALPHABET.length)];
  }
  return formatRecoveryCode(raw);
}

export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT) {
  const codes = new Set();
  while (codes.size < count) {
    codes.add(generateRecoveryCode());
  }
  return [...codes];
}

export function normalizeRecoveryCode(input) {
  if (typeof input !== 'string') return '';
  return input.trim().toUpperCase().replace(/[\s-]+/g, '');
}

export function isValidNormalizedRecoveryCode(normalized) {
  if (normalized.length !== RECOVERY_CODE_LENGTH) return false;
  for (const ch of normalized) {
    if (!RECOVERY_CODE_ALPHABET.includes(ch)) return false;
  }
  return true;
}

export function hashRecoveryCode(code) {
  const normalized = normalizeRecoveryCode(code);
  const pepper = deriveRecoveryPepper();
  return crypto.createHmac('sha256', pepper).update(normalized).digest('hex');
}

export function safeCompareHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (!/^[a-f0-9]{64}$/i.test(a) || !/^[a-f0-9]{64}$/i.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export function verifyRecoveryCodeHash(code, storedHash) {
  const normalized = normalizeRecoveryCode(code);
  if (!isValidNormalizedRecoveryCode(normalized)) return false;
  return safeCompareHex(hashRecoveryCode(normalized), storedHash);
}
