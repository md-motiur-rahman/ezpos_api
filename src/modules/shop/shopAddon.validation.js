import { z } from 'zod';
import config from '../../config/index.js';

/** Only add-ons with a price in config are on sale. */
export const activateAddonSchema = z.object({
  addonType: z
    .string()
    .refine((type) => Object.hasOwn(config.env.stripeAddonPriceIds, type), 'Unknown add-on'),
});

/** Nested under /api/shops/:shopId/addons - shopId comes through via mergeParams. */
export const shopIdParamsSchema = z.object({
  shopId: z.string().uuid('Invalid shop id'),
});

export const addonParamsSchema = z.object({
  shopId: z.string().uuid('Invalid shop id'),
  // Any name, so an add-on we no longer sell can still be switched off.
  addonType: z.string().min(1),
});