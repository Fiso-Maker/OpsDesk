import 'reflect-metadata';
import { Controller, Get, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { resolve } from 'node:path';
import { AuthController, Public, SessionGuard } from './auth';
import { Database } from './database';
import { AuditController } from './audit';
import { RequestsController } from './requests';

@Controller()
class HealthController {
  constructor(private readonly db: Database) {}

  @Get('health') @Public()
  async health() {
    await this.db.pool.query('SELECT 1');
    return { status: 'ok' };
  }
}

@Module({
  controllers: [HealthController, AuthController, RequestsController, AuditController],
  providers: [Database, { provide: APP_GUARD, useClass: SessionGuard }],
})
class AppModule {}

export async function createApp() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { abortOnError: false });
  app.disable('x-powered-by');
  app.setGlobalPrefix('api');
  app.use('/api', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  if (process.env.WEB_DIST) app.useStaticAssets(resolve(process.env.WEB_DIST));
  try {
    await app.init();
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}
