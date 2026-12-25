import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { validateBody } from '../../middleware/validate.js';
import * as authController from './auth.controller.js';
import {
  registerSchema,
  verifyEmailSchema,
  resendVerificationSchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  confirmEmailChangeSchema,
} from './auth.validation.js';

const router = Router();

// Per IP + account, on top of app.js's global limit, so nobody can guess one
// owner's password or flood one inbox. Runs after validateBody, so email is set.
const perAccountLimiter = (limit) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: { message: 'Too many attempts, please try again later.' } },
    keyGenerator: (req) => `${ipKeyGenerator(req.ip)}:${req.body.email.toLowerCase()}`,
  });
const loginLimiter = perAccountLimiter(10);
const emailLimiter = perAccountLimiter(5);

router.post('/register', validateBody(registerSchema), emailLimiter, authController.register);
router.post('/verify-email', validateBody(verifyEmailSchema), authController.verifyEmail);
router.post(
  '/resend-verification',
  validateBody(resendVerificationSchema),
  emailLimiter,
  authController.resendVerification
);
router.post('/login', validateBody(loginSchema), loginLimiter, authController.login);
// No body: the refresh token travels as an HttpOnly cookie, not a request field.
router.post('/refresh', authController.refresh);
router.post('/logout', authController.logout);
router.post(
  '/forgot-password',
  validateBody(forgotPasswordSchema),
  emailLimiter,
  authController.forgotPassword
);
router.post('/reset-password', validateBody(resetPasswordSchema), authController.resetPassword);
router.post(
  '/confirm-email-change',
  validateBody(confirmEmailChangeSchema),
  authController.confirmEmailChange
);

export default router;