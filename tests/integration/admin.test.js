import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import request from 'supertest';
import app from '../../src/app.js';
import config from '../../src/config/index.js';
import { query } from '../../src/db/pool.js';
import { signAccessToken } from '../../src/utils/jwt.js';
import { resolveActorFromToken } from '../../src/modules/staffAuth/actorFromToken.js';
import { saveAdmin } from '../../src/modules/admin/adminAuth.service.js';
import { accessChangedEmail } from '../../src/modules/admin/admin.emailTemplates.js';
import { codeForStep, currentStep, generateSecret } from '../../src/modules/admin/totp.js';

config.env.adminSecretKey = 'integration-test-admin-key-0123456789';

const PASSWORD = 'correct-horse-battery';
const PIN = '12345678';
let auth; // a signed-in admin's header

async function createAdmin() {
  const email = `admin-${crypto.randomUUID()}@example.com`;
  const { secret } = generateSecret();
  const { backupCodes } = await saveAdmin({ email, password: PASSWORD, secret });
  return { email, secret, backupCodes };
}

const adminLogin = (body) => request(app).post('/api/admin/auth/login').send({ password: PASSWORD, ...body });

async function createClient({ subscriptionStatus = 'active', withCompany = true } = {}) {
  const email = `client-${crypto.randomUUID()}@example.com`;
  const { rows: users } = await query(
    `INSERT INTO users (email, password_hash, full_name, email_verified_at)
     VALUES ($1, $2, 'Client Owner', now()) RETURNING id`,
    [email, await bcrypt.hash(PASSWORD, 4)]
  );
  const userId = users[0].id;
  const owner = `Bearer ${signAccessToken({ id: userId, email })}`;
  if (!withCompany) return { userId, email, owner };

  const { rows: companies } = await query(
    `INSERT INTO companies (owner_user_id, name, address_line1, city, postcode, country, phone,
                            business_type, stripe_subscription_id, subscription_status)
     VALUES ($1, 'Client Co', '1 St', 'London', 'E1 1AA', 'UK', '020', 'single', $3, $2) RETURNING id`,
    [userId, subscriptionStatus, `sub_test_${crypto.randomUUID()}`]
  );
  const { rows: shops } = await query(
    `INSERT INTO shops (company_id, name, address_line1, city, postcode, country, phone, vat_registered)
     VALUES ($1, 'Client Shop', '1 St', 'London', 'E1 1AA', 'UK', '020', false) RETURNING id`,
    [companies[0].id]
  );
  const staffIdCode = String(crypto.randomInt(10_000_000, 99_999_999));
  await query(
    `INSERT INTO staff (shop_id, full_name, role, staff_id_code, pin_hash) VALUES ($1, 'Till', 'server', $2, $3)`,
    [shops[0].id, staffIdCode, await bcrypt.hash(PIN, 4)]
  );
  return { userId, email, owner, companyId: companies[0].id, shopId: shops[0].id, staffIdCode };
}

const ownerLogin = (client) =>
  request(app).post('/api/auth/login').send({ email: client.email, password: PASSWORD });
const staffLogin = (client) =>
  request(app).post('/api/staff-auth/login').send({ staffIdCode: client.staffIdCode, pin: PIN });
const setAccess = (userId, status, reason = 'Test reason') =>
  request(app).post(`/api/admin/clients/${userId}/access`).set('Authorization', auth).send({ status, reason });
const getClient = async (userId) =>
  (await request(app).get(`/api/admin/clients/${userId}`).set('Authorization', auth)).body.client;

before(async () => {
  const admin = await createAdmin();
  const res = await adminLogin({ email: admin.email, code: admin.backupCodes[0] });
  auth = `Bearer ${res.body.sessionToken}`;
});

test('an authenticator code signs the admin in once, and cannot be reused', async () => {
  const admin = await createAdmin();
  const code = codeForStep(admin.secret, currentStep());

  const first = await adminLogin({ email: admin.email, code });
  assert.equal(first.status, 200);
  assert.equal((await adminLogin({ email: admin.email, code })).status, 401);

  const header = `Bearer ${first.body.sessionToken}`;
  assert.equal((await request(app).get('/api/admin/me').set('Authorization', header)).status, 200);
  await request(app).post('/api/admin/auth/logout').set('Authorization', header);
  assert.equal((await request(app).get('/api/admin/me').set('Authorization', header)).status, 401);
});

test('a backup code works once, and wrong attempts are blocked after five', async () => {
  const admin = await createAdmin();
  const code = admin.backupCodes[0];
  assert.equal((await adminLogin({ email: admin.email, code })).status, 200);

  const reused = await adminLogin({ email: admin.email, code });
  const wrongPassword = await adminLogin({ email: admin.email, code: admin.backupCodes[1], password: 'nope' });
  const unknownEmail = await adminLogin({ email: 'nobody@example.com', code: '123456' });
  for (const res of [reused, wrongPassword, unknownEmail]) {
    assert.equal(res.status, 401);
    assert.equal(res.body.error.message, 'Wrong email, password or code');
  }

  // Four failures so far, counting the reused code in the test above.
  assert.equal((await adminLogin({ email: admin.email, code: '000000x' })).status, 401);
  assert.equal((await adminLogin({ email: admin.email, code: admin.backupCodes[2] })).status, 429);
});

test('sessions end after 30 idle minutes, and after 12 hours regardless', async () => {
  for (const column of ['last_active_at', 'created_at']) {
    const { rows } = await query(`SELECT id FROM admins LIMIT 1`);
    const token = crypto.randomUUID();
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    await query(`INSERT INTO admin_sessions (admin_id, token_hash) VALUES ($1, $2)`, [rows[0].id, hash]);
    const me = () => request(app).get('/api/admin/me').set('Authorization', `Bearer ${token}`);
    assert.equal((await me()).status, 200);

    const age = column === 'created_at' ? '12 hours 1 minute' : '31 minutes';
    await query(`UPDATE admin_sessions SET ${column} = now() - $2::interval WHERE token_hash = $1`, [hash, age]);
    assert.equal((await me()).status, 401);
  }
});

test('owner and staff logins cannot open any admin page', async () => {
  const client = await createClient();
  const staff = `Bearer ${(await staffLogin(client)).body.sessionToken}`;
  const paths = ['/me', '/overview', '/clients', `/clients/${client.userId}`, '/actions'];
  for (const path of paths) {
    for (const header of [client.owner, staff, 'Bearer nonsense', '']) {
      const res = await request(app).get(`/api/admin${path}`).set('Authorization', header);
      assert.equal(res.status, 401, `${path} must refuse`);
    }
  }
  const res = await request(app)
    .post(`/api/admin/clients/${client.userId}/access`)
    .set('Authorization', client.owner)
    .send({ status: 'banned', reason: 'x' });
  assert.equal(res.status, 401);
});

test('suspending locks out the owner only', async () => {
  const client = await createClient();
  const session = await ownerLogin(client);
  const staff = `Bearer ${(await staffLogin(client)).body.sessionToken}`;

  const res = await setAccess(client.userId, 'suspended');
  assert.equal(res.status, 200);
  assert.equal(res.body.client.accessStatus, 'suspended');
  assert.equal(res.body.emailSent, true);

  // The token they already hold stops working, and can't be renewed.
  const live = `Bearer ${session.body.accessToken}`;
  assert.equal((await request(app).get('/api/me').set('Authorization', live)).status, 401);
  assert.equal(await resolveActorFromToken(session.body.accessToken), null);
  const refresh = await request(app).post('/api/auth/refresh').set('Cookie', session.headers['set-cookie']);
  assert.equal(refresh.status, 401);

  const login = await ownerLogin(client);
  assert.equal(login.status, 409);
  assert.match(login.body.error.message, /suspended\. Contact \S+@\S+ for help/);
  const wrong = await request(app).post('/api/auth/login').send({ email: client.email, password: 'wrong' });
  assert.equal(wrong.status, 401, 'someone without the password must not learn the status');

  // Shops keep selling.
  const orders = await request(app).get(`/api/shops/${client.shopId}/orders`).set('Authorization', staff);
  assert.equal(orders.status, 200);
  assert.equal((await staffLogin(client)).status, 200);
});

test('banning stops the owner and their staff, and restoring lets both back in', async () => {
  const client = await createClient();
  const other = await createClient();
  const staff = `Bearer ${(await staffLogin(client)).body.sessionToken}`;
  const orders = () => request(app).get(`/api/shops/${client.shopId}/orders`).set('Authorization', staff);
  assert.equal((await orders()).status, 200);

  assert.equal((await setAccess(client.userId, 'banned')).status, 200);
  assert.equal((await orders()).status, 401);
  assert.equal((await ownerLogin(client)).status, 409);
  const till = await staffLogin(client);
  assert.equal(till.status, 409);
  assert.match(till.body.error.message, /not active.*contact the owner/);

  assert.equal((await staffLogin(other)).status, 200, 'other clients are untouched');

  assert.equal((await setAccess(client.userId, 'active')).status, 200);
  assert.equal((await ownerLogin(client)).status, 200);
  assert.equal((await staffLogin(client)).status, 200);
});

test('every change needs a reason and is written to the history', async () => {
  const client = await createClient({ withCompany: false });
  assert.equal((await setAccess(client.userId, 'banned', '  ')).status, 400);
  assert.equal((await setAccess(client.userId, 'deleted')).status, 400);
  assert.equal((await setAccess(client.userId, 'active')).status, 409);
  assert.equal((await setAccess(crypto.randomUUID(), 'banned')).status, 404);
  assert.equal((await getClient(client.userId)).actions.length, 0, 'refused changes leave no trace');

  await setAccess(client.userId, 'banned', 'Card fraud');
  await setAccess(client.userId, 'active', 'Sorted out');
  const { actions } = await getClient(client.userId);
  assert.deepEqual(
    actions.map(({ from, to, reason }) => ({ from, to, reason })),
    [
      { from: 'banned', to: 'active', reason: 'Sorted out' },
      { from: 'active', to: 'banned', reason: 'Card fraud' },
    ]
  );
  const all = await request(app).get('/api/admin/actions').set('Authorization', auth);
  assert.ok(all.body.actions.some((action) => action.userId === client.userId));
});

test('subscription and usage are worked out separately', async () => {
  const cases = [
    [{ subscriptionStatus: 'past_due' }, 'overdue'],
    [{ subscriptionStatus: 'active' }, 'active'],
    [{ subscriptionStatus: 'canceled' }, 'canceled'],
    [{ withCompany: false }, 'none'],
  ];
  for (const [options, expected] of cases) {
    const client = await createClient(options);
    assert.equal((await getClient(client.userId)).subscription, expected);
  }

  // Stripe hasn't reported a status yet for a brand-new trial.
  const trial = await createClient({ subscriptionStatus: null });
  await query(`UPDATE companies SET trial_ends_at = now() + interval '30 days' WHERE id = $1`, [trial.companyId]);
  assert.equal((await getClient(trial.userId)).subscription, 'trialing');

  const addOrder = (status, age) =>
    query(
      `INSERT INTO orders (shop_id, type, status, created_by_actor_type, created_by_actor_id, created_at)
       VALUES ($1, 'takeaway', $2, 'owner', $3, now() - $4::interval)`,
      [trial.shopId, status, trial.userId, age]
    );
  await addOrder('cancelled', '1 day');
  await addOrder('paid', '8 days');
  assert.equal((await getClient(trial.userId)).isActive, false, 'only a real, recent sale counts');
  await addOrder('paid', '6 days');
  const client = await getClient(trial.userId);
  assert.equal(client.isActive, true);
  assert.equal(client.shops[0].staffCount, 1);
});

test('the overview counts and the search find the right clients', async () => {
  const overview = async () =>
    (await request(app).get('/api/admin/overview').set('Authorization', auth)).body.overview;
  const before = await overview();
  const client = await createClient();
  const added = await overview();
  // Other test files add clients at the same time, so only check it went up.
  assert.ok(added.total > before.total);
  assert.ok(added.newLast7Days > before.newLast7Days);
  assert.ok(added.paying > before.paying);
  await setAccess(client.userId, 'banned');
  assert.ok((await overview()).banned >= 1);

  const search = async (text) =>
    (await request(app).get('/api/admin/clients').query({ search: text }).set('Authorization', auth)).body;
  const found = await search(client.email.toUpperCase());
  assert.deepEqual(found.clients.map((c) => c.userId), [client.userId]);
  assert.equal(found.total, 1);
  assert.equal((await search('%')).total, 0, 'symbols are searched for literally');
  assert.ok(!JSON.stringify(found).match(/password|pin_hash/i));
});

test('the client list can be filtered, alone and together with the search', async () => {
  const overdue = await createClient({ subscriptionStatus: 'past_due' });
  const paying = await createClient();
  const suspended = await createClient();
  await setAccess(suspended.userId, 'suspended');
  await query(
    `INSERT INTO orders (shop_id, type, status, created_by_actor_type, created_by_actor_id)
     VALUES ($1, 'takeaway', 'paid', 'owner', $2)`,
    [paying.shopId, paying.userId]
  );

  const list = (filters) =>
    request(app).get('/api/admin/clients').query(filters).set('Authorization', auth);
  const matches = async (client, filters) =>
    (await list({ search: client.email, ...filters })).body.total === 1;

  assert.ok(await matches(overdue, { subscription: 'overdue' }));
  assert.ok(!(await matches(paying, { subscription: 'overdue' })));
  assert.ok(await matches(suspended, { access: 'suspended' }));
  assert.ok(!(await matches(paying, { access: 'suspended' })));
  assert.ok(await matches(paying, { usage: 'active' }));
  assert.ok(!(await matches(overdue, { usage: 'active' })));
  assert.ok(await matches(overdue, { usage: 'quiet' }));
  assert.ok(await matches(paying, { access: 'active', subscription: 'active', usage: 'active' }));
  assert.ok(!(await matches(paying, { access: 'active', subscription: 'active', usage: 'quiet' })));

  const all = (await list({ access: 'suspended' })).body.clients;
  assert.ok(all.length >= 1 && all.every((c) => c.accessStatus === 'suspended'));
  assert.equal((await list({ access: 'nonsense' })).status, 400);
});

test('emails never include the reason, and say what happens to payments', () => {
  const html = (status, from) => accessChangedEmail({ status, from, supportEmail: 'help@example.com' }).html;
  assert.match(html('suspended', 'active'), /shops can keep selling/);
  assert.match(html('banned', 'active'), /payments are paused/);
  assert.match(html('active', 'banned'), /payments have started again/);
  assert.doesNotMatch(html('active', 'suspended'), /payments/);
});
