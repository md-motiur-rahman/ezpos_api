import config from '../../config/index.js';
import { withTransaction } from '../../db/pool.js';
import { AppError } from '../../utils/AppError.js';
import { logger } from '../../utils/logger.js';
import { sendEmail } from '../../utils/mailer.js';
import { setSubscriptionPaused } from '../../utils/stripe.js';
import { revokeAllRefreshTokensForUser } from '../auth/auth.repository.js';
import { findActiveCompanyByOwner } from '../company/company.repository.js';
import { accessChangedEmail } from './admin.emailTemplates.js';
import * as adminRepository from './admin.repository.js';

function toClient(row) {
  return {
    userId: row.user_id,
    fullName: row.full_name,
    email: row.email,
    emailVerified: row.email_verified_at !== null,
    companyName: row.company_name,
    accessStatus: row.access_status,
    subscription: row.subscription,
    isActive: row.is_active,
    lastSaleAt: row.last_sale_at,
    shopCount: row.shop_count,
    createdAt: row.created_at,
  };
}

function toAction(row) {
  return {
    id: row.id,
    userId: row.user_id,
    clientName: row.client_name,
    clientEmail: row.client_email,
    adminEmail: row.admin_email,
    from: row.from_status,
    to: row.to_status,
    reason: row.reason,
    createdAt: row.created_at,
  };
}

const paged = (rows, page) => ({ total: rows[0]?.total ?? 0, page, pageSize: adminRepository.PAGE_SIZE });

export async function getOverview() {
  const row = await adminRepository.getOverview();
  return {
    total: row.total,
    active: row.active,
    onTrial: row.on_trial,
    paying: row.paying,
    overdue: row.overdue,
    suspended: row.suspended,
    banned: row.banned,
    newLast7Days: row.new_last_7_days,
  };
}

export async function listClients(filters) {
  const rows = await adminRepository.listClients(filters);
  return { clients: rows.map(toClient), ...paged(rows, filters.page) };
}

export async function listActions({ page }) {
  const rows = await adminRepository.listActions({ page });
  return { actions: rows.map(toAction), ...paged(rows, page) };
}

export async function getClient(userId) {
  const row = await adminRepository.findClient(userId);
  if (!row) {
    throw new AppError('Client not found', 404);
  }
  const [shops, actions] = await Promise.all([
    adminRepository.listShops(row.company_id),
    adminRepository.listActions({ userId, page: 1 }),
  ]);
  return {
    ...toClient(row),
    phone: row.phone,
    trialEndsAt: row.trial_ends_at,
    gracePeriodEndsAt: row.grace_period_ends_at,
    shops: shops.map((shop) => ({
      id: shop.id,
      name: shop.name,
      city: shop.city,
      staffCount: shop.staff_count,
      lastSaleAt: shop.last_sale_at,
      createdAt: shop.created_at,
    })),
    actions: actions.map(toAction),
  };
}

/**
 * Suspend, ban or restore. Suspending locks out the owner only; banning also
 * stops their staff and pauses Stripe. The locks themselves live where sign-ins
 * are checked (requireAuth, actorFromToken, staffAuth.repository), so they
 * apply from the next request.
 *
 * Stripe goes last inside the transaction: if it fails, nothing changes here
 * either and the admin can simply try again.
 */
export async function setAccess({ adminId, userId, status, reason }) {
  const { user, from } = await withTransaction(async (client) => {
    const locked = await adminRepository.lockUser(userId, client);
    if (!locked) {
      throw new AppError('Client not found', 404);
    }
    if (locked.access_status === status) {
      throw new AppError(`This client is already ${status}`, 409);
    }

    await adminRepository.setAccessStatus(userId, status, client);
    await adminRepository.recordAction(
      { adminId, userId, from: locked.access_status, to: status, reason },
      client
    );
    if (status !== 'active') {
      await revokeAllRefreshTokensForUser(userId, client);
    }

    if (status === 'banned' || locked.access_status === 'banned') {
      const company = await findActiveCompanyByOwner(userId);
      if (company?.stripe_subscription_id) {
        await setSubscriptionPaused({
          subscriptionId: company.stripe_subscription_id,
          paused: status === 'banned',
        });
      }
    }
    return { user: locked, from: locked.access_status };
  });

  // The change has already happened, so a failed email is reported, not fatal.
  let emailSent = true;
  try {
    await sendEmail({
      from: config.env.supportEmailFrom,
      bcc: config.env.supportEmailFrom, // our own copy, so replies have context
      to: user.email,
      ...accessChangedEmail({ status, from, supportEmail: config.env.supportEmail }),
    });
  } catch (err) {
    emailSent = false;
    logger.error({ err, userId, status }, 'Failed to email a client about their account status');
  }

  return { client: await getClient(userId), emailSent };
}
