import assert from 'node:assert/strict';
import os from 'node:os';
import { readFile, writeFile } from 'node:fs/promises';
import pg from 'pg';
import { createApp } from '../dist/api/app.js';
import { buildAuditQuery } from '../dist/api/audit.js';
import { Database } from '../dist/api/database.js';
import { connectK6 } from './benchmark-k6.mjs';

// Only local.mjs benchmark provisions this empty, uniquely ported cluster.
const baseline = new URL(process.env.DATABASE_URL);
assert.equal(baseline.hostname, '127.0.0.1');
assert.equal(baseline.pathname, '/opsdesk_bench_before');
const connection = db => new URL('/' + db, baseline).href;
const fixtureFile = new URL('./benchmark-fixture.sql', import.meta.url);
const k6File = new URL('../k6/scripts/audit-search.js', import.meta.url);
const evidence = new URL('../.local/audit-search-results.json', import.meta.url);
const stages = ['before', 'after', 'after', 'before', 'before', 'after'];
const filter = { from: '2026-08-10', to: '2026-08-16', result: 'REJECTED', limit: '20' };
const apps = {};

async function useDb(name, callback) {
  const client = new pg.Client({ connectionString: connection(name) });
  await client.connect();
  try { return await callback(client); } finally { await client.end(); }
}

async function prepareDatabases() {
  // Suppress exactly migration 2 in the control. All v1 tables, constraints and indexes stay active.
  await useDb('opsdesk_bench_before', async client => {
    const { rows } = await client.query("SELECT to_regclass('public.opsdesk_migrations') AS existing");
    assert.equal(rows[0].existing, null, 'Refusing to use an existing database');
    await client.query('CREATE TABLE opsdesk_migrations (version integer PRIMARY KEY)');
    await client.query('INSERT INTO opsdesk_migrations VALUES (2)');
  });
  const seedApp = await createApp();
  await seedApp.close();
  const data = await useDb('opsdesk_bench_before', async client => {
    await client.query(await readFile(fixtureFile, 'utf8'));
    await client.query('VACUUM ANALYZE');
    const { rows: [actor] } = await client.query("SELECT id FROM app_users WHERE username='bench_7'");
    filter.actorId = actor.id;
    const { rows: [counts] } = await client.query(`
      SELECT count(*)::int AS events, count(DISTINCT request_id)::int AS requests,
             count(*) FILTER (WHERE actor_id=$1 AND action='REJECTED'
               AND created_at >= '2026-08-10 00:00+09' AND created_at < '2026-08-17 00:00+09')::int AS qualifying
        FROM audit_logs`, [actor.id]);
    return counts;
  });
  // Physical clone keeps the heap order, initial indexes and statistics identical.
  await useDb('postgres', client => client.query(
    'CREATE DATABASE opsdesk_bench_after WITH TEMPLATE opsdesk_bench_before'));
  await useDb('opsdesk_bench_after', client => client.query('DELETE FROM opsdesk_migrations WHERE version=2'));
  return data;
}

async function startApp(stage) {
  process.env.DATABASE_URL = connection('opsdesk_bench_' + stage);
  const app = await createApp();
  apps[stage] = app;
  await app.listen(0, '127.0.0.1');
  const pool = app.get(Database).pool;
  const { rows: [index] } = await pool.query(`
    SELECT pg_get_indexdef(oid) AS definition, pg_relation_size(oid)::int AS bytes
      FROM pg_class WHERE oid = to_regclass('audit_actor_action_time')`);
  assert.equal(Boolean(index), stage === 'after');
  return { url: await app.getUrl(), pool, index: index || null };
}

async function expectedPage(pool, filters) {
  const { text, values, size } = buildAuditQuery(filters);
  const { rows } = await pool.query(text, values);
  assert.equal(rows.length, size + 1);
  const ids = rows.slice(0, size).map(row => row.id);
  return { search: new URLSearchParams(filters).toString(), ids, nextCursor: ids.at(-1) };
}

async function measurePlan(pool, filters) {
  const { text, values } = buildAuditQuery(filters);
  const explain = async () => {
    const { rows } = await pool.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + text, values);
    return rows[0]['QUERY PLAN'][0];
  };
  await explain(); // discard one execution per batch
  const samples = [];
  let representative;
  for (let i = 0; i < 7; i++) {
    const plan = await explain();
    if (i === 3) representative = plan;
    samples.push({ ms: plan['Execution Time'], hit: plan.Plan['Shared Hit Blocks'],
      read: plan.Plan['Shared Read Blocks'] });
  }
  return { samples, representative };
}

const mcp = await connectK6();
try {
  const info = JSON.parse(await mcp.tool('info'));
  const data = await prepareDatabases();
  const phases = { before: await startApp('before'), after: await startApp('after') };
  const cases = {};
  for (const [name, filters] of Object.entries({ filtered: filter, latest: { limit: '20' } })) {
    cases[name] = await expectedPage(phases.before.pool, filters);
    assert.deepEqual(await expectedPage(phases.after.pool, filters), cases[name]);
  }
  const source = await readFile(k6File, 'utf8');
  const scripts = {};
  const validation = {};
  for (const stage of ['before', 'after']) {
    const config = { cases, url: phases[stage].url };
    scripts[stage] = source.replace('JSON.parse(__ENV.AUDIT_BENCH_CONFIG)', () => JSON.stringify(config));
    const check = JSON.parse(await mcp.tool('validate_script', { script: scripts[stage] }));
    assert.equal(check.valid, true, check.stderr);
    validation[stage] = { valid: check.valid, exitCode: check.exit_code, summary: check.summary };
  }
  const rounds = [];
  for (const stage of stages) {
    console.log('Measuring ' + stage + ' (' + (rounds.length + 1) + '/' + stages.length + ')');
    const { pool } = phases[stage];
    const plans = { filtered: await measurePlan(pool, filter), latest: await measurePlan(pool, { limit: '20' }) };
    const output = JSON.parse(await mcp.tool('run_script', { script: scripts[stage] }));
    assert.equal(output.success, true, output.stderr);
    const line = output.stdout.split(/\r?\n/).find(s => s.startsWith('AUDIT_RESULT='));
    assert.ok(line, 'Missing k6 metrics');
    const api = JSON.parse(line.slice('AUDIT_RESULT='.length));
    assert.equal(api.filtered.count, 240);
    assert.equal(api.latest.count, 240);
    assert.equal(api.checks.rate, 1);
    assert.equal(api.failures.rate, 0);
    rounds.push({ stage, api, plans });
  }
  const { rows: [settings] } = await phases.before.pool.query(`
    SELECT current_setting('server_version') AS postgres, current_setting('shared_buffers') AS shared_buffers,
           current_setting('work_mem') AS work_mem, current_setting('block_size') AS block_size`);
  const report = { measuredAt: new Date().toISOString(), environment: { os: os.type() + ' ' + os.release(),
    arch: os.arch(), cpu: os.cpus()[0].model, logicalCpuCount: os.cpus().length, memoryBytes: os.totalmem(),
    node: process.version, k6: info.k6_version, ...settings },
    data, filter, cases, index: phases.after.index, validation, rounds };
  await writeFile(evidence, JSON.stringify(report, null, 2) + '\n');
  console.log('Saved .local/audit-search-results.json');
} finally {
  mcp.close();
  await Promise.all(Object.values(apps).map(app => app.close()));
}
