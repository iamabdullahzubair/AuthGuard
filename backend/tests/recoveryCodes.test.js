import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import Redis from 'ioredis';

process.env.V2_DATABASE_URL = 'postgresql://localhost/test';
process.env.V2_ENCRYPTION_KEY = 'a'.repeat(64);
process.env.V2_REDIS_URL = 'redis://localhost:6379';

const { pool } = await import('../src/db/pool.js');
const {
  RECOVERY_CODE_ALPHABET,
  RECOVERY_CODE_COUNT,
  generateRecoveryCodes,
  hashRecoveryCode,
  isValidNormalizedRecoveryCode,
  normalizeRecoveryCode,
  safeCompareHex,
  verifyRecoveryCodeHash,
} = await import('../src/modules/endUsers/recoveryCodes.js');
const repo = await import('../src/modules/endUsers/endUsers.repository.js');
const service = await import('../src/modules/endUsers/endUsers.service.js');
const { limitRecoveryCodeAttempts } = await import(
  '../src/modules/endUsers/endUserTotpRateLimit.js'
);

test('generates 10 unique recovery codes without ambiguous characters and normalizes input', () => {
  const codes = generateRecoveryCodes();
  assert.equal(codes.length, RECOVERY_CODE_COUNT);
  assert.equal(new Set(codes).size, RECOVERY_CODE_COUNT);

  for (const code of codes) {
    assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.equal(/[01OI]/.test(code), false, `ambiguous char found in ${code}`);
    const normalized = normalizeRecoveryCode(code);
    assert.equal(isValidNormalizedRecoveryCode(normalized), true);
    for (const ch of normalized) {
      assert.equal(RECOVERY_CODE_ALPHABET.includes(ch), true);
    }
  }

  // Formatting variations normalize to the exact same value
  const sample = codes[0];
  const lowerSpaced = `  ${sample.toLowerCase().replace(/-/g, ' ')}  `;
  const plain = sample.replace(/-/g, '');
  assert.equal(normalizeRecoveryCode(lowerSpaced), plain);
  assert.equal(normalizeRecoveryCode(sample), plain);
  assert.equal(isValidNormalizedRecoveryCode('00001111OOOO'), false);
});

test('hashes recovery codes securely with constant-time verification', () => {
  const [code] = generateRecoveryCodes(1);
  const hash = hashRecoveryCode(code);

  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.equal(hash.includes(code), false);
  assert.equal(hash.includes(normalizeRecoveryCode(code)), false);

  assert.equal(verifyRecoveryCodeHash(code, hash), true);
  assert.equal(verifyRecoveryCodeHash(` ${code.toLowerCase().replace(/-/g, ' ')} `, hash), true);
  assert.equal(verifyRecoveryCodeHash('AAAA-BBBB-CCCC', hash), false);
  assert.equal(safeCompareHex(hash, 'not-hex'), false);
  assert.equal(safeCompareHex(hash, hash.slice(0, 62) + '00'), false);
});

function createInMemoryRecoveryDb() {
  const users = new Map([
    [
      'user-1',
      {
        id: 'user-1',
        tenant_id: 'tenant-a',
        email: 'alice@example.com',
        status: 'active',
        two_factor_enabled: true,
      },
    ],
    [
      'user-2',
      {
        id: 'user-2',
        tenant_id: 'tenant-b',
        email: 'bob@example.com',
        status: 'active',
        two_factor_enabled: true,
      },
    ],
  ]);
  const codes = [];
  const webhooks = [];
  let lockChain = Promise.resolve();

  const makeClient = () => {
    let releaseLock = null;
    return {
      async query(sql, params = []) {
        if (sql === 'BEGIN') {
          let acquired;
          const prev = lockChain;
          lockChain = new Promise((resolve) => {
            acquired = resolve;
          });
          await prev;
          releaseLock = acquired;
          return { command: 'BEGIN', rows: [], rowCount: 0 };
        }
        if (sql === 'COMMIT' || sql === 'ROLLBACK') {
          if (releaseLock) {
            const done = releaseLock;
            releaseLock = null;
            done();
          }
          return { command: sql, rows: [], rowCount: 0 };
        }
        if (sql.includes('FROM end_users') && sql.includes('WHERE tenant_id = $1 AND id = $2')) {
          const user = users.get(params[1]);
          if (!user || user.tenant_id !== params[0]) {
            return { rows: [], rowCount: 0 };
          }
          return { rows: [user], rowCount: 1 };
        }
        if (sql.includes('UPDATE end_user_recovery_codes') && sql.includes('SET revoked_at = NOW()')) {
          let count = 0;
          for (const row of codes) {
            if (
              row.tenant_id === params[0] &&
              row.end_user_id === params[1] &&
              row.used_at === null &&
              row.revoked_at === null
            ) {
              row.revoked_at = new Date();
              count += 1;
            }
          }
          return { rows: [], rowCount: count };
        }
        if (sql.includes('INSERT INTO end_user_recovery_codes')) {
          const createdAt = new Date();
          for (let i = 0; i < params.length; i += 5) {
            codes.push({
              id: params[i],
              tenant_id: params[i + 1],
              end_user_id: params[i + 2],
              code_hash: params[i + 3],
              batch_id: params[i + 4],
              used_at: null,
              revoked_at: null,
              created_at: createdAt,
            });
          }
          return { rows: [{ created_at: createdAt }], rowCount: params.length / 5 };
        }
        if (
          sql.includes('SELECT id, code_hash, batch_id') &&
          sql.includes('FROM end_user_recovery_codes')
        ) {
          const active = codes.filter(
            (row) =>
              row.tenant_id === params[0] &&
              row.end_user_id === params[1] &&
              row.used_at === null &&
              row.revoked_at === null
          );
          return { rows: active, rowCount: active.length };
        }
        if (sql.includes('UPDATE end_user_recovery_codes') && sql.includes('SET used_at = NOW()')) {
          const match = codes.find(
            (row) =>
              row.id === params[0] &&
              row.tenant_id === params[1] &&
              row.end_user_id === params[2] &&
              row.used_at === null &&
              row.revoked_at === null
          );
          if (!match) return { rows: [], rowCount: 0 };
          match.used_at = new Date();
          return { rows: [{ id: match.id, batch_id: match.batch_id }], rowCount: 1 };
        }
        if (sql.includes('AS remaining_count') && sql.includes('AS total_active')) {
          const scoped = codes.filter(
            (row) => row.tenant_id === params[0] && row.end_user_id === params[1]
          );
          const remaining = scoped.filter((r) => r.used_at === null && r.revoked_at === null).length;
          const totalActive = scoped.filter((r) => r.revoked_at === null).length;
          const used = scoped.filter((r) => r.used_at !== null).length;
          const last = scoped.length ? scoped[scoped.length - 1].created_at : null;
          return {
            rows: [
              {
                remaining_count: remaining,
                total_active: totalActive,
                used_count: used,
                last_generated_at: last,
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes('COUNT(*)::int AS remaining_count')) {
          const remaining = codes.filter(
            (row) =>
              row.tenant_id === params[0] &&
              row.end_user_id === params[1] &&
              row.used_at === null &&
              row.revoked_at === null
          ).length;
          return { rows: [{ remaining_count: remaining }], rowCount: 1 };
        }
        if (sql.includes('webhook_outbox')) {
          webhooks.push({ sql, params });
          return { rows: [{ id: crypto.randomUUID() }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release() {
        if (releaseLock) {
          const done = releaseLock;
          releaseLock = null;
          done();
        }
      },
    };
  };

  return { users, codes, webhooks, makeClient };
}

test('regeneration stores hashes only, revokes prior codes, and single-use consumption prevents reuse & cross-tenant access', async (t) => {
  const db = createInMemoryRecoveryDb();
  t.mock.method(pool, 'connect', async () => db.makeClient());
  t.mock.method(pool, 'query', async (sql, params) => {
    const client = db.makeClient();
    return client.query(sql, params);
  });

  // First generation
  const first = await service.regenerateRecoveryCodes({
    tenantId: 'tenant-a',
    userId: 'user-1',
  });
  assert.equal(first.codes.length, 10);
  assert.equal(first.remainingCount, 10);
  assert.equal(db.codes.length, 10);

  // Ensure no plaintext codes are stored anywhere in DB rows
  for (const row of db.codes) {
    assert.match(row.code_hash, /^[a-f0-9]{64}$/);
    for (const plaintext of first.codes) {
      assert.notEqual(row.code_hash, plaintext);
      assert.notEqual(row.code_hash, normalizeRecoveryCode(plaintext));
    }
  }

  // Regeneration revokes previous 10 unused codes
  const second = await service.regenerateRecoveryCodes({
    tenantId: 'tenant-a',
    userId: 'user-1',
  });
  assert.equal(second.codes.length, 10);
  assert.equal(db.codes.filter((r) => r.revoked_at !== null).length, 10);
  assert.equal(db.codes.filter((r) => r.revoked_at === null && r.used_at === null).length, 10);

  // Old revoked code is rejected
  const oldAttempt = await service.verifyRecoveryCode({
    tenantId: 'tenant-a',
    userId: 'user-1',
    code: first.codes[0],
  });
  assert.deepEqual(oldAttempt, { valid: false });

  // Cross-tenant attempt is denied with 404
  await assert.rejects(
    () =>
      service.verifyRecoveryCode({
        tenantId: 'tenant-b',
        userId: 'user-1',
        code: second.codes[0],
      }),
    (err) => err.status === 404 && err.code === 'END_USER_NOT_FOUND'
  );

  // Concurrent consumption of the same valid code: exactly ONE succeeds
  const formattedVariant = ` ${second.codes[0].toLowerCase().replace(/-/g, ' ')} `;
  const [attempt1, attempt2] = await Promise.all([
    service.verifyRecoveryCode({
      tenantId: 'tenant-a',
      userId: 'user-1',
      code: second.codes[0],
    }),
    service.verifyRecoveryCode({
      tenantId: 'tenant-a',
      userId: 'user-1',
      code: formattedVariant,
    }),
  ]);
  const succeeded = [attempt1, attempt2].filter((r) => r.valid);
  const failed = [attempt1, attempt2].filter((r) => !r.valid);
  assert.equal(succeeded.length, 1);
  assert.equal(failed.length, 1);
  assert.equal(succeeded[0].remainingCount, 9);

  // Webhook emitted exactly once for login.approved
  assert.equal(db.webhooks.length, 1);
  assert.equal(db.webhooks[0].params[2], 'login.approved');

  // Status endpoint returns counts only, no hashes
  const status = await repo.getRecoveryCodesStatus('tenant-a', 'user-1');
  assert.equal(status.remainingCount, 9);
  assert.equal(status.usedCount, 1);
  assert.equal(status.totalActive, 10);
  assert.ok(status.lastGeneratedAt);
});

test('rejects recovery code consumption when two_factor_enabled is false and rejects regeneration for disabled users', async (t) => {
  const db = createInMemoryRecoveryDb();
  t.mock.method(pool, 'connect', async () => db.makeClient());
  t.mock.method(pool, 'query', async (sql, params) => {
    const client = db.makeClient();
    return client.query(sql, params);
  });

  const generated = await service.regenerateRecoveryCodes({
    tenantId: 'tenant-a',
    userId: 'user-1',
  });

  // Turn off 2FA: consuming a valid code must fail without marking it used
  db.users.get('user-1').two_factor_enabled = false;
  await assert.rejects(
    () =>
      service.verifyRecoveryCode({
        tenantId: 'tenant-a',
        userId: 'user-1',
        code: generated.codes[0],
      }),
    (err) => err.status === 404 && err.code === 'MFA_NOT_ENABLED'
  );
  assert.equal(db.codes.filter((r) => r.used_at !== null).length, 0);

  // resetEndUserFactor revokes all unused recovery codes
  const resetResult = await repo.resetEndUserFactor('tenant-a', 'user-1');
  assert.equal(resetResult.revokedRecoveryCodeCount, 10);
  assert.equal(db.codes.filter((r) => r.revoked_at === null && r.used_at === null).length, 0);

  // Disabled user cannot regenerate recovery codes
  db.users.get('user-1').status = 'disabled';
  await assert.rejects(
    () =>
      service.regenerateRecoveryCodes({
        tenantId: 'tenant-a',
        userId: 'user-1',
      }),
    (err) => err.status === 409 && err.code === 'END_USER_DISABLED'
  );
});

test('rate limits recovery code verification after 10 attempts', async (t) => {
  const { getRedisClient } = await import('../src/infra/redis/redisClient.js');
  const redisClient = getRedisClient();
  const prevStatus = redisClient.status;
  Object.defineProperty(redisClient, 'status', { value: 'ready', configurable: true });
  t.after(() => {
    Object.defineProperty(redisClient, 'status', { value: prevStatus, configurable: true });
  });

  const attempts = new Map();
  t.mock.method(Redis.prototype, 'eval', async (_script, _numKeys, key) => {
    const next = (attempts.get(key) || 0) + 1;
    attempts.set(key, next);
    return next;
  });

  const makeReq = () => ({
    tenant: { id: 'tenant-a' },
    params: { userId: 'user-1' },
    headers: {},
    socket: { remoteAddress: '127.0.0.1' },
    get: () => undefined,
  });

  let nextCalls = 0;
  for (let i = 0; i < 10; i += 1) {
    let errorStatus = null;
    await limitRecoveryCodeAttempts(
      makeReq(),
      {
        status(code) {
          errorStatus = code;
          return this;
        },
        json() {
          return this;
        },
      },
      () => {
        nextCalls += 1;
      }
    );
    assert.equal(errorStatus, null);
  }
  assert.equal(nextCalls, 10);

  let limitedStatus = null;
  let limitedBody = null;
  await limitRecoveryCodeAttempts(
    makeReq(),
    {
      status(code) {
        limitedStatus = code;
        return this;
      },
      json(body) {
        limitedBody = body;
        return this;
      },
    },
    () => {
      assert.fail('next() should not be called when rate limited');
    }
  );
  assert.equal(limitedStatus, 429);
  assert.equal(limitedBody.error.code, 'RECOVERY_CODE_RATE_LIMITED');
});
