import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { Roles } from './auth';
import { Database } from './database';
import { page, pageOptions, positiveId } from './input';

type AuditFilters = {
  actorId?: unknown;
  result?: unknown;
  from?: unknown;
  to?: unknown;
  cursor?: unknown;
  limit?: unknown;
};

function calendarDate(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string' && /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(value + 'T00:00:00Z');
    if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value) return value;
  }
  throw new BadRequestException('날짜는 YYYY-MM-DD 형식의 유효한 날짜여야 합니다.');
}

export function buildAuditQuery(filters: AuditFilters) {
  const { before, size } = pageOptions(filters.cursor, filters.limit);
  const from = calendarDate(filters.from);
  const to = calendarDate(filters.to);
  if (from && to && from > to) throw new BadRequestException('시작일은 종료일보다 늦을 수 없습니다.');
  const conditions: string[] = [];
  const values: (string | number)[] = [];
  const bind = (value: string | number) => {
    values.push(value);
    return '$' + values.length;
  };
  if (filters.actorId !== undefined) {
    conditions.push('a.actor_id = ' + bind(positiveId(filters.actorId)));
  }
  if (filters.result !== undefined) {
    if (filters.result !== 'APPROVED' && filters.result !== 'REJECTED') {
      throw new BadRequestException('승인 또는 반려 결과를 선택해 주세요.');
    }
    conditions.push('a.action = ' + bind(filters.result));
  }
  // Bind Korean midnight explicitly. A half-open interval includes the entire end date, at DB precision.
  if (from) conditions.push('a.created_at >= ' + bind(from + 'T00:00:00+09:00') + '::timestamptz');
  if (to) conditions.push('a.created_at < ' + bind(to + 'T00:00:00+09:00') + "::timestamptz + interval '24 hours'");
  if (before) conditions.push('a.id < ' + bind(before));
  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  const text = `
    SELECT a.id, a.request_id AS "requestId", a.action, u.display_name AS "actorName", a.created_at AS "createdAt"
      FROM audit_logs a JOIN app_users u ON u.id = a.actor_id
      ${where}
     ORDER BY a.id DESC LIMIT ${bind(size + 1)}`;
  return { text, values, size };
}

@Controller('audit') @Roles('APPROVER', 'AUDITOR')
export class AuditController {
  constructor(private readonly db: Database) {}

  @Get()
  async list(@Query() filters: AuditFilters) {
    const { text, values, size } = buildAuditQuery(filters);
    return page((await this.db.pool.query(text, values)).rows, size);
  }

  @Get('actors')
  async actors() {
    const { rows } = await this.db.pool.query(`
      SELECT id, display_name AS "displayName" FROM app_users
       WHERE role IN ('REQUESTER', 'APPROVER') ORDER BY display_name, id`);
    return { items: rows };
  }
}
