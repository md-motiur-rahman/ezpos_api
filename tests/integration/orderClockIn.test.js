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
     VALUES ($1, 'Till Clock Co', '1 St', 'London', 'E1 1AA', 'UK', '0201234567', 'chain',
             $2, $3)
     RETURNING id`,
    [ownerUserId, `cus_test_${crypto.randomUUID().slice(0, 8)}`, `sub_test_${crypto.randomUUID().slice(0, 8)}`]
  );
  const { rows: shopRows } = await query(
    `INSERT INTO shops
       (company_id, name, address_line1, city, postcode, country, phone, vat_registered,
        rota_enabled, stripe_subscription_item_id)
     VALUES ($1, 'Till Clock Shop', '1 St', 'London', 'E1 1AA', 'UK', '0201234567', true, $2, $3)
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
 * In a shop with the rota on, staff must be clocked in to change anything on
 * the till (order.service.js requireClockedIn). Reads, the owner and shops
 * with the rota off are unaffected.
 */

async function menuItem(ownerHeader) {
  const cat = await request(app)
    .post('/api/companies/mine/menu-categories')
    .set('Authorization', ownerHeader)
    .send({ name: `Mains ${crypto.randomUUID()}` });
  const item = await request(app)
    .post('/api/companies/mine/menu-items')
    .set('Authorization', ownerHeader)
    .send({ categoryId: cat.body.id, name: 'Burger', price: 8 });
  return item.body.id;
}

function placeOrder(header, shopId, itemId) {
  return request(app)
    .post(`/api/shops/${shopId}/orders`)
    .set('Authorization', header)
    .send({ type: 'takeaway', items: [{ menuItemId: itemId, quantity: 1 }] });
}

const clock = (header, shopId, way) =>
  request(app).post(`/api/shops/${shopId}/attendance/clock-${way}`).set('Authorization', header);

test('a server who is not clocked in cannot sell; clocking in lets them; clocking out stops them again', async () => {
  const ownerUserId = await insertUser();
  const ownerHeader = ownerHeaderFor(ownerUserId);
  const shopId = await setupShop(ownerUserId);
  const itemId = await menuItem(ownerHeader);
  const server = await insertStaff(shopId, 'server');
  const header = await staffHeaderFor(shopId, server.staffIdCode);

  const refused = await placeOrder(header, shopId, itemId);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.message, 'Clock in before using the till');

  await clock(header, shopId, 'in');
  const placed = await placeOrder(header, shopId, itemId);
  assert.equal(placed.status, 201);

  await clock(header, shopId, 'out');
  const pay = await request(app)
    .post(`/api/shops/${shopId}/orders/${placed.body.id}/payments`)
    .set('Authorization', header)
    .send({ method: 'cash', amountTendered: 10 });
  assert.equal(pay.status, 409);

  // Reading orders stays open.
  const list = await request(app).get(`/api/shops/${shopId}/orders`).set('Authorization', header);
  assert.equal(list.status, 200);
});

test('with the rota off, staff sell without clocking in', async () => {
  const ownerUserId = await insertUser();
  const shopId = await setupShop(ownerUserId, { rotaEnabled: false });
  const itemId = await menuItem(ownerHeaderFor(ownerUserId));
  const server = await insertStaff(shopId, 'server');
  const header = await staffHeaderFor(shopId, server.staffIdCode);

  const res = await placeOrder(header, shopId, itemId);
  assert.equal(res.status, 201);
});

test('the owner is never asked to clock in', async () => {
  const ownerUserId = await insertUser();
  const ownerHeader = ownerHeaderFor(ownerUserId);
  const shopId = await setupShop(ownerUserId);
  const itemId = await menuItem(ownerHeader);

  const res = await placeOrder(ownerHeader, shopId, itemId);
  assert.equal(res.status, 201);
});

test('a missing permission is still a 403, checked before the clock', async () => {
  const ownerUserId = await insertUser();
  const shopId = await setupShop(ownerUserId);
  const itemId = await menuItem(ownerHeaderFor(ownerUserId));
  const chef = await insertStaff(shopId, 'chef');
  const header = await staffHeaderFor(shopId, chef.staffIdCode);

  const res = await placeOrder(header, shopId, itemId);
  assert.equal(res.status, 403);
});
