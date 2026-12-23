import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import admin from 'firebase-admin';
import { env } from '../../config/env.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(here, '../../../');

let messagingInstance = null;

function getMessaging() {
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
    throw new Error(
      'FCM is not configured: set V2_FCM_SERVICE_ACCOUNT_PATH or V2_FCM_SERVICE_ACCOUNT_JSON'
    );
  }

  if (!admin.apps.length) {
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
    });
  }
  messagingInstance = admin.messaging();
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
  const messaging = getMessaging();
  try {
    await messaging.send({
      token,
      notification: {
        title: payload.title || 'Login Approval Request',
        body: payload.body || 'Tap to approve or deny your sign-in request.',
      },
      data: {
        type: String(payload.type || 'login_request'),
        challenge_id: String(payload.challenge_id || ''),
        nonce: String(payload.nonce || ''),
        mode: String(payload.mode || 'number_choice'),
        options: JSON.stringify(payload.options || []),
        expires_at: String(payload.expires_at || ''),
        api_base_url: String(payload.api_base_url || ''),
        user_id: String(payload.user_id || ''),
        account: String(payload.account || ''),
        device_id: String(payload.device_id || ''),
      },
      android: {
        priority: 'high',
        ttl: 120 * 1000,
        notification: {
          channelId: 'authguard_login_requests',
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
