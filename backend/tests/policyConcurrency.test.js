import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/db/pool.js';
import * as service from '../src/modules/tenantSettings/tenantSettings.service.js';
import { tenantSettingsController } from '../src/modules/tenantSettings/tenantSettings.controller.js';
import {
  up as migrationUp,
  down as migrationDown,
} from '../migrations/033_policy_optimistic_concurrency.js';

function createMockReq(body = {}) {
  return {
    tenant: { id: 'tenant-1' },
    member: { id: 'member-1', email: 'admin@example.com', role: 'owner' },
    headers: { 'user-agent': 'node-test' },
    ip: '127.0.0.1',
    body,
  };
}

function createMockRes() {
  return {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.payload = body;
      return this;
    },
  };
}

function withMockDb(t, handlers) {
  const originalConnect = pool.connect;
  const originalQuery = pool.query;
  const queries = [];
  let released = false;

  const client = {
    async query(sql, params) {
      queries.push({ sql, params });
      return handlers.clientQuery(sql, params);
    },
    release() {
      released = true;
    },
  };

  pool.connect = async () => client;
  pool.query = async (sql, params) => {
    queries.push({ sql, params });
    if (handlers.poolQuery) return handlers.poolQuery(sql, params);
    throw new Error(`Unexpected pool.query: ${sql}`);
  };

  t.after(() => {
    pool.connect = originalConnect;
    pool.query = originalQuery;
  });

  return { queries, wasReleased: () => released };
}

test('migration 033 adds and removes policy version columns idempotently', async () => {
  const executed = [];
  const fakeClient = {
    async query(sql) {
      executed.push(sql);
      return { rows: [], rowCount: 0 };
    },
  };

  await migrationUp(fakeClient);
  assert.equal(executed.length, 1);
  assert.match(executed[0], /ADD COLUMN IF NOT EXISTS adaptive_mfa_version INTEGER NOT NULL DEFAULT 1/i);
  assert.match(executed[0], /ADD COLUMN IF NOT EXISTS mfa_bombing_version INTEGER NOT NULL DEFAULT 1/i);
  assert.match(
    executed[0],
    /ADD COLUMN IF NOT EXISTS trusted_device_version INTEGER NOT NULL DEFAULT 1/i
  );

  await migrationDown(fakeClient);
  assert.equal(executed.length, 2);
  assert.match(executed[1], /DROP COLUMN IF EXISTS adaptive_mfa_version/i);
  assert.match(executed[1], /DROP COLUMN IF EXISTS mfa_bombing_version/i);
  assert.match(executed[1], /DROP COLUMN IF EXISTS trusted_device_version/i);
});

test('getSettings returns adaptiveMfaVersion, mfaBombingVersion, and trustedDeviceVersion', async (t) => {
  withMockDb(t, {
    poolQuery: async () => ({
      rowCount: 1,
      rows: [
        {
          id: 'tenant-1',
          name: 'Acme',
          slug: 'acme',
          status: 'active',
          tier: 'free',
          branding: {},
          verification_mode: 'number_choice',
          allow_push_mode_downgrade: false,
          push_policy_version: 2,
          adaptive_mfa_policy: { enabled: true },
          adaptive_mfa_version: 4,
          mfa_bombing_policy: { enabled: true, threshold: 4 },
          mfa_bombing_version: 7,
          trusted_device_policy: { enabled: true, durationDays: 14 },
          trusted_device_version: 3,
          auth_policy: 'both',
          push_enabled: true,
          created_at: new Date('2026-01-01T00:00:00.000Z'),
        },
      ],
    }),
    clientQuery: async () => ({ rows: [], rowCount: 0 }),
  });

  const result = await service.getSettings('tenant-1');
  assert.equal(result.tenant.adaptiveMfaVersion, 4);
  assert.equal(result.tenant.mfaBombingVersion, 7);
  assert.equal(result.tenant.trustedDeviceVersion, 3);
});

const policyCases = [
  {
    name: 'adaptiveMfa',
    column: 'adaptive_mfa_policy',
    versionColumn: 'adaptive_mfa_version',
    responsePolicyKey: 'adaptiveMfaPolicy',
    responseVersionKey: 'adaptiveMfaVersion',
    controllerMethod: 'updateAdaptiveMfaPolicy',
    body: {
      enabled: true,
      escalateOnNewIp: true,
      escalateOnNewCountry: true,
      escalateOnUnknownDevice: false,
      escalateOnRecentFailures: true,
      failureThreshold: 4,
      failureWindowMinutes: 30,
    },
  },
  {
    name: 'mfaBombing',
    column: 'mfa_bombing_policy',
    versionColumn: 'mfa_bombing_version',
    responsePolicyKey: 'mfaBombingPolicy',
    responseVersionKey: 'mfaBombingVersion',
    controllerMethod: 'updateMfaBombingPolicy',
    body: {
      enabled: true,
      threshold: 5,
      windowMinutes: 10,
      cooldownMinutes: 20,
    },
  },
  {
    name: 'trustedDevice',
    column: 'trusted_device_policy',
    versionColumn: 'trusted_device_version',
    responsePolicyKey: 'trustedDevicePolicy',
    responseVersionKey: 'trustedDeviceVersion',
    controllerMethod: 'updateTrustedDevicePolicy',
    body: {
      enabled: true,
      durationDays: 14,
      maxDevicesPerUser: 3,
    },
  },
];

for (const policyCase of policyCases) {
  test(`${policyCase.name}: increments version and returns updated version on matching expectedVersion`, async (t) => {
    let version = 3;
    const mock = withMockDb(t, {
      clientQuery: async (sql) => {
        if (/^BEGIN$|^COMMIT$|^ROLLBACK$/i.test(sql)) return { rows: [], rowCount: 0 };
        if (sql.includes('FOR UPDATE')) {
          return {
            rowCount: 1,
            rows: [{ [policyCase.column]: { enabled: false }, [policyCase.versionColumn]: version }],
          };
        }
        if (sql.includes(`UPDATE tenants`)) {
          assert.match(sql, new RegExp(`${policyCase.versionColumn}\\s*=\\s*${policyCase.versionColumn}\\s*\\+\\s*1`));
          version += 1;
          return {
            rowCount: 1,
            rows: [{ [policyCase.versionColumn]: version }],
          };
        }
        if (sql.includes('INSERT INTO audit_logs')) {
          return { rowCount: 1, rows: [{ id: 'audit-1' }] };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      },
    });

    const req = createMockReq({ ...policyCase.body, expectedVersion: 3 });
    const res = createMockRes();
    await tenantSettingsController[policyCase.controllerMethod](req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.data[policyCase.responseVersionKey], 4);
    assert.deepEqual(res.payload.data[policyCase.responsePolicyKey], policyCase.body);
    assert.equal(mock.wasReleased(), true);
    assert.ok(mock.queries.some((q) => /FOR UPDATE/i.test(q.sql)));
    assert.ok(mock.queries.some((q) => /^COMMIT$/i.test(q.sql)));
  });

  test(`${policyCase.name}: rejects stale expectedVersion with 409 POLICY_VERSION_CONFLICT and skips UPDATE`, async (t) => {
    let updated = false;
    const mock = withMockDb(t, {
      clientQuery: async (sql) => {
        if (/^BEGIN$|^COMMIT$|^ROLLBACK$/i.test(sql)) return { rows: [], rowCount: 0 };
        if (sql.includes('FOR UPDATE')) {
          return {
            rowCount: 1,
            rows: [{ [policyCase.column]: { enabled: false }, [policyCase.versionColumn]: 5 }],
          };
        }
        if (sql.includes('UPDATE tenants')) {
          updated = true;
          throw new Error('UPDATE must not run on version conflict');
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      },
    });

    const req = createMockReq({ ...policyCase.body, expectedVersion: 4 });
    const res = createMockRes();
    await assert.rejects(
      () => tenantSettingsController[policyCase.controllerMethod](req, res),
      (err) => {
        assert.equal(err.status, 409);
        assert.equal(err.code, 'POLICY_VERSION_CONFLICT');
        assert.match(err.message, /updated by another admin/i);
        return true;
      }
    );

    assert.equal(updated, false);
    assert.equal(mock.wasReleased(), true);
    assert.ok(mock.queries.some((q) => /^ROLLBACK$/i.test(q.sql)));
  });

  test(`${policyCase.name}: rejects missing expectedVersion to prevent silent overwrites`, async () => {
    const req = createMockReq({ ...policyCase.body });
    await assert.rejects(
      () => tenantSettingsController[policyCase.controllerMethod](req, createMockRes()),
      (err) => err.status === 400 && err.code === 'INVALID_INPUT'
    );
  });

  test(`${policyCase.name}: rejects invalid expectedVersion (0 / negative / non-int) and unknown keys`, async () => {
    for (const badVersion of [0, -1, 1.5, '2']) {
      const req = createMockReq({ ...policyCase.body, expectedVersion: badVersion });
      await assert.rejects(
        () => tenantSettingsController[policyCase.controllerMethod](req, createMockRes()),
        (err) => err.status === 400 && err.code === 'INVALID_INPUT'
      );
    }

    const reqExtra = createMockReq({ ...policyCase.body, expectedVersion: 1, unexpected: true });
    await assert.rejects(
      () => tenantSettingsController[policyCase.controllerMethod](reqExtra, createMockRes()),
      (err) => err.status === 400 && err.code === 'INVALID_INPUT'
    );
  });
}
