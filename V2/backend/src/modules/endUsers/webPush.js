import crypto from 'node:crypto';
import { env } from '../../config/env.js';

const b64url = (value) => Buffer.from(value).toString('base64url');
const decodeKey = (value) => Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const hmac = (key, value) => crypto.createHmac('sha256', key).update(value).digest();

function hkdfExpand(prk, info, length) {
  let previous = Buffer.alloc(0);
  let output = Buffer.alloc(0);
  for (let counter = 1; output.length < length; counter += 1) {
    previous = hmac(prk, Buffer.concat([previous, info, Buffer.from([counter])]));
    output = Buffer.concat([output, previous]);
  }
  return output.subarray(0, length);
}

function vapidPrivateKey() {
  const publicKey = decodeKey(env.V2_VAPID_PUBLIC_KEY || '');
  const privateKey = decodeKey(env.V2_VAPID_PRIVATE_KEY || '');
  if (publicKey.length !== 65 || publicKey[0] !== 4 || privateKey.length !== 32) {
    throw new Error('VAPID keys must be the uncompressed P-256 public key and 32-byte private key');
  }
  return {
    publicKey,
    key: crypto.createPrivateKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        d: b64url(privateKey),
        x: b64url(publicKey.subarray(1, 33)),
        y: b64url(publicKey.subarray(33, 65)),
      },
      format: 'jwk',
    }),
  };
}

function makeVapidToken(endpoint, key) {
  const audience = new URL(endpoint).origin;
  const header = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64url(
    JSON.stringify({
      aud: audience,
      exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
      sub: env.V2_VAPID_SUBJECT,
    })
  );
  const content = `${header}.${claims}`;
  const signature = crypto.sign('sha256', Buffer.from(content), {
    key: key.key,
    dsaEncoding: 'ieee-p1363',
  });
  return `${content}.${b64url(signature)}`;
}

function encryptPayload(subscription, payload) {
  const receiver = decodeKey(subscription.keys.p256dh);
  const authSecret = decodeKey(subscription.keys.auth);
  if (receiver.length !== 65 || receiver[0] !== 4 || authSecret.length < 16) {
    throw new Error('Push subscription keys are invalid');
  }

  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const sender = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(receiver);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), receiver, sender]);
  const inputKey = hkdfExpand(hmac(authSecret, shared), info, 32);
  const salt = crypto.randomBytes(16);
  const prk = hmac(salt, inputKey);
  const cek = hkdfExpand(prk, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdfExpand(prk, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.concat([Buffer.from(JSON.stringify(payload)), Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);

  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(4096);
  return Buffer.concat([salt, recordSize, Buffer.from([sender.length]), sender, ciphertext]);
}

export async function sendWebPush(subscription, payload) {
  const keys = vapidPrivateKey();
  const endpointUrl = new URL(subscription.endpoint);
  const hostname = endpointUrl.hostname.toLowerCase();
  const trustedPushHost =
    hostname === 'fcm.googleapis.com' ||
    hostname === 'web.push.apple.com' ||
    hostname === 'updates.push.services.mozilla.com' ||
    hostname.endsWith('.push.services.mozilla.com');
  if (
    endpointUrl.protocol !== 'https:' ||
    endpointUrl.port !== '' ||
    endpointUrl.username ||
    endpointUrl.password ||
    !trustedPushHost
  ) {
    throw new Error('Push endpoint is not a supported HTTPS push service');
  }
  const response = await fetch(endpointUrl, {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: `vapid t=${makeVapidToken(subscription.endpoint, keys)}, k=${b64url(keys.publicKey)}`,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '120',
      Urgency: 'high',
    },
    body: encryptPayload(subscription, payload),
    signal: AbortSignal.timeout(10_000),
  });
  return { status: response.status, expired: response.status === 404 || response.status === 410 };
}
