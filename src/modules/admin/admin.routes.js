import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { requireAdmin } from '../../middleware/requireAdmin.js';
import { validateBody, validateParams, validateQuery } from '../../middleware/validate.js';
import * as adminController from './admin.controller.js';
import {
  adminLoginSchema,
  clientIdParamSchema,
  listActionsQuerySchema,
  listClientsQuerySchema,
  setAccessSchema,
} from './admin.validation.js';

const router = Router();

// Per IP across every email, stricter than owner login. Only failures count.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { message: 'Too many attempts, please try again later.' } },
});

router.post('/auth/login', loginLimiter, validateBody(adminLoginSchema), adminController.login);

// Everything below needs an admin session.
router.use(requireAdmin);

router.post('/auth/logout', adminController.logout);
router.get('/me', adminController.me);
router.get('/overview', adminController.getOverview);
router.get('/clients', validateQuery(listClientsQuerySchema), adminController.listClients);
router.get('/clients/:userId', validateParams(clientIdParamSchema), adminController.getClient);
router.post(
  '/clients/:userId/access',
  validateParams(clientIdParamSchema),
  validateBody(setAccessSchema),
  adminController.setAccess
);
router.get('/actions', validateQuery(listActionsQuerySchema), adminController.listActions);

export default router;
