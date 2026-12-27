import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';

process.env.V2_DATABASE_URL = 'postgresql://localhost/test';
process.env.V2_ENCRYPTION_KEY = 'a'.repeat(64);
process.env.V2_REDIS_URL = 'redis://localhost:6379';

const {
  DEFAULT_ISSUER_NAME,
  DEFAULT_PRIMARY_COLOR,
  isValidHexColor,
  normalizePrimaryColor,
  resolveTenantBranding,
} = await import('../src/modules/tenantSettings/tenantBranding.js');
const { tenantSettingsController } = await import(
  '../src/modules/tenantSettings/tenantSettings.controller.js'
);
const { buildMobilePairingPayload, beginEnrollment, completeMobileEnrollment } = await import(
  '../src/modules/endUsers/endUsers.service.js'
);
const { pool } = await import('../src/db/pool.js');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function fromBase32(value) {
  let bits = 0;
  let acc = 0;
  const out = [];
  for (const ch of value.replace(/=+$/, '').toUpperCase()) {
    const n = B32.indexOf(ch);
    if (n < 0) throw new Error('Invalid base32 secret');
    acc = (acc << 5) | n;
    bits += 5;
    if (bits >= 8) {
      out.push((acc >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function generateTotp(secret, now = Date.now()) {
  const counter = Math.floor(now / 30000);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', fromBase32(secret)).update(msg).digest();
  const offset = h[h.length - 1] & 15;
  return String((h.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

function encryptSecret(secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(
    'aes-256-gcm',
    Buffer.from(process.env.V2_ENCRYPTION_KEY, 'hex'),
    iv
  );
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return {
    encrypted_secret: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

test('resolveTenantBranding returns issuerName, tenantSlug, and primaryColor with safe fallbacks', () => {
  const custom = resolveTenantBranding({
    name: 'Acme Corp',
    slug: 'acme-prod',
    branding: {
      issuerName: '  Acme Auth  ',
      primaryColor: '#10B981',
      logoUrl: 'https://example.com/logo.png',
    },
  });
  assert.deepEqual(custom, {
    issuerName: 'Acme Auth',
    tenantSlug: 'acme-prod',
    primaryColor: '#10B981',
    logoUrl: 'https://example.com/logo.png',
  });

  const fallbackToName = resolveTenantBranding({
    name: 'Northwind Inc',
    slug: 'northwind-eu',
    branding: {},
  });
  assert.equal(fallbackToName.issuerName, 'Northwind Inc');
  assert.equal(fallbackToName.tenantSlug, 'northwind-eu');
  assert.equal(fallbackToName.primaryColor, DEFAULT_PRIMARY_COLOR);

  const fallbackToDefault = resolveTenantBranding({});
  assert.equal(fallbackToDefault.issuerName, DEFAULT_ISSUER_NAME);
  assert.equal(fallbackToDefault.tenantSlug, null);
  assert.equal(fallbackToDefault.primaryColor, DEFAULT_PRIMARY_COLOR);
});

test('strict #RRGGBB validation accepts valid hex colors and rejects invalid/CSS injection values', async () => {
  for (const valid of ['#000000', '#FFFFFF', '#2563EB', '#3b82f6', '#0f766e']) {
    assert.equal(isValidHexColor(valid), true, valid);
    assert.equal(normalizePrimaryColor(valid), valid, valid);
  }

  const invalidColors = [
    '',
    '   ',
    '#fff',
    '#12345',
    '#1234567',
    '#12345G',
    '2563EB',
    'red',
    'rgb(0,0,0)',
    '#fff;color:red',
    'url(javascript:alert(1))',
    null,
    undefined,
    123456,
  ];
  for (const invalid of invalidColors) {
    assert.equal(isValidHexColor(invalid), false, String(invalid));
    assert.equal(normalizePrimaryColor(invalid), DEFAULT_PRIMARY_COLOR, String(invalid));
  }

  // Controller schema must reject invalid primaryColor values with 400
  const req = {
    tenant: { id: 'tenant-1' },
    member: { id: 'member-1', email: 'admin@example.com', role: 'owner' },
    body: { primaryColor: '#123456; background: url(evil)' },
  };
  await assert.rejects(
    () => tenantSettingsController.updateBranding(req, {}),
    (err) => err.status === 400 && err.code === 'INVALID_INPUT'
  );
});

test('two tenants with identical name produce distinct tenantSlug in pairing QR payloads', () => {
  const brandingA = resolveTenantBranding({
    name: 'Contoso',
    slug: 'contoso-us',
    branding: { issuerName: 'Contoso', primaryColor: '#2563EB' },
  });
  const brandingB = resolveTenantBranding({
    name: 'Contoso',
    slug: 'contoso-eu',
    branding: { issuerName: 'Contoso', primaryColor: '#7C3AED' },
  });

  const payloadA = buildMobilePairingPayload({
    token: 'tok-a',
    secret: 'JBSWY3DPEHPK3PXP',
    account: 'alice@contoso.com',
    branding: brandingA,
  });
  const payloadB = buildMobilePairingPayload({
    token: 'tok-b',
    secret: 'JBSWY3DPEHPK3PXP',
    account: 'alice@contoso.com',
    branding: brandingB,
  });

  assert.equal(payloadA.issuerName, 'Contoso');
  assert.equal(payloadB.issuerName, 'Contoso');
  assert.equal(payloadA.issuer, 'Contoso');
  assert.equal(payloadB.issuer, 'Contoso');
  assert.equal(payloadA.tenantSlug, 'contoso-us');
  assert.equal(payloadB.tenantSlug, 'contoso-eu');
  assert.notEqual(payloadA.tenantSlug, payloadB.tenantSlug);
  assert.equal(payloadA.primaryColor, '#2563EB');
  assert.equal(payloadB.primaryColor, '#7C3AED');
  assert.equal(payloadA.version, 2);
});

test('beginEnrollment includes branding metadata in response, mobile QR payload, and TOTP URI issuer', async (t) => {
  const origQuery = pool.query;
  const origConnect = pool.connect;

  t.after(() => {
    pool.query = origQuery;
    pool.connect = origConnect;
  });

  pool.query = async (sql) => {
    if (sql.includes('FROM end_users u')) {
      return {
        rowCount: 1,
        rows: [
          {
            id: 'user-1',
            tenant_id: 'tenant-1',
            email: 'alice@acme.test',
            status: 'active',
            two_factor_enabled: false,
            tenant_name: 'Acme Corporation',
            tenant_slug: 'acme-staging',
            tenant_branding: {
              issuerName: 'Acme Staging',
              primaryColor: '#059669',
            },
            auth_policy: 'both',
            push_enabled: true,
          },
        ],
      };
    }
    throw new Error(`Unexpected pool.query: ${sql}`);
  };

  pool.connect = async () => ({
    async query(sql) {
      if (sql.includes('SELECT id FROM end_users')) {
        return { rowCount: 1, rows: [{ id: 'user-1' }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  });

  const data = await beginEnrollment({
    tenantId: 'tenant-1',
    userId: 'user-1',
    mode: 'authguard_mobile',
    memberId: 'member-1',
  });

  assert.equal(data.issuerName, 'Acme Staging');
  assert.equal(data.tenantSlug, 'acme-staging');
  assert.equal(data.primaryColor, '#059669');
  assert.ok(data.provisioningUri.includes('issuer=Acme%20Staging'));
  assert.ok(data.provisioningUri.startsWith('otpauth://totp/Acme%20Staging:alice%40acme.test?'));

  const mobilePayload = JSON.parse(data.mobilePayload);
  assert.equal(mobilePayload.issuer, 'Acme Staging');
  assert.equal(mobilePayload.issuerName, 'Acme Staging');
  assert.equal(mobilePayload.tenantSlug, 'acme-staging');
  assert.equal(mobilePayload.primaryColor, '#059669');
  assert.equal(mobilePayload.account, 'alice@acme.test');
  assert.equal(mobilePayload.version, 2);
});

test('completeMobileEnrollment returns latest tenant branding metadata', async (t) => {
  const origQuery = pool.query;
  const origConnect = pool.connect;

  t.after(() => {
    pool.query = origQuery;
    pool.connect = origConnect;
  });

  const secret = 'JBSWY3DPEHPK3PXP';
  const encrypted = encryptSecret(secret);
  const code = generateTotp(secret);

  pool.query = async (sql) => {
    if (sql.includes('INSERT INTO audit_logs')) {
      return { rowCount: 1, rows: [] };
    }
    if (sql.includes('FROM end_user_enrollments e')) {
      return {
        rowCount: 1,
        rows: [
          {
            id: 'enr-1',
            tenant_id: 'tenant-2',
            end_user_id: 'user-2',
            email: 'bob@acme.test',
            user_status: 'active',
            tenant_name: 'Acme Corporation',
            tenant_slug: 'acme-prod',
            tenant_branding: {
              issuerName: 'Acme Production',
              primaryColor: '#dc2626',
            },
            last_verified_counter: null,
            ...encrypted,
          },
        ],
      };
    }
    throw new Error(`Unexpected pool.query: ${sql}`);
  };

  pool.connect = async () => ({
    async query(sql) {
      if (sql.includes('SELECT u.status AS user_status')) {
        return {
          rowCount: 1,
          rows: [{ user_status: 'active', tenant_status: 'active', auth_policy: 'both' }],
        };
      }
      if (sql.includes('SELECT id FROM end_user_enrollments')) {
        return { rowCount: 1, rows: [{ id: 'enr-1' }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  });

  const result = await completeMobileEnrollment({
    token: 't'.repeat(40),
    subscription: { type: 'mobile_poll', platform: 'android' },
    publicKey: { kty: 'EC', crv: 'P-256', x: 'x'.repeat(32), y: 'y'.repeat(32) },
    deviceName: 'Pixel Test',
    code,
    req: { headers: {}, socket: {} },
  });

  assert.equal(result.enrolled, true);
  assert.equal(result.devicePaired, true);
  assert.equal(result.issuerName, 'Acme Production');
  assert.equal(result.tenantSlug, 'acme-prod');
  assert.equal(result.primaryColor, '#dc2626');
});
