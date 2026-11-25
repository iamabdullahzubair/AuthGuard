import { APIResponse } from '../../common/APIResponse.js';
import {
  consumeAttempt,
  makeRateLimitKey,
} from '../auth/authRateLimitStore.js';

export async function limitEndUserTotpAttempts(req, res, next) {
  try {
    const subject = req.params.userId || req.body?.enroll_token || 'unknown';
    const key = makeRateLimitKey(
      `end-user-totp\0${req.tenant?.id || 'public'}\0${subject}\0${req.ip || 'unknown'}`,
    );
    const count = Number(await consumeAttempt(key, 300));
    req.totpRateLimitKey = key;

    if (count > 10) {
      return APIResponse.error(res, {
        statusCode: 429,
        code: 'TOTP_RATE_LIMITED',
        message: 'Too many authenticator attempts. Try again in a few minutes.',
      });
    }

    return next();
  } catch (error) {
    return next(error);
  }
}
