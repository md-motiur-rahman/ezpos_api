import { z } from 'zod';

export const adminLoginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(200),
  code: z.string().trim().min(6).max(40),
});

const page = z.coerce.number().int().min(1).max(100_000).default(1);

export const listClientsQuerySchema = z.object({
  search: z.string().trim().max(200).default(''),
  // '' means "any".
  access: z.enum(['', 'active', 'suspended', 'banned']).default(''),
  subscription: z.enum(['', 'none', 'trialing', 'active', 'overdue', 'canceled']).default(''),
  usage: z.enum(['', 'active', 'quiet']).default(''),
  page,
});

export const listActionsQuerySchema = z.object({ page });

export const clientIdParamSchema = z.object({ userId: z.string().uuid() });

export const setAccessSchema = z.object({
  status: z.enum(['active', 'suspended', 'banned']),
  reason: z.string().trim().min(1, 'A reason is required').max(1000),
});
