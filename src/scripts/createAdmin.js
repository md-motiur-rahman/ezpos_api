/**
 * Creates the admin account, or resets it (new password, authenticator and
 * backup codes) if the email already exists. Run by hand: npm run admin:create
 */
import readline from 'node:readline';
import { Writable } from 'node:stream';
import qrcode from 'qrcode-terminal';
import config from '../config/index.js';
import { pool } from '../db/pool.js';
import { saveAdmin } from '../modules/admin/adminAuth.service.js';
import { generateSecret, matchingStep } from '../modules/admin/totp.js';

let hidden = false;
const output = new Writable({
  write(chunk, encoding, done) {
    if (!hidden) process.stdout.write(chunk, encoding);
    done();
  },
});
const rl = readline.createInterface({ input: process.stdin, output, terminal: true });

function ask(question, { hide = false } = {}) {
  return new Promise((resolve) => {
    process.stdout.write(question);
    hidden = hide;
    rl.question('', (answer) => {
      hidden = false;
      if (hide) process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

async function main() {
  if (!config.env.adminSecretKey) {
    throw new Error('Set ADMIN_SECRET_KEY first (the same value as on the server).');
  }

  console.log(`Database: ${new URL(config.env.databaseUrl).hostname}\n`);
  const email = await ask('Admin email: ');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('That is not a valid email address.');

  const password = await ask('Password (hidden, at least 12 characters): ', { hide: true });
  if (password.length < 12) throw new Error('The password must be at least 12 characters.');
  // bcrypt ignores everything past 72 bytes.
  if (Buffer.byteLength(password) > 72) throw new Error('The password is too long (72 characters at most).');
  if ((await ask('Same password again: ', { hide: true })) !== password) {
    throw new Error('The passwords do not match.');
  }

  const { secret, base32 } = generateSecret();
  qrcode.generate(
    `otpauth://totp/EzPOS%20Admin:${encodeURIComponent(email)}?secret=${base32}&issuer=EzPOS%20Admin`,
    { small: true },
    (qr) => console.log(`\nScan this with your authenticator app:\n\n${qr}`)
  );
  console.log(`Can't scan it? Type this key into the app instead: ${base32}\n`);

  // Proves the app is set up before anything is saved.
  while (matchingStep(secret, await ask('6-digit code from the app: ')) === null) {
    console.log('That code is not right. Wait for the next one and try again.');
  }

  const { backupCodes } = await saveAdmin({ email, password, secret });
  console.log('\nDone. Keep these backup codes somewhere safe, not on your phone.');
  console.log('Each works once, in place of the app code. They will not be shown again.\n');
  console.log(backupCodes.join('\n'));
}

try {
  await main();
} catch (err) {
  console.error(`\nNothing was saved: ${err.message}`);
  process.exitCode = 1;
} finally {
  rl.close();
  await pool.end();
}
