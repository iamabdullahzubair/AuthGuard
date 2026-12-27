import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  DEFAULT_EXPIRY_WARNING_DAYS,
  MAX_IP_ALLOWLIST_ENTRIES,
  getApiKeyExpiryStatus,
  isIpAllowed,
  validateIpAllowlist,
} from '../src/modules/apiKeys/ipAllowlist.js';
import { createRequireTenantApiKey } from '../src/modules/apiKeys/apiKeyAuth.middleware.js';

function makeMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function makeMockReq({ apiKey, ip, remoteAddress, headers = {} } = {}) {
  const lower = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
  );
  if (apiKey !== undefined) lower['x-api-key'] = apiKey;
  return {
    ip,
    socket: remoteAddress ? { remoteAddress } : {},
    get(name) {
      return lower[name.toLowerCase()];
    },
  };
}

test('validateIpAllowlist accepts valid IPv4, IPv6, CIDRs, and deduplicates', () => {
  const result = validateIpAllowlist([
    '203.0.113.10',
    ' 10.0.0.0/24 ',
    '0.0.0.0/0',
    '192.168.1.1/32',
    '2001:DB8::1',
    '2001:db8::/32',
    '::/0',
    '::1/128',
    '::ffff:203.0.113.10', // normalizes to 203.0.113.10 and deduplicates
  ]);

  assert.deepEqual(result, [
    '203.0.113.10',
    '10.0.0.0/24',
    '0.0.0.0/0',
    '192.168.1.1/32',
    '2001:db8::1',
    '2001:db8::/32',
    '::/0',
    '::1/128',
  ]);
});

test('validateIpAllowlist handles null/undefined/empty array', () => {
  assert.deepEqual(validateIpAllowlist(undefined), []);
  assert.deepEqual(validateIpAllowlist(null), []);
  assert.deepEqual(validateIpAllowlist([]), []);
});

test('validateIpAllowlist canonicalizes and deduplicates CIDR entries with host bits', () => {
  assert.deepEqual(validateIpAllowlist(['10.0.0.1/24', '10.0.0.2/24']), ['10.0.0.0/24']);
  assert.deepEqual(validateIpAllowlist(['2001:db8::1/32', '2001:0db8:ffff::2/32']), [
    '2001:db8::/32',
  ]);
});

test('validateIpAllowlist rejects malformed IPs, CIDRs, empty strings, and non-arrays', () => {
  const invalidCases = [
    ['999.1.1.1'],
    ['10.0.0.0/33'],
    ['10.0.0.0/-1'],
    ['10.0.0.0/+8'],
    ['10.0.0.0/'],
    ['10.0.0.0/abc'],
    ['10.0.0.0/24/1'],
    ['2001:db8::/129'],
    [''],
    ['   '],
    ['not-an-ip'],
    ['example.com'],
    [123],
  ];

  for (const input of invalidCases) {
    assert.throws(
      () => validateIpAllowlist(input),
      (err) => err.code === 'INVALID_IP_ALLOWLIST',
      `Expected ${JSON.stringify(input)} to throw INVALID_IP_ALLOWLIST`
    );
  }

  assert.throws(
    () => validateIpAllowlist('10.0.0.1'),
    (err) => err.code === 'INVALID_IP_ALLOWLIST'
  );
});

test('validateIpAllowlist enforces MAX_IP_ALLOWLIST_ENTRIES (50)', () => {
  const fifty = Array.from({ length: MAX_IP_ALLOWLIST_ENTRIES }, (_, i) => `10.0.0.${i}`);
  assert.equal(validateIpAllowlist(fifty).length, 50);

  const fiftyOne = [...fifty, '10.0.0.50'];
  assert.throws(
    () => validateIpAllowlist(fiftyOne),
    (err) => err.code === 'INVALID_IP_ALLOWLIST' && /50/.test(err.message)
  );
});

test('isIpAllowed matches IPv4, IPv4 CIDR, IPv6, IPv6 CIDR, and IPv4-mapped IPv6', () => {
  // Exact IPv4
  assert.equal(isIpAllowed('203.0.113.10', ['203.0.113.10']), true);
  assert.equal(isIpAllowed('203.0.113.11', ['203.0.113.10']), false);

  // IPv4 CIDR
  assert.equal(isIpAllowed('10.0.5.42', ['10.0.5.0/24']), true);
  assert.equal(isIpAllowed('10.0.6.1', ['10.0.5.0/24']), false);
  assert.equal(isIpAllowed('198.51.100.7', ['0.0.0.0/0']), true);
  assert.equal(isIpAllowed('192.168.1.5', ['192.168.1.5/32']), true);
  assert.equal(isIpAllowed('192.168.1.6', ['192.168.1.5/32']), false);

  // Exact IPv6 (compressed vs expanded)
  assert.equal(isIpAllowed('2001:0db8:0000:0000:0000:0000:0000:0001', ['2001:db8::1']), true);
  assert.equal(isIpAllowed('2001:db8::2', ['2001:db8::1']), false);

  // IPv6 CIDR
  assert.equal(isIpAllowed('2001:db8:abcd::1234', ['2001:db8::/32']), true);
  assert.equal(isIpAllowed('2001:db9::1', ['2001:db8::/32']), false);
  assert.equal(isIpAllowed('fe80::1', ['::/0']), true);

  // IPv4-mapped IPv6 client IP vs IPv4 entry / CIDR
  assert.equal(isIpAllowed('::ffff:203.0.113.10', ['203.0.113.10']), true);
  assert.equal(isIpAllowed('::ffff:10.0.5.99', ['10.0.5.0/24']), true);
  assert.equal(isIpAllowed('::ffff:10.0.6.1', ['10.0.5.0/24']), false);

  // IPv4 client IP vs IPv4-mapped IPv6 entry / CIDR
  assert.equal(isIpAllowed('10.0.5.12', ['::ffff:10.0.5.0/120']), true);
  assert.equal(isIpAllowed('10.0.6.12', ['::ffff:10.0.5.0/120']), false);
  assert.equal(isIpAllowed('203.0.113.10', ['::ffff:203.0.113.10']), true);
  assert.equal(isIpAllowed('203.0.113.10', ['::/0']), true);
});

test('isIpAllowed allows all when empty and fails closed when non-empty with missing/invalid IP', () => {
  assert.equal(isIpAllowed(null, []), true);
  assert.equal(isIpAllowed(undefined, null), true);
  assert.equal(isIpAllowed('', []), true);

  assert.equal(isIpAllowed(null, ['10.0.0.1']), false);
  assert.equal(isIpAllowed(undefined, ['10.0.0.1']), false);
  assert.equal(isIpAllowed('', ['10.0.0.1']), false);
  assert.equal(isIpAllowed('not-an-ip', ['10.0.0.1']), false);
});

test('getApiKeyExpiryStatus classifies never, active, expiring_soon, and expired', () => {
  const now = new Date('2026-06-01T12:00:00.000Z');
  assert.equal(DEFAULT_EXPIRY_WARNING_DAYS, 7);

  assert.deepEqual(getApiKeyExpiryStatus(null, now), {
    status: 'never',
    daysRemaining: null,
  });

  // Expired in past
  assert.deepEqual(getApiKeyExpiryStatus(new Date('2026-05-31T12:00:00.000Z'), now), {
    status: 'expired',
    daysRemaining: 0,
  });

  // Exactly now -> expired
  assert.deepEqual(getApiKeyExpiryStatus(now, now), {
    status: 'expired',
    daysRemaining: 0,
  });

  // 1 hour left -> expiring_soon (1 day remaining rounded up)
  assert.deepEqual(getApiKeyExpiryStatus(new Date('2026-06-01T13:00:00.000Z'), now), {
    status: 'expiring_soon',
    daysRemaining: 1,
  });

  // Exactly 7 days left -> expiring_soon
  assert.deepEqual(getApiKeyExpiryStatus(new Date('2026-06-08T12:00:00.000Z'), now), {
    status: 'expiring_soon',
    daysRemaining: 7,
  });

  // 8 days left -> active
  assert.deepEqual(getApiKeyExpiryStatus(new Date('2026-06-09T12:00:00.000Z'), now), {
    status: 'active',
    daysRemaining: 8,
  });
});

test('requireTenantApiKey returns 403 API_KEY_IP_NOT_ALLOWED and never logs raw secret key', async () => {
  const rawKey = `agv2_live_${crypto.randomBytes(32).toString('base64url')}`;
  const audits = [];
  const middleware = createRequireTenantApiKey({
    findKey: async () => ({
      id: 'key-1',
      tenant_id: 'tenant-1',
      name: 'Restricted key',
      environment: 'live',
      scopes: ['users:read'],
      expires_at: null,
      ip_allowlist: ['203.0.113.0/24'],
    }),
    audit: async (_req, entry) => {
      audits.push(entry);
    },
  });

  // Disallowed IP
  {
    const req = makeMockReq({ apiKey: rawKey, ip: '198.51.100.25' });
    const res = makeMockRes();
    let nextCalled = false;
    await middleware(req, res, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body?.error?.code, 'API_KEY_IP_NOT_ALLOWED');
    assert.equal(audits.length, 1);
    assert.equal(audits[0].event, 'TENANT_API_KEY_IP_DENIED');
    assert.equal(audits[0].outcome, 'denied');
    assert.equal(audits[0].tenantId, 'tenant-1');
    assert.equal(audits[0].metadata.apiKeyId, 'key-1');
    assert.equal(audits[0].metadata.clientIp, '198.51.100.25');
    assert.equal(JSON.stringify(audits[0]).includes(rawKey), false);
  }

  // Missing IP (fail closed)
  {
    const req = makeMockReq({ apiKey: rawKey });
    const res = makeMockRes();
    let nextCalled = false;
    await middleware(req, res, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body?.error?.code, 'API_KEY_IP_NOT_ALLOWED');
  }

  // Allowed IP (IPv4-mapped IPv6 matching IPv4 CIDR)
  {
    const req = makeMockReq({ apiKey: rawKey, ip: '::ffff:203.0.113.42' });
    const res = makeMockRes();
    let nextCalled = false;
    await middleware(req, res, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, true);
    assert.equal(req.tenant.id, 'tenant-1');
    assert.equal(req.apiKey.id, 'key-1');
    assert.deepEqual(req.apiKey.ipAllowlist, ['203.0.113.0/24']);
  }
});

test('requireTenantApiKey permits any IP when allowlist is empty', async () => {
  const rawKey = `agv2_test_${crypto.randomBytes(32).toString('base64url')}`;
  const middleware = createRequireTenantApiKey({
    findKey: async () => ({
      id: 'key-2',
      tenant_id: 'tenant-2',
      name: 'Open key',
      environment: 'test',
      scopes: ['users:read'],
      expires_at: null,
      ip_allowlist: [],
    }),
    audit: async () => {},
  });

  const req = makeMockReq({ apiKey: rawKey, ip: '198.51.100.99' });
  const res = makeMockRes();
  let nextCalled = false;
  await middleware(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
  assert.equal(req.tenant.id, 'tenant-2');
  assert.deepEqual(req.apiKey.ipAllowlist, []);
});
