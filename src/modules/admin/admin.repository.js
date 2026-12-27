import { query } from '../../db/pool.js';

export const PAGE_SIZE = 50;

/**
 * One row per owner account, with their company if they have created one.
 *
 * Stripe only tells us a subscription's status when it CHANGES, so a brand-new
 * trial has none yet: that case is worked out from the trial end date.
 */
const CLIENTS = `
  SELECT u.id AS user_id, u.full_name, u.email, u.email_verified_at, u.access_status, u.created_at,
         c.id AS company_id, c.name AS company_name, c.phone, c.trial_ends_at, c.grace_period_ends_at,
         CASE
           WHEN c.stripe_subscription_id IS NULL AND c.subscription_status IS NULL THEN 'none'
           WHEN c.subscription_status IS NULL AND c.trial_ends_at > now() THEN 'trialing'
           WHEN c.subscription_status IS NULL THEN 'unknown'
           WHEN c.subscription_status IN ('past_due', 'unpaid') THEN 'overdue'
           ELSE c.subscription_status
         END AS subscription,
         activity.shop_count, activity.last_sale_at,
         COALESCE(activity.last_sale_at > now() - interval '7 days', false) AS is_active
  FROM users u
  LEFT JOIN companies c ON c.owner_user_id = u.id AND c.deleted_at IS NULL
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS shop_count, max(sale.last_at) AS last_sale_at
    FROM shops s
    LEFT JOIN LATERAL (
      SELECT o.created_at AS last_at FROM orders o
      WHERE o.shop_id = s.id AND o.status NOT IN ('open', 'cancelled')
      ORDER BY o.created_at DESC LIMIT 1
    ) sale ON true
    WHERE s.company_id = c.id AND s.deleted_at IS NULL
  ) activity ON true
  WHERE u.deleted_at IS NULL`;

/** Banned clients aren't being charged, so they only count under "banned". */
export async function getOverview() {
  const { rows } = await query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE is_active)::int AS active,
            count(*) FILTER (WHERE subscription = 'trialing' AND access_status <> 'banned')::int AS on_trial,
            count(*) FILTER (WHERE subscription = 'active' AND access_status <> 'banned')::int AS paying,
            count(*) FILTER (WHERE subscription = 'overdue' AND access_status <> 'banned')::int AS overdue,
            count(*) FILTER (WHERE access_status = 'suspended')::int AS suspended,
            count(*) FILTER (WHERE access_status = 'banned')::int AS banned,
            count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS new_last_7_days
     FROM (${CLIENTS}) clients`
  );
  return rows[0];
}

export async function listClients({ search, access, subscription, usage, page }) {
  const { rows } = await query(
    `SELECT *, count(*) OVER ()::int AS total FROM (${CLIENTS}) clients
     WHERE ($1 = '' OR strpos(lower(concat_ws(' ', full_name, email, company_name)), lower($1)) > 0)
       AND ($3 = '' OR access_status = $3)
       AND ($4 = '' OR subscription = $4)
       AND ($5 = '' OR is_active = ($5 = 'active'))
     ORDER BY created_at DESC, user_id
     LIMIT ${PAGE_SIZE} OFFSET $2`,
    [search, (page - 1) * PAGE_SIZE, access, subscription, usage]
  );
  return rows;
}

export async function findClient(userId) {
  const { rows } = await query(`${CLIENTS} AND u.id = $1`, [userId]);
  return rows[0] ?? null;
}

export async function listShops(companyId) {
  const { rows } = await query(
    `SELECT s.id, s.name, s.city, s.created_at,
            (SELECT count(*)::int FROM staff st WHERE st.shop_id = s.id AND st.deleted_at IS NULL) AS staff_count,
            (SELECT max(o.created_at) FROM orders o
             WHERE o.shop_id = s.id AND o.status NOT IN ('open', 'cancelled')) AS last_sale_at
     FROM shops s
     WHERE s.company_id = $1 AND s.deleted_at IS NULL
     ORDER BY s.created_at`,
    [companyId]
  );
  return rows;
}

/** Everyone's history, or one client's when `userId` is given. */
export async function listActions({ userId = null, page }) {
  const { rows } = await query(
    `SELECT a.id, a.user_id, a.from_status, a.to_status, a.reason, a.created_at,
            ad.email AS admin_email, u.email AS client_email, u.full_name AS client_name,
            count(*) OVER ()::int AS total
     FROM admin_actions a
     JOIN admins ad ON ad.id = a.admin_id
     JOIN users u ON u.id = a.user_id
     WHERE $1::uuid IS NULL OR a.user_id = $1
     ORDER BY a.created_at DESC, a.id
     LIMIT ${PAGE_SIZE} OFFSET $2`,
    [userId, (page - 1) * PAGE_SIZE]
  );
  return rows;
}

/** Locks the account, so two admins can't change it at the same moment. */
export async function lockUser(userId, client) {
  const { rows } = await client.query(
    `SELECT id, email, access_status FROM users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
    [userId]
  );
  return rows[0] ?? null;
}

export async function setAccessStatus(userId, status, client) {
  await client.query(`UPDATE users SET access_status = $2, updated_at = now() WHERE id = $1`, [userId, status]);
}

export async function recordAction({ adminId, userId, from, to, reason }, client) {
  await client.query(
    `INSERT INTO admin_actions (admin_id, user_id, from_status, to_status, reason) VALUES ($1, $2, $3, $4, $5)`,
    [adminId, userId, from, to, reason]
  );
}
