import { verifyAccessToken } from '../utils/jwt.js';
import { AppError } from '../utils/AppError.js';
import { isOwnerBlocked } from '../modules/auth/auth.repository.js';

export async function requireAuth(req, res, next) {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;

  if (!token) {
    return next(new AppError('Authentication required', 401));
  }

  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch {
    return next(new AppError('Invalid or expired token', 401));
  }

  try {
    // A token outlives a suspension or ban by up to 15 minutes, so check.
    if (await isOwnerBlocked(payload.sub)) {
      return next(new AppError('Invalid or expired token', 401));
    }
  } catch (err) {
    return next(err);
  }

  req.user = { id: payload.sub, email: payload.email };
  next();
}
