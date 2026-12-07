import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode,
  NotFoundException, Param, Post, Query,
} from '@nestjs/common';
import { Actor, Roles, User } from './auth';
import { Database } from './database';
import { fields, page, pageOptions, positiveId, textValue } from './input';

const requestView = `
  SELECT r.id,r.title,r.description,r.status,r.requester_id AS "requesterId",
         requester.display_name AS "requesterName",r.created_at AS "createdAt",
         r.decided_at AS "decidedAt",decider.display_name AS "deciderName",r.reason
    FROM requests r JOIN app_users requester ON requester.id=r.requester_id
    LEFT JOIN app_users decider ON decider.id=r.decider_id`;
const statuses = ['PENDING', 'APPROVED', 'REJECTED'];
const recordEvent = 'INSERT INTO audit_logs(request_id,actor_id,action) VALUES ($1,$2,$3)';

@Controller('requests')
export class RequestsController {
  constructor(private readonly db: Database) {}

  @Post() @Roles('REQUESTER', 'APPROVER')
  create(@Actor() user: User, @Body() body: unknown) {
    const input = fields(body, ['title', 'description']);
    const title = textValue(input.title, 1, 120);
    const description = textValue(input.description, 1, 2000);
    return this.db.transaction(async client => {
      const created = await client.query('INSERT INTO requests(requester_id,title,description) VALUES ($1,$2,$3) RETURNING id',
        [user.id, title, description]);
      const id = created.rows[0].id;
      await client.query(recordEvent, [id, user.id, 'CREATED']);
      return (await client.query(requestView + ' WHERE r.id=$1', [id])).rows[0];
    });
  }

  @Get()
  async list(@Actor() user: User, @Query('cursor') cursor?: string, @Query('limit') limit?: string,
             @Query('status') status?: string) {
    const { before, size } = pageOptions(cursor, limit);
    if (status !== undefined && !statuses.includes(status)) throw new BadRequestException('잘못된 상태입니다.');
    const owner = user.role === 'REQUESTER' ? user.id : null;
    const result = await this.db.pool.query(requestView + `
      WHERE ($1::bigint IS NULL OR r.id < $1)
        AND ($2::bigint IS NULL OR r.requester_id=$2)
        AND ($3::text IS NULL OR r.status=$3)
      ORDER BY r.id DESC LIMIT $4`, [before, owner, status ?? null, size + 1]);
    return page(result.rows, size);
  }

  @Get(':id')
  async detail(@Actor() user: User, @Param('id') rawId: string) {
    const result = await this.db.pool.query(requestView + `
      WHERE r.id=$1 AND ($2::bigint IS NULL OR r.requester_id=$2)`,
      [positiveId(rawId), user.role === 'REQUESTER' ? user.id : null]);
    if (!result.rowCount) throw new NotFoundException('요청을 찾을 수 없습니다.');
    return result.rows[0];
  }

  @Post(':id/decision') @Roles('APPROVER') @HttpCode(200)
  decide(@Actor() user: User, @Param('id') rawId: string, @Body() body: unknown) {
    const id = positiveId(rawId);
    const { decision, reason: rawReason } = fields(body, ['decision', 'reason']);
    if (decision !== 'APPROVED' && decision !== 'REJECTED') throw new BadRequestException('잘못된 결정입니다.');
    const reason = textValue(rawReason ?? '', decision === 'REJECTED' ? 1 : 0, 500);
    return this.db.transaction(async client => {
      // The UPDATE is the arbitration point. A waiting UPDATE must still satisfy PENDING after the first commit.
      const updated = await client.query(`
        UPDATE requests SET status=$2, decider_id=$3, decided_at=clock_timestamp(), reason=$4
         WHERE id=$1 AND status='PENDING' AND requester_id<>$3 RETURNING id`, [id, decision, user.id, reason || null]);
      if (!updated.rowCount) {
        const current = (await client.query('SELECT requester_id FROM requests WHERE id=$1', [id])).rows[0];
        if (!current) throw new NotFoundException('요청을 찾을 수 없습니다.');
        if (current.requester_id === user.id) throw new ForbiddenException('본인 요청은 처리할 수 없습니다.');
        throw new ConflictException('이미 처리된 요청입니다.');
      }
      // Read the stored decision time in PostgreSQL to retain its full precision.
      await client.query(`
        INSERT INTO audit_logs(request_id,actor_id,action,created_at)
        SELECT id,decider_id,status,decided_at FROM requests WHERE id=$1`, [id]);
      return (await client.query(requestView + ' WHERE r.id=$1', [id])).rows[0];
    });
  }
}

@Controller('audit') @Roles('APPROVER', 'AUDITOR')
export class AuditController {
  constructor(private readonly db: Database) {}

  @Get()
  async list(@Query('cursor') cursor?: string, @Query('limit') limit?: string) {
    const { before, size } = pageOptions(cursor, limit);
    const result = await this.db.pool.query(`
      SELECT a.id,a.request_id AS "requestId",a.action,u.display_name AS "actorName",a.created_at AS "createdAt"
        FROM audit_logs a JOIN app_users u ON u.id=a.actor_id
       WHERE ($1::bigint IS NULL OR a.id < $1) ORDER BY a.id DESC LIMIT $2`, [before, size + 1]);
    return page(result.rows, size);
  }
}
