import { BadRequestException } from '@nestjs/common';

export function fields(value: unknown, allowed: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !allowed.includes(key))) {
    throw new BadRequestException('요청 항목을 확인해 주세요.');
  }
  return value as Record<string, unknown>;
}

export function textValue(value: unknown, min: number, max: number): string {
  if (typeof value !== 'string' || value.includes('\0')) throw new BadRequestException('문자열을 입력해 주세요.');
  const result = value.trim();
  if (result.length < min || result.length > max) throw new BadRequestException('입력 길이를 확인해 주세요.');
  return result;
}

export function positiveId(value: unknown): string {
  const max = '9223372036854775807';
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value) ||
      (value.length === max.length && value > max)) {
    throw new BadRequestException('올바른 번호를 입력해 주세요.');
  }
  return value;
}

export function pageOptions(cursor: unknown, limit: unknown) {
  const size = limit === undefined ? 20 : Number(positiveId(limit));
  if (size > 100) throw new BadRequestException('한 페이지에 최대 100건까지 조회할 수 있습니다.');
  return { before: cursor === undefined ? null : positiveId(cursor), size };
}

export function page<T extends { id: string }>(rows: T[], size: number) {
  const items = rows.slice(0, size);
  return { items, nextCursor: rows.length > size ? items[items.length - 1].id : null };
}
