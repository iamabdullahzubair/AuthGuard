import { APIResponse } from '../../common/APIResponse.js';
import { getClientIp } from '../../common/clientContext.js';
import { consumeAttempt, makeRateLimitKey } from '../auth/authRateLimitStore.js';

export async function limitEndUserTotpAttempts(req, res, next) {
  try {
    const subject = req.params.userId || req.body?.enroll_token || 'unknown';
    const key = makeRateLimitKey(
      `end-user-totp\0${req.tenant?.id || 'public'}\0${subject}\0${getClientIp(req) || 'unknown'}`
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

export async function limitRecoveryCodeAttempts(req, res, next) {
  try {
    const subject = req.params.userId || 'unknown';
    const key = makeRateLimitKey(
      `end-user-recovery\0${req.tenant?.id || 'public'}\0${subject}\0${getClientIp(req) || 'unknown'}`
    );
    const count = Number(await consumeAttempt(key, 300));
    req.recoveryRateLimitKey = key;

    if (count > 10) {
      return APIResponse.error(res, {
        statusCode: 429,
        code: 'RECOVERY_CODE_RATE_LIMITED',
        message: 'Too many recovery code attempts. Try again in a few minutes.',
      });
    }

    return next();
  } catch (error) {
    return next(error);
  }
}

export async function limitTrustedDeviceVerifyAttempts(req, res, next) {
  try {
    const subject = req.params.userId || 'unknown';
    const key = makeRateLimitKey(
      `end-user-trusted-device\0${req.tenant?.id || 'public'}\0${subject}\0${getClientIp(req) || 'unknown'}`
    );
    const count = Number(await consumeAttempt(key, 300));

    if (count > 30) {
      return APIResponse.error(res, {
        statusCode: 429,
        code: 'TRUSTED_DEVICE_RATE_LIMITED',
        message: 'Too many trusted device verification attempts. Try again in a few minutes.',
      });
    }

    return next();
  } catch (error) {
    return next(error);
  }
}

export async function limitPasskeyVerifyAttempts(req, res, next) {
  try {
    const subject = req.params.userId || 'unknown';
    const key = makeRateLimitKey(
      `end-user-passkey\0${req.tenant?.id || 'public'}\0${subject}\0${getClientIp(req) || 'unknown'}`
    );
    const count = Number(await consumeAttempt(key, 300));
    req.passkeyRateLimitKey = key;

    if (count > 20) {
      return APIResponse.error(res, {
        statusCode: 429,
        code: 'PASSKEY_RATE_LIMITED',
        message: 'Too many passkey verification attempts. Try again in a few minutes.',
      });
    }

    return next();
  } catch (error) {
    return next(error);
  }
}

export async function limitPushLoginResponses(req, res, next) {
  try {
    const subject = req.body?.challenge_id || 'unknown';
    const key = makeRateLimitKey(`push-login-response\0${subject}\0${getClientIp(req) || 'unknown'}`);
    const count = Number(await consumeAttempt(key, 300));
    if (count > 10) {
      return APIResponse.error(res, {
        statusCode: 429,
        code: 'PUSH_LOGIN_RATE_LIMITED',
        message: 'Too many device responses. Try again in a few minutes.',
      });
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

async function limitPushLoginAction(req, res, next, { action, maxAttempts, windowSeconds }) {
  try {
    const deviceId = action === 'pending' ? req.body?.device_id : null;
    const subject =
      req.params.userId ||
      req.params.challengeId ||
      (typeof deviceId === 'string' && deviceId.length <= 64 ? deviceId : 'unknown');
    // Bound total requests per IP as well as each phone's polling loop.
    if (action === 'pending') {
      const ipKey = makeRateLimitKey('push-pending-ip:' + (getClientIp(req) || 'unknown'));
      if (Number(await consumeAttempt(ipKey, windowSeconds)) > 120) {
        return APIResponse.error(res, {
          statusCode: 429,
          code: 'PUSH_LOGIN_RATE_LIMITED',
          message: 'Too many device checks. Try again shortly.',
        });
      }
    }
    const tenantId = req.tenant?.id || 'public';
    const key = makeRateLimitKey(
      `push-login-${action}\0${tenantId}\0${subject}\0${getClientIp(req) || 'unknown'}`
    );
    const count = Number(await consumeAttempt(key, windowSeconds));
    if (count > maxAttempts) {
      return APIResponse.error(res, {
        statusCode: 429,
        code: 'PUSH_LOGIN_RATE_LIMITED',
        message: 'Too many push login requests. Try again shortly.',
      });
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

export function limitPushLoginCreation(req, res, next) {
  return limitPushLoginAction(req, res, next, {
    action: 'create',
    maxAttempts: 5,
    windowSeconds: 60,
  });
}

export function limitPushLoginPolls(req, res, next) {
  return limitPushLoginAction(req, res, next, {
    action: 'poll',
    maxAttempts: 30,
    windowSeconds: 60,
  });
}

export function limitPushLoginDetails(req, res, next) {
  return limitPushLoginAction(req, res, next, {
    action: 'pending',
    maxAttempts: 10,
    windowSeconds: 60,
  });
}
