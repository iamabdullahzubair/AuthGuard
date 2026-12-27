import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cert, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { env } from '../../config/env.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(here, '../../../');

let messagingInstance = null;

function getPushMessaging() {
  if (messagingInstance) return messagingInstance;

  let serviceAccount = null;
  if (env.V2_FCM_SERVICE_ACCOUNT_JSON) {
    serviceAccount = JSON.parse(env.V2_FCM_SERVICE_ACCOUNT_JSON);
  } else if (env.V2_FCM_SERVICE_ACCOUNT_PATH) {
    const resolved = path.isAbsolute(env.V2_FCM_SERVICE_ACCOUNT_PATH)
      ? env.V2_FCM_SERVICE_ACCOUNT_PATH
      : path.resolve(backendRoot, env.V2_FCM_SERVICE_ACCOUNT_PATH);
    serviceAccount = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  }

  if (!serviceAccount) {
    throw Object.assign(new Error('FCM service account is missing'), {
      code: 'app/missing-credential',
    });
  }

  const app = initializeApp({ credential: cert(serviceAccount) }, 'authguard-push');
  messagingInstance = getMessaging(app);
  return messagingInstance;
}

const EXPIRED_ERROR_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

/**
 * Send a high-priority FCM login approval push to an Android/iOS device.
 */
export async function sendFcmPush(token, payload) {
  const messaging = getPushMessaging();
  try {
    await messaging.send({
      token,
      notification: {
        title: payload.title || 'Login Approval Request',
        body: payload.body || 'Tap to approve or deny your sign-in request.',
      },
      data: {
        type: String(payload.type || 'login_request'),
        purpose: String(payload.purpose === 'test' ? 'test' : 'login'),
        challenge_id: String(payload.challenge_id || ''),
        nonce: String(payload.nonce || ''),
        mode: String(payload.mode || 'number_choice'),
        options: JSON.stringify(payload.options || []),
        expires_at: String(payload.expires_at || ''),
        user_id: String(payload.user_id || ''),
        account: String(payload.account || ''),
        device_id: String(payload.device_id || ''),
      },
      android: {
        priority: 'high',
        ttl: 60 * 1000,
        notification: {
          channelId: 'authguard_login_requests',
          icon: 'ic_login_request',
          color: '#5345CB',
          visibility: 'private',
          tag: String(payload.challenge_id || 'sign-in'),
          priority: 'max',
          defaultSound: true,
        },
      },
    });
    return { status: 200, expired: false };
  } catch (error) {
    if (EXPIRED_ERROR_CODES.has(error?.code)) {
      return { status: 410, expired: true };
    }
    throw error;
  }
}
