import crypto from 'node:crypto';
import config from '../../config/index.js';

const STEP_SECONDS = 30;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const currentStep = () => Math.floor(Date.now() / 1000 / STEP_SECONDS);

/** The 6-digit authenticator-app code for one 30-second step (RFC 6238). */
export function codeForStep(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', secret).update(counter).digest();
  const number = mac.readUInt32BE(mac[19] & 0xf) & 0x7fffffff;
  return String(number % 1_000_000).padStart(6, '0');
}

/** The step a code belongs to, allowing 30 seconds of clock drift either way, or null. */
export function matchingStep(secret, code) {
  const now = currentStep();
  return [now, now - 1, now + 1].find((step) => codeForStep(secret, step) === code) ?? null;
}

/** 20 random bytes, plus the base32 text authenticator apps expect. */
export function generateSecret() {
  const secret = crypto.randomBytes(20);
  const bits = [...secret].map((byte) => byte.toString(2).padStart(8, '0')).join('');
  const base32 = bits.match(/.{5}/g).map((five) => BASE32[parseInt(five, 2)]).join('');
  return { secret, base32 };
}

const encryptionKey = () => crypto.createHash('sha256').update(config.env.adminSecretKey).digest();

/** Encrypted so that a copy of the database alone can't produce sign-in codes. */
export function encryptSecret(secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

export function decryptSecret(stored) {
  const raw = Buffer.from(stored, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
}
