import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import config from '../../config/index.js';
import { withTransaction } from '../../db/pool.js';
import { AppError } from '../../utils/AppError.js';
import { generateToken } from '../../utils/token.js';
import { decryptSecret, encryptSecret, matchingStep } from './totp.js';
import * as adminAuthRepository from './adminAuth.repository.js';

const BCRYPT_SALT_ROUNDS = 12;
const BACKUP_CODE_COUNT = 10;
// Compared against when the email is unknown, so both cases take equally long.
const DUMMY_HASH = bcrypt.hashSync(crypto.randomUUID(), BCRYPT_SALT_ROUNDS);

export const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

const hashBackupCode = (code) => hashToken(code.replace(/[^0-9a-f]/gi, '').toLowerCase());

/** Spends an authenticator or backup code. Each one works only once. */
async function useCode(admin, code) {
  if (/^\d{6}$/.test(code)) {
    const step = matchingStep(decryptSecret(admin.totp_secret), code);
    return step !== null && adminAuthRepository.claimTotpStep(admin.id, step);
  }
  return adminAuthRepository.claimBackupCode(admin.id, hashBackupCode(code));
}

export async function login({ email, password, code }) {
  if (!config.env.adminSecretKey) {
    throw new AppError('Admin sign-in is not set up', 503);
  }

  const admin = await adminAuthRepository.findAdminByEmail(email);
  const passwordOk = await bcrypt.compare(password, admin?.password_hash ?? DUMMY_HASH);

  // One message for all three, so a guesser can't tell which part was right.
  if (!admin || !passwordOk || !(await useCode(admin, code))) {
    throw new AppError('Wrong email, password or code', 401);
  }

  const { raw, hash } = generateToken();
  await adminAuthRepository.createSession(admin.id, hash);
  return { sessionToken: raw, admin: { id: admin.id, email: admin.email } };
}

/**
 * Creates the admin, or resets everything for an existing one (lost phone and
 * backup codes, forgotten password) and signs them out everywhere. Only
 * reachable from src/scripts/createAdmin.js, never over HTTP.
 */
export async function saveAdmin({ email, password, secret }) {
  const passwordHash = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);
  const backupCodes = Array.from({ length: BACKUP_CODE_COUNT }, () =>
    crypto.randomBytes(8).toString('hex').match(/.{4}/g).join('-')
  );

  await withTransaction(async (client) => {
    const adminId = await adminAuthRepository.upsertAdmin(
      { email, passwordHash, totpSecret: encryptSecret(secret) },
      client
    );
    await adminAuthRepository.replaceBackupCodes(adminId, backupCodes.map(hashBackupCode), client);
    await adminAuthRepository.revokeAllSessions(adminId, client);
  });
  return { backupCodes };
}
