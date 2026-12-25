import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/db/pool.js';
import { schemaSnapshot, checkCompatibility } from '../src/db/schemaCompatibility.js';

test('rolling upgrades allow optional fields and reject incompatible DDL before commit', async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('CREATE TABLE public.compat_test (id integer primary key, label text)');
    const before = await schemaSnapshot(client);
    await client.query('ALTER TABLE compat_test ADD COLUMN optional text');
    checkCompatibility(before, await schemaSnapshot(client));
    for (const ddl of [
      'DROP COLUMN label',
      'ADD COLUMN required text NOT NULL',
      'ALTER COLUMN label TYPE varchar(16)',
      'ADD UNIQUE(label)',
    ]) {
      await client.query('SAVEPOINT trial');
      await client.query('ALTER TABLE compat_test ' + ddl);
      const after = await schemaSnapshot(client);
      assert.throws(() => checkCompatibility(before, after), /compatibility|restriction/);
      await client.query('ROLLBACK TO trial');
    }
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
