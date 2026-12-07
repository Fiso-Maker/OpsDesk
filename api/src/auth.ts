import {
  Body, CanActivate, Controller, createParamDecorator, ExecutionContext, ForbiddenException,
  Get, HttpCode, Injectable, Post, Req, Res, SetMetadata, UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import { Database, passwordDigest } from './database';
import { fields } from './input';

type Role = 'REQUESTER' | 'APPROVER' | 'AUDITOR';
export type User = { id: string; username: string; displayName: string; role: Role };
type SessionRequest = Request & { user: User };
export const Public = () => SetMetadata('opsdesk:public', true);
export const Roles = (...roles: Role[]) => SetMetadata('opsdesk:roles', roles);
export const Actor = createParamDecorator((_data: unknown, ctx: ExecutionContext) =>
  ctx.switchToHttp().getRequest<SessionRequest>().user);

const cookieName = 'opsdesk_session';
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const tokenFrom = (req: Request) => (req.headers.cookie || '').split(';')
  .map(pair => pair.trim()).find(pair => /^opsdesk_session=[a-f0-9]{64}$/.test(pair))?.slice(cookieName.length + 1);
const cookieOptions = () => ({
  httpOnly: true, sameSite: 'strict' as const, secure: process.env.COOKIE_SECURE === 'true', path: '/',
});

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly db: Database, private readonly reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<SessionRequest>();
    if (req.method === 'POST' && req.headers.origin) {
      const expected = process.env.PUBLIC_ORIGIN || req.protocol + '://' + req.get('host');
      if (req.headers.origin !== expected) throw new ForbiddenException('다른 출처의 변경 요청입니다.');
    }
    const scope = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>('opsdesk:public', scope)) return true;
    const token = tokenFrom(req);
    if (!token) throw new UnauthorizedException('로그인이 필요합니다.');
    const found = await this.db.pool.query<User>(`
      SELECT u.id, u.username, u.display_name AS "displayName", u.role
      FROM sessions s JOIN app_users u ON u.id=s.user_id WHERE token_hash=$1 AND expires_at>now()
    `, [hash(token)]);
    const user = found.rows[0];
    if (!user) throw new UnauthorizedException('세션이 만료되었습니다.');
    const roles = this.reflector.getAllAndOverride<Role[]>('opsdesk:roles', scope);
    if (roles && !roles.includes(user.role)) throw new ForbiddenException('이 작업에 대한 권한이 없습니다.');
    req.user = user;
    return true;
  }
}

@Controller('auth')
export class AuthController {
  constructor(private readonly db: Database) {}

  @Post('login') @Public() @HttpCode(200)
  async login(@Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const { username, password } = fields(body, ['username', 'password']);
    if (typeof username !== 'string' || !/^[a-zA-Z0-9_]{1,64}$/.test(username) ||
        typeof password !== 'string' || password.length < 1 || password.length > 256) {
      throw new UnauthorizedException('계정 또는 비밀번호를 확인해 주세요.');
    }
    const found = await this.db.pool.query<User & { password_salt: string; password_hash: string }>(
      'SELECT id,username,role,display_name AS "displayName",password_salt,password_hash FROM app_users WHERE username=$1',
      [username],
    );
    const row = found.rows[0];
    const computed = await passwordDigest(password, row?.password_salt ?? 'opsdesk-demo-fallback');
    if (!row || !timingSafeEqual(computed, Buffer.from(row.password_hash, 'hex'))) {
      throw new UnauthorizedException('계정 또는 비밀번호를 확인해 주세요.');
    }
    const token = randomBytes(32).toString('hex');
    await this.db.transaction(async client => {
      await client.query('DELETE FROM sessions WHERE expires_at <= now()');
      await client.query("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES ($1,$2,now()+interval '8 hours')",
        [hash(token), row.id]);
    });
    res.cookie(cookieName, token, { ...cookieOptions(), maxAge: 8 * 60 * 60 * 1000 });
    return { id: row.id, username: row.username, displayName: row.displayName, role: row.role };
  }

  @Get('me')
  me(@Actor() user: User) { return user; }

  @Post('logout') @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.db.pool.query('DELETE FROM sessions WHERE token_hash=$1', [hash(tokenFrom(req)!)]);
    res.clearCookie(cookieName, cookieOptions());
  }
}
