import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import request from 'supertest';
import app from '../../src/app.js';
import { query } from '../../src/db/pool.js';
import { signAccessToken } from '../../src/utils/jwt.js';

const KNOWN_PIN = '12345678';

function uniqueEmail(label) {
  return `${label}-${crypto.randomUUID()}@example.com`;
}

async function insertUser() {
  const passwordHash = await bcrypt.hash('irrelevant-password', 4); // low cost - tests only
  const { rows } = await query(
    `INSERT INTO users (email, password_hash, full_name, email_verified_at)
     VALUES ($1, $2, 'Test Owner', now()) RETURNING id`,
    [uniqueEmail('att-clock-owner'), passwordHash]
  );
  return rows[0].id;
}

function ownerHeaderFor(userId) {
  return `Bearer ${signAccessToken({ id: userId, email: 'irrelevant@example.com' })}`;
}

async function setupShop(ownerUserId, { rotaEnabled = true } = {}) {
  const { rows: companyRows } = await query(
    `INSERT INTO companies
       (owner_user_id, name, address_line1, city, postcode, country, phone, business_type,
        stripe_customer_id, stripe_subscription_id)
     VALUES ($1, 'Pin Reset Co', '1 St', 'London', 'E1 1AA', 'UK', '0201234567', 'chain',
             $2, $3)
     RETURNING id`,
    [ownerUserId, `cus_test_${crypto.randomUUID().slice(0, 8)}`, `sub_test_${crypto.randomUUID().slice(0, 8)}`]
  );
  const { rows: shopRows } = await query(
    `INSERT INTO shops
       (company_id, name, address_line1, city, postcode, country, phone, vat_registered,
        rota_enabled, stripe_subscription_item_id)
     VALUES ($1, 'Pin Reset Shop', '1 St', 'London', 'E1 1AA', 'UK', '0201234567', true, $2, $3)
     RETURNING id`,
    [companyRows[0].id, rotaEnabled, `si_test_${crypto.randomUUID().slice(0, 8)}`]
  );
  return shopRows[0].id;
}

async function insertStaff(shopId, role) {
  const pinHash = await bcrypt.hash(KNOWN_PIN, 4); // low cost - tests only
  const staffIdCode = String(crypto.randomInt(10_000_000, 99_999_999));
  const { rows } = await query(
    `INSERT INTO staff (shop_id, full_name, role, staff_id_code, pin_hash)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [shopId, `Test ${role}`, role, staffIdCode, pinHash]
  );
  return { id: rows[0].id, staffIdCode };
}

async function staffHeaderFor(shopId, staffIdCode) {
  const res = await request(app)
    .post('/api/staff-auth/login')
    .send({ shopId, staffIdCode, pin: KNOWN_PIN });
  return `Bearer ${res.body.sessionToken}`;
}


/**
 * A forgotten PIN is reset, never read back: PINs are stored hashed. The new
 * PIN is shown once, the old one stops working, and any session signed in
 * with it ends.
 */

const login = (shopId, staffIdCode, pin) =>
  request(app).post('/api/staff-auth/login').send({ shopId, staffIdCode, pin });

const resetPin = (header, shopId, staffId) =>
  request(app).post(`/api/shops/${shopId}/staff/${staffId}/reset-pin`).set('Authorization', header);

test('the owner resets a PIN: new one works, old one and its session stop working', async () => {
  const ownerUserId = await insertUser();
  const shopId = await setupShop(ownerUserId);
  const server = await insertStaff(shopId, 'server');
  const oldSession = await staffHeaderFor(shopId, server.staffIdCode);

  const res = await resetPin(ownerHeaderFor(ownerUserId), shopId, server.id);
  assert.equal(res.status, 200);
  assert.match(res.body.pin, /^\d{8}$/);
  assert.equal(res.body.staffIdCode, server.staffIdCode);

  assert.equal((await login(shopId, server.staffIdCode, KNOWN_PIN)).status, 401);
  assert.equal((await login(shopId, server.staffIdCode, res.body.pin)).status, 200);
  const stale = await request(app).get(`/api/shops/${shopId}/staff`).set('Authorization', oldSession);
  assert.equal(stale.status, 401);
});

test('a manager can reset a server but not another manager; a server cannot reset anyone', async () => {
  const ownerUserId = await insertUser();
  const shopId = await setupShop(ownerUserId);
  const manager = await insertStaff(shopId, 'manager');
  const otherManager = await insertStaff(shopId, 'manager');
  const server = await insertStaff(shopId, 'server');
  const otherServer = await insertStaff(shopId, 'server');
  const managerHeader = await staffHeaderFor(shopId, manager.staffIdCode);
  const serverHeader = await staffHeaderFor(shopId, server.staffIdCode);

  assert.equal((await resetPin(serverHeader, shopId, otherServer.id)).status, 403);
  assert.equal((await resetPin(managerHeader, shopId, otherServer.id)).status, 200);
  assert.equal((await resetPin(managerHeader, shopId, otherManager.id)).status, 403);
});

test('resetting someone outside your shop is a 404', async () => {
  const ownerUserId = await insertUser();
  const shopId = await setupShop(ownerUserId);
  const res = await resetPin(ownerHeaderFor(ownerUserId), shopId, crypto.randomUUID());
  assert.equal(res.status, 404);
});
