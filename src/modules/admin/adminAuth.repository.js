import { query } from '../../db/pool.js';

export async function findAdminByEmail(email) {
  const { rows } = await query(
    `SELECT id, email, password_hash, totp_secret FROM admins WHERE email = $1`,
    [email]
  );
  return rows[0] ?? null;
}

/** True only for the first use of this step or a later one, even if two requests race. */
export async function claimTotpStep(adminId, step) {
  const { rowCount } = await query(
    `UPDATE admins SET last_totp_step = $2
     WHERE id = $1 AND (last_totp_step IS NULL OR last_totp_step < $2)`,
    [adminId, step]
  );
  return rowCount === 1;
}

/** True only for the first use of the code, even if two requests race. */
export async function claimBackupCode(adminId, codeHash) {
  const { rowCount } = await query(
    `UPDATE admin_backup_codes SET used_at = now()
     WHERE admin_id = $1 AND code_hash = $2 AND used_at IS NULL`,
    [adminId, codeHash]
  );
  return rowCount === 1;
}

export async function createSession(adminId, tokenHash) {
  await query(`INSERT INTO admin_sessions (admin_id, token_hash) VALUES ($1, $2)`, [adminId, tokenHash]);
}

/**
 * Finds a live session and keeps it alive, in one statement. Ends after 30
 * minutes of inactivity, or 12 hours whatever happens.
 */
export async function touchSession(tokenHash) {
  const { rows } = await query(
    `UPDATE admin_sessions s SET last_active_at = now()
     FROM admins a
     WHERE a.id = s.admin_id AND s.token_hash = $1 AND s.revoked_at IS NULL
       AND s.last_active_at > now() - interval '30 minutes'
       AND s.created_at > now() - interval '12 hours'
     RETURNING a.id, a.email`,
    [tokenHash]
  );
  return rows[0] ?? null;
}

export async function revokeSession(tokenHash) {
  await query(`UPDATE admin_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL`, [
    tokenHash,
  ]);
}

export async function revokeAllSessions(adminId, client) {
  await client.query(`UPDATE admin_sessions SET revoked_at = now() WHERE admin_id = $1 AND revoked_at IS NULL`, [
    adminId,
  ]);
}

export async function upsertAdmin({ email, passwordHash, totpSecret }, client) {
  const { rows } = await client.query(
    `INSERT INTO admins (email, password_hash, totp_secret) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO UPDATE
       SET password_hash = EXCLUDED.password_hash, totp_secret = EXCLUDED.totp_secret, last_totp_step = NULL
     RETURNING id`,
    [email, passwordHash, totpSecret]
  );
  return rows[0].id;
}

export async function replaceBackupCodes(adminId, codeHashes, client) {
  await client.query(`DELETE FROM admin_backup_codes WHERE admin_id = $1`, [adminId]);
  await client.query(
    `INSERT INTO admin_backup_codes (admin_id, code_hash) SELECT $1, unnest($2::text[])`,
    [adminId, codeHashes]
  );
}
