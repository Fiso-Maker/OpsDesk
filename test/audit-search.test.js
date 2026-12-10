const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const http = require('supertest');
const { createApp } = require('../dist/api/app');

let app, db, server, auditor, approver, requester;
let firstActor, secondActor, requestOwner;
const requestIds = [];
const events = {};
const day = '2000-02-29';

async function session(username) {
  const agent = http.agent(server);
  await agent.post('/api/auth/login').send({ username, password: 'OpsDesk-demo1!' }).expect(200);
  return agent;
}

// New actors isolate pagination even when the same test database is reused.
async function fixtureActor() {
  const row = await db.query(`
    INSERT INTO app_users(username,display_name,role,password_salt,password_hash)
    VALUES ($1,'검색 검증 담당자','APPROVER','fixture','fixture') RETURNING id`, [randomUUID()]);
  return row.rows[0].id;
}

async function event(actorId, action, time) {
  const owner = action === 'CREATED' ? actorId : requestOwner;
  const inserted = await db.query(`
    INSERT INTO requests(requester_id,title,description,status,created_at,decider_id,decided_at,reason)
    VALUES ($1,'검색용 합성 요청','기간 경계 테스트',$2,$3,$4,$5,$6) RETURNING id`,
    [owner, action === 'CREATED' ? 'PENDING' : action,
      time, action === 'CREATED' ? null : actorId, action === 'CREATED' ? null : time,
      action === 'REJECTED' ? '합성 반려 사유' : null]);
  const id = inserted.rows[0].id;
  requestIds.push(id);
  if (action !== 'CREATED') {
    await db.query("INSERT INTO audit_logs(request_id,actor_id,action,created_at) VALUES($1,$2,'CREATED',$3)",
      [id, owner, time]);
  }
  const log = await db.query(`
    INSERT INTO audit_logs(request_id,actor_id,action,created_at) VALUES($1,$2,$3,$4) RETURNING id`,
    [id, actorId, action, time]);
  return log.rows[0].id;
}

beforeAll(async () => {
  const url = process.env.DATABASE_URL;
  if (!url || new URL(url).pathname !== '/opsdesk_test') throw new Error('Use the opsdesk_test database.');
  app = await createApp();
  db = new Pool({ connectionString: url });
  server = app.getHttpServer();
  [requester, approver, auditor] = await Promise.all(['requester','approver','auditor'].map(session));
  requestOwner = (await requester.get('/api/auth/me').expect(200)).body.id;
  firstActor = await fixtureActor();
  secondActor = await fixtureActor();
  events.before = await event(firstActor, 'APPROVED', '2000-02-28T14:59:59.999999Z');
  events.start = await event(firstActor, 'APPROVED', '2000-02-28T15:00:00Z');
  events.created = await event(firstActor, 'CREATED', '2000-02-29T01:00:00Z');
  events.rejected = await event(firstActor, 'REJECTED', '2000-02-29T05:00:00Z');
  events.other = await event(secondActor, 'APPROVED', '2000-02-29T06:00:00Z');
  events.end = await event(firstActor, 'APPROVED', '2000-02-29T14:59:59.999999Z');
  events.after = await event(firstActor, 'APPROVED', '2000-02-29T15:00:00Z');
});

afterAll(async () => {
  try {
    if (db) {
      await db.query('DELETE FROM audit_logs WHERE request_id = ANY($1::bigint[])', [requestIds]);
      await db.query('DELETE FROM requests WHERE id = ANY($1::bigint[])', [requestIds]);
      await db.query('DELETE FROM app_users WHERE id = ANY($1::bigint[])', [[firstActor,secondActor]]);
    }
  } finally {
    try { await app?.close(); } finally { await db?.end(); }
  }
});

const search = (agent, filters) => agent.get('/api/audit').query(filters).expect(200).then(r => r.body);
const ids = result => result.items.map(item => item.id);

test('combined search includes both ends of a Korean calendar day and keeps cursor ordering', async () => {
  const filters = { actorId: firstActor, from: day, to: day, result: 'APPROVED', limit: 1 };
  const first = await search(auditor, filters);
  expect(ids(first)).toEqual([events.end]);
  expect(first.nextCursor).toBe(events.end);
  const next = await search(auditor, { ...filters, cursor: first.nextCursor });
  expect(ids(next)).toEqual([events.start]);
  expect(next.nextCursor).toBeNull();
});

test('actor-only and one-sided date searches retain registration events', async () => {
  const actorId = firstActor;
  expect(ids(await search(approver, { actorId }))).toEqual([
    events.after, events.end, events.rejected, events.created, events.start, events.before]);
  expect(ids(await search(auditor, { actorId, from: '2000-03-01' }))).toEqual([events.after]);
  expect(ids(await search(auditor, { actorId, to: '2000-02-28' }))).toEqual([events.before]);
});

test('decision filter also works without an actor and empty combinations terminate', async () => {
  const page = await search(auditor, { from: day, to: day, result: 'REJECTED', limit: 100 });
  expect(ids(page)).toContain(events.rejected);
  expect(page.items.every(item => item.action === 'REJECTED')).toBe(true);
  expect(await search(auditor, { actorId: secondActor, result: 'REJECTED' })).toEqual({ items: [], nextCursor: null });
});

test('actor options require audit access and expose only option fields', async () => {
  for (const path of ['/api/audit?result=APPROVED', '/api/audit/actors']) {
    await http(server).get(path).expect(401);
    await requester.get(path).expect(403);
  }
  for (const agent of [approver, auditor]) {
    const { body } = await agent.get('/api/audit/actors').expect(200);
    expect(body.items).toContainEqual({ id: firstActor, displayName: '검색 검증 담당자' });
    expect(body.items).toContainEqual({ id: secondActor, displayName: '검색 검증 담당자' });
    expect(body.items.every(item => Object.keys(item).sort().join(',') === 'displayName,id')).toBe(true);
  }
});

test('invalid dates, reversed ranges, duplicated values and invalid decisions receive 400', async () => {
  for (const query of [
    { from: '2001-02-29' }, { to: '2026-04-31' }, { from: '2026-2-03' },
    { from: '2026-12-03', to: '2026-12-02' }, { actorId: '0' },
    { actorId: '9223372036854775808' }, { result: 'CREATED' }, { result: ['REJECTED', 'APPROVED'] },
  ]) {
    await auditor.get('/api/audit').query(query).expect(400);
  }
});
