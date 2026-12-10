const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { createApp } = require('../dist/api/app');
const { createSchemaV1 } = require('../dist/api/database');

async function records(db) {
  const { rows } = await db.query(`
    SELECT
      (SELECT jsonb_agg(to_jsonb(u) ORDER BY id) FROM app_users u) AS users,
      (SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM requests r) AS requests,
      (SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM audit_logs a) AS audit`);
  return rows[0];
}

test('a v1 database keeps its users, decisions and audit records through the v2 upgrade and another startup', async () => {
  const originalUrl = process.env.DATABASE_URL;
  const url = new URL(originalUrl);
  if (url.pathname !== '/opsdesk_test') throw new Error('Use the OpsDesk test database.');
  const schema = 'upgrade_' + randomUUID().replaceAll('-', '');
  const admin = new Pool({ connectionString: originalUrl });
  url.searchParams.set('options', '-c search_path=' + schema);
  const db = new Pool({ connectionString: url.href });
  try {
    await admin.query('CREATE SCHEMA ' + schema);
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query('CREATE TABLE opsdesk_migrations(version integer PRIMARY KEY)');
      await createSchemaV1(client);
      await client.query('INSERT INTO opsdesk_migrations VALUES (1)');
      await client.query(`
        WITH decision AS (
          UPDATE requests SET status='APPROVED',
            decider_id=(SELECT id FROM app_users WHERE username='approver'),
            decided_at=clock_timestamp(), reason='마이그레이션 전 처리한 요청'
          WHERE id=(SELECT min(id) FROM requests)
          RETURNING id,decider_id,decided_at
        )
        INSERT INTO audit_logs(request_id,actor_id,action,created_at)
        SELECT id,decider_id,'APPROVED',decided_at FROM decision`);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    const indexOid = async () => (await db.query(
      "SELECT to_regclass('audit_actor_action_time')::oid AS oid")).rows[0].oid;
    expect(await indexOid()).toBeNull();
    const before = await records(db);
    expect(before.users).toHaveLength(4);
    expect(before.requests).toHaveLength(3);
    expect(before.audit).toHaveLength(4);

    process.env.DATABASE_URL = url.href;
    const firstApp = await createApp();
    await firstApp.close();
    const oid = await indexOid();
    expect(oid).not.toBeNull();
    expect(await records(db)).toEqual(before);
    const secondApp = await createApp();
    await secondApp.close();
    expect(await indexOid()).toBe(oid);
    expect(await records(db)).toEqual(before);
    expect((await db.query('SELECT version FROM opsdesk_migrations ORDER BY version')).rows)
      .toEqual([{ version: 1 }, { version: 2 }]);
  } finally {
    process.env.DATABASE_URL = originalUrl;
    await db.end();
    try { await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); }
    finally { await admin.end(); }
  }
});
