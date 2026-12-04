import { Module } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { LoggerService } from '../../../lib/logger/logger.service';
import { PrismaService } from '../../../lib/prisma/prisma.service';
import { HealthController } from '../health.controller';

const queryDatabase = vi.fn();

@Module({
  controllers: [HealthController],
  providers: [
    { provide: PrismaService, useValue: { $queryRaw: queryDatabase } },
    { provide: LoggerService, useValue: { error: vi.fn() } },
  ],
})
class HealthTestModule {}

describe('API health probes', () => {
  let app: INestApplication;
  let apiUrl: string;

  beforeAll(async () => {
    // Vitest's TypeScript transform omits the Nest constructor metadata.
    Reflect.defineMetadata(
      'design:paramtypes',
      [PrismaService, LoggerService],
      HealthController
    );
    app = await NestFactory.create(HealthTestModule, { logger: false });
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    apiUrl = await app.getUrl();
  });

  beforeEach(() => {
    queryDatabase.mockReset();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('reports readiness when the database responds', async () => {
    queryDatabase.mockResolvedValue([{ '?column?': 1 }]);

    const response = await fetch(`${apiUrl}/api/health`);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: 'ok',
      service: 'coforma-studio',
      services: { database: 'ok' },
    });
    expect(queryDatabase).toHaveBeenCalledOnce();
  });

  it('returns 503 without exposing database error details', async () => {
    queryDatabase.mockRejectedValue(new Error('private fixture detail'));

    const response = await fetch(`${apiUrl}/api/health`);
    const body = await response.text();

    expect(response.status).toBe(503);
    expect(JSON.parse(body)).toMatchObject({
      status: 'error',
      services: { database: 'error' },
    });
    expect(body).not.toContain('private fixture detail');
  });

  it('serves the liveness probe without querying the database', async () => {
    const response = await fetch(`${apiUrl}/api/health/live`);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: 'ok',
      service: 'coforma-studio',
    });
    expect(queryDatabase).not.toHaveBeenCalled();
  });
});
