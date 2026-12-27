import { AppError } from '../utils/AppError.js';
import { bearerTokenFrom } from '../modules/staffAuth/actorFromToken.js';
import { hashToken } from '../modules/admin/adminAuth.service.js';
import { touchSession } from '../modules/admin/adminAuth.repository.js';

/** Admin sessions only. Owner and staff tokens never match admin_sessions. */
export async function requireAdmin(req, res, next) {
  try {
    const token = bearerTokenFrom(req.headers.authorization);
    const admin = token && (await touchSession(hashToken(token)));
    if (!admin) {
      return next(new AppError('Admin sign-in required', 401));
    }
    req.admin = admin;
    next();
  } catch (err) {
    next(err);
  }
}
