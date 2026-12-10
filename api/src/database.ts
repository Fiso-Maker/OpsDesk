import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomBytes, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { Pool, PoolClient } from 'pg';

export const auditSearchIndexSql = 'CREATE INDEX audit_actor_action_time ON audit_logs(actor_id, action, created_at, id)';

const deriveKey = promisify(scrypt);
export async function passwordDigest(password: string, salt: string): Promise<Buffer> {
  return (await deriveKey(password, salt, 64)) as Buffer;
}

@Injectable()
export class Database implements OnModuleInit, OnModuleDestroy {
  readonly pool: Pool;

  constructor() {
    if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to the OpsDesk demo database.');
    this.pool = new Pool({ connectionString: process.env.DATABASE_URL, application_name: 'opsdesk-api' });
  }

  async transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let discardClient = false;
    try {
      await client.query('BEGIN');
      const result = await run(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discardClient = true;
      }
      throw error;
    } finally {
      client.release(discardClient);
    }
  }

  async onModuleInit() {
    await this.transaction(async client => {
      // Serialize first boot across API processes. Seed and migration commit together.
      await client.query('SELECT pg_advisory_xact_lock(473829012)');
      await client.query('CREATE TABLE IF NOT EXISTS opsdesk_migrations (version integer PRIMARY KEY)');
      const applied = await client.query<{ version: number }>('SELECT version FROM opsdesk_migrations');
      const versions = new Set(applied.rows.map(row => row.version));
      if (!versions.has(1)) {
        await createSchemaV1(client);
        await client.query('INSERT INTO opsdesk_migrations(version) VALUES (1)');
      }
      if (!versions.has(2)) {
        await client.query(auditSearchIndexSql);
        await client.query('INSERT INTO opsdesk_migrations(version) VALUES (2)');
      }
    });
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}

export async function createSchemaV1(client: PoolClient) {
  await client.query(`
    CREATE TABLE app_users (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      username text NOT NULL UNIQUE,
      display_name text NOT NULL,
      role text NOT NULL CHECK (role IN ('REQUESTER','APPROVER','AUDITOR')),
      password_salt text NOT NULL,
      password_hash text NOT NULL
    );
    CREATE TABLE sessions (
      token_hash text PRIMARY KEY,
      user_id bigint NOT NULL REFERENCES app_users,
      expires_at timestamptz NOT NULL
    );
    CREATE INDEX sessions_expiry ON sessions(expires_at);
    CREATE TABLE requests (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      requester_id bigint NOT NULL REFERENCES app_users,
      title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
      description text NOT NULL CHECK (length(description) BETWEEN 1 AND 2000),
      status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
      created_at timestamptz NOT NULL DEFAULT now(),
      decider_id bigint REFERENCES app_users,
      decided_at timestamptz,
      reason text CHECK (length(reason) <= 500),
      CHECK ((status = 'PENDING' AND decider_id IS NULL AND decided_at IS NULL AND reason IS NULL)
        OR (status <> 'PENDING' AND decider_id IS NOT NULL AND decided_at IS NOT NULL
            AND decider_id <> requester_id)),
      CHECK (status <> 'REJECTED' OR (reason IS NOT NULL AND length(trim(reason)) > 0))
    );
    CREATE INDEX requests_owner_feed ON requests(requester_id, id DESC);
    CREATE TABLE audit_logs (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      request_id bigint NOT NULL REFERENCES requests,
      actor_id bigint NOT NULL REFERENCES app_users,
      action text NOT NULL CHECK (action IN ('CREATED','APPROVED','REJECTED')),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX audit_one_creation ON audit_logs(request_id) WHERE action = 'CREATED';
    CREATE UNIQUE INDEX audit_one_decision ON audit_logs(request_id) WHERE action IN ('APPROVED','REJECTED');
  `);

  for (const [username, displayName, role] of [
    ['requester', '데모 요청자', 'REQUESTER'],
    ['approver', '데모 승인자 A', 'APPROVER'],
    ['approver2', '데모 승인자 B', 'APPROVER'],
    ['auditor', '데모 감사자', 'AUDITOR'],
  ]) {
    const salt = randomBytes(16).toString('hex');
    const digest = await passwordDigest('OpsDesk-demo1!', salt);
    await client.query(
      'INSERT INTO app_users(username,display_name,role,password_salt,password_hash) VALUES ($1,$2,$3,$4,$5)',
      [username, displayName, role, salt, digest.toString('hex')],
    );
  }
  const examples = [
    ['테스트 환경 조회 권한 신청', '합성 데이터 점검을 위해 테스트 환경의 조회 권한을 요청합니다.'],
    ['월간 운영 리포트 검토', '예시 대시보드 집계 항목에 대한 검토를 요청합니다.'],
    ['데모 알림 문구 변경', '테스트 운영 채널의 안내 문구를 변경하고자 합니다.'],
  ];
  for (const [title, description] of examples) {
    await client.query(`
      WITH new_request AS (
        INSERT INTO requests(requester_id,title,description)
        SELECT id,$1,$2 FROM app_users WHERE username='requester'
        RETURNING id,requester_id
      )
      INSERT INTO audit_logs(request_id,actor_id,action) SELECT id,requester_id,'CREATED' FROM new_request
    `, [title, description]);
  }
}
