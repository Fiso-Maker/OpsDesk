const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const http = require('supertest');
const { createApp } = require('../dist/api/app');

jest.setTimeout(25_000);

const password = 'OpsDesk-demo1!';
let app;
let db;
let server;
let requester;
let approver;
let secondApprover;
let auditor;

async function login(username) {
  const client = http.agent(server);
  const response = await client.post('/api/auth/login').send({ username, password }).expect(200);
  const cookie = response.headers['set-cookie'].find(value => value.startsWith('opsdesk_session='));
  const token = cookie.split(';', 1)[0].slice('opsdesk_session='.length);
  return { client, user: response.body, digest: createHash('sha256').update(token).digest('hex') };
}

function newRequest(account) {
  return account.client.post('/api/requests').send({
    title: `운영 점검 ${randomUUID()}`,
    description: '합성 정산 자료의 검토 일정을 변경합니다.',
  }).expect(201).then(response => response.body);
}

function decide(account, id, decision, reason = '데모 운영 기준 검토 완료') {
  return account.client.post(`/api/requests/${id}/decision`).send({ decision, reason });
}

async function history(id) {
  const result = await db.query(
    'SELECT actor_id, action FROM audit_logs WHERE request_id = $1 ORDER BY id', [id],
  );
  return result.rows;
}

async function storedRequest(id) {
  const result = await db.query(
    'SELECT status, decider_id, reason, decided_at FROM requests WHERE id = $1', [id],
  );
  return result.rows[0];
}

beforeAll(async () => {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString || new URL(connectionString).pathname !== '/opsdesk_test') {
    throw new Error('통합 테스트는 opsdesk_test 전용 데이터베이스에서 실행하세요.');
  }
  db = new Pool({ connectionString });
  const identity = await db.query('SELECT current_database() AS name');
  if (identity.rows[0].name !== 'opsdesk_test') throw new Error('테스트 DB 이름을 확인하세요.');
  app = await createApp();
  server = app.getHttpServer();
  [requester, approver, secondApprover, auditor] = await Promise.all(
    ['requester', 'approver', 'approver2', 'auditor'].map(login),
  );
});

afterAll(async () => {
  try { await app?.close(); } finally { await db?.end(); }
});

test('anonymous reads and invalid credentials are rejected', async () => {
  await http(server).get('/api/requests').expect(401);
  await http(server).get('/api/audit').expect(401);
  await http(server).post('/api/auth/login').send({ username: 'requester', password: 'wrong' }).expect(401);
});

test('a signed-in demo user has the expected identity and logout ends the session', async () => {
  const account = await login('requester');
  expect(account.user).toMatchObject({ username: 'requester', role: 'REQUESTER' });
  const me = await account.client.get('/api/auth/me').expect(200);
  expect(me.body).toMatchObject(account.user);
  await account.client.post('/api/auth/logout').expect(204);
  await account.client.get('/api/auth/me').expect(401);
  const sessions = await db.query('SELECT 1 FROM sessions WHERE token_hash = $1', [account.digest]);
  expect(sessions.rows).toHaveLength(0);
});

test('an expired server-side session cannot read a protected resource', async () => {
  const account = await login('auditor');
  const expired = await db.query(
    "UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE token_hash = $1", [account.digest],
  );
  expect(expired.rowCount).toBe(1);
  await account.client.get('/api/audit').expect(401);
});

test('creation stores the authenticated requester and creation event', async () => {
  const item = await newRequest(requester);
  expect(item).toMatchObject({ id: expect.stringMatching(/^\d+$/), requesterId: requester.user.id, status: 'PENDING' });
  const detail = await requester.client.get(`/api/requests/${item.id}`).expect(200);
  expect(detail.body.title).toBe(item.title);
  expect(await history(item.id)).toEqual([{ actor_id: requester.user.id, action: 'CREATED' }]);
});

test('request list and detail enforce owner scope for requesters', async () => {
  const own = await newRequest(requester);
  const other = await newRequest(approver);
  const listing = await requester.client.get('/api/requests?limit=100').expect(200);
  expect(listing.body.items.map(item => item.id)).toContain(own.id);
  expect(listing.body.items.every(item => item.requesterId === requester.user.id)).toBe(true);
  await requester.client.get(`/api/requests/${other.id}`).expect(404);
  await auditor.client.get(`/api/requests/${other.id}`).expect(200);
});

test('requester and auditor cannot decide; auditor cannot create; requester cannot read audit', async () => {
  const item = await newRequest(requester);
  await decide(requester, item.id, 'APPROVED').expect(403);
  await decide(auditor, item.id, 'APPROVED').expect(403);
  await auditor.client.post('/api/requests').send({ title: '권한 점검', description: '합성 데이터' }).expect(403);
  await requester.client.get('/api/audit').expect(403);
  expect((await storedRequest(item.id)).status).toBe('PENDING');
  expect(await history(item.id)).toHaveLength(1);
});

test.each(['APPROVED', 'REJECTED'])('approver cannot decide their own request (%s)', async action => {
  const own = await newRequest(approver);
  await decide(approver, own.id, action).expect(403);
  expect((await storedRequest(own.id)).status).toBe('PENDING');
  expect(await history(own.id)).toHaveLength(1);
});

test('rejection persists a reason and a terminal decision cannot change', async () => {
  const item = await newRequest(requester);
  await decide(approver, item.id, 'REJECTED', '   ').expect(400);
  const reason = '합성 요청의 담당자 확인 필요';
  await decide(approver, item.id, 'REJECTED', reason).expect(200);
  await decide(secondApprover, item.id, 'APPROVED').expect(409);
  expect(await storedRequest(item.id)).toEqual({
    status: 'REJECTED', decider_id: approver.user.id, reason, decided_at: expect.any(Date),
  });
  expect(await history(item.id)).toEqual([
    { actor_id: requester.user.id, action: 'CREATED' },
    { actor_id: approver.user.id, action: 'REJECTED' },
  ]);
});

// Count the actual DB waiters rather than relying on HTTP requests starting at the same time.
async function waitForWriters(lockHolderPid, expectedCount) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    // PostgreSQL may queue the second writer behind the first, not the test connection.
    const { rows } = await db.query(`
      WITH RECURSIVE waiters(pid) AS (
        SELECT $1::int
        UNION
        SELECT a.pid FROM pg_stat_activity a JOIN waiters w
          ON w.pid = ANY(pg_blocking_pids(a.pid))
        WHERE a.datname = current_database()
      )
      SELECT count(*)::int AS n FROM waiters WHERE pid <> $1`, [lockHolderPid]);
    if (rows[0].n >= expectedCount) return;
    await delay(25);
  }
  throw new Error(`결정 요청 ${expectedCount}건이 DB 잠금을 기다리는 상태를 확인할 수 없습니다.`);
}

test.each(['APPROVED', 'REJECTED'])('overlapping APPROVED and %s produce one decision and one audit entry', async secondAction => {
  const item = await newRequest(requester);
  const locker = await db.connect();
  const actions = ['APPROVED', secondAction];
  const accounts = [approver, secondApprover];
  let responses;
  let waiting;
  try {
    await locker.query('BEGIN');
    const lock = await locker.query('SELECT pg_backend_pid() AS pid FROM requests WHERE id = $1 FOR UPDATE', [item.id]);
    waiting = Promise.allSettled(accounts.map((account, i) =>
      decide(account, item.id, actions[i], `검토 ${i + 1}`).then(result => result),
    ));
    await waitForWriters(lock.rows[0].pid, 2);
  } finally {
    try { await locker.query('ROLLBACK'); } finally { locker.release(); }
    if (waiting) responses = await waiting;
  }
  const results = responses.map(response => {
    if (response.status === 'rejected') throw response.reason;
    return response.value;
  });
  expect(results.map(result => result.status).sort()).toEqual([200, 409]);
  const winner = results.findIndex(result => result.status === 200);
  expect(await storedRequest(item.id)).toMatchObject({
    status: actions[winner], decider_id: accounts[winner].user.id, reason: `검토 ${winner + 1}`,
  });
  expect(await history(item.id)).toEqual([
    { actor_id: requester.user.id, action: 'CREATED' },
    { actor_id: accounts[winner].user.id, action: actions[winner] },
  ]);
});

test('a decision audit entry must not predate the recorded decision', async () => {
  const item = await newRequest(requester);
  const locker = await db.connect();
  let pending;
  let committed = false;
  try {
    await locker.query('BEGIN');
    // Commit a new row version with unchanged business data. PostgreSQL then rechecks
    // the blocked UPDATE against that version after release, even on a coarse clock.
    const lock = await locker.query(
      'UPDATE requests SET title = title WHERE id = $1 RETURNING pg_backend_pid() AS pid', [item.id],
    );
    pending = Promise.allSettled([decide(approver, item.id, 'APPROVED').expect(200)]);
    await waitForWriters(lock.rows[0].pid, 1);
    await delay(30);
    await locker.query('COMMIT');
    committed = true;
  } finally {
    try {
      if (!committed) await locker.query('ROLLBACK');
    } finally {
      locker.release();
    }
    if (pending) {
      const [decision] = await pending;
      if (decision.status === 'rejected') throw decision.reason;
    }
  }
  // Compare in SQL so millisecond rounding in the JS Date parser cannot hide a reversed timestamp.
  const auditTime = await db.query(`
    SELECT a.created_at::text AS "auditAt", r.decided_at::text AS "decisionAt",
           a.created_at >= r.decided_at AS "loggedAfterDecision"
      FROM audit_logs a JOIN requests r ON r.id = a.request_id
     WHERE r.id = $1 AND a.action = r.status`, [item.id]);
  expect(auditTime.rows).toHaveLength(1);
  const { auditAt, decisionAt, loggedAfterDecision } = auditTime.rows[0];
  if (!loggedAfterDecision) {
    throw new Error(`감사 시각 ${auditAt}이 결정 시각 ${decisionAt}보다 앞섭니다.`);
  }
});

test('a failed audit insert rolls back the decision; retry commits both changes', async () => {
  const item = await newRequest(requester);
  const name = 'opsdesk_test_' + randomUUID().replaceAll('-', '');
  const id = BigInt(item.id).toString();
  await db.query(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'Synthetic audit insertion failure'; END; $$`);
  try {
    await db.query(`CREATE TRIGGER ${name} BEFORE INSERT ON audit_logs
      FOR EACH ROW WHEN (NEW.request_id = ${id} AND NEW.action = 'APPROVED')
      EXECUTE FUNCTION ${name}()`);
    await decide(approver, item.id, 'APPROVED').expect(500);
    expect(await storedRequest(item.id)).toEqual({ status: 'PENDING', decider_id: null, decided_at: null, reason: null });
    expect(await history(item.id)).toEqual([{ actor_id: requester.user.id, action: 'CREATED' }]);
  } finally {
    await db.query(`DROP TRIGGER IF EXISTS ${name} ON audit_logs`);
    await db.query(`DROP FUNCTION ${name}()`);
  }
  await decide(approver, item.id, 'APPROVED').expect(200);
  expect((await storedRequest(item.id)).status).toBe('APPROVED');
  expect(await history(item.id)).toEqual([
    { actor_id: requester.user.id, action: 'CREATED' },
    { actor_id: approver.user.id, action: 'APPROVED' },
  ]);
});

test.each(['/api/requests', '/api/audit'])('%s cursor retains order after an intervening insert', async path => {
  const before = await newRequest(requester);
  const latest = await newRequest(requester);
  const page = await auditor.client.get(path).query({ limit: 1 }).expect(200);
  const itemRequestId = item => path === '/api/audit' ? item.requestId : item.id;
  expect(page.body.items).toHaveLength(1);
  expect(itemRequestId(page.body.items[0])).toBe(latest.id);
  expect(page.body.nextCursor).toEqual(expect.any(String));
  await newRequest(requester);
  const next = await auditor.client.get(path).query({ limit: 1, cursor: page.body.nextCursor }).expect(200);
  expect(next.body.items).toHaveLength(1);
  expect(itemRequestId(next.body.items[0])).toBe(before.id);
});

test('invalid page sizes and out-of-range IDs receive a client error', async () => {
  for (const path of ['/api/audit', '/api/requests']) {
    for (const query of [{ limit: 0 }, { limit: 101 }, { cursor: 'invalid' }, { cursor: '9223372036854775808' }]) {
      await auditor.client.get(path).query(query).expect(400);
    }
  }
  await auditor.client.get('/api/requests/9223372036854775808').expect(400);
});

test('request text that PostgreSQL cannot store receives a validation error', async () => {
  const title = `합성 요청 ${randomUUID()}`;
  await requester.client.post('/api/requests').send({
    title, description: '한 줄\u0000다음 줄',
  }).expect(400);
  const stored = await db.query('SELECT count(*)::int AS n FROM requests WHERE title = $1', [title]);
  expect(stored.rows[0].n).toBe(0);
});
