import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import type { Response } from 'express';

import { LoggerService } from '../../lib/logger/logger.service';
import { PrismaService } from '../../lib/prisma/prisma.service';

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: LoggerService
  ) {}

  @Get()
  async check(@Res({ passthrough: true }) response: Response) {
    const health = this.live();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { ...health, services: { database: 'ok' } };
    } catch {
      this.logger.error(
        'Database health check failed',
        undefined,
        'HealthController'
      );
      response.status(HttpStatus.SERVICE_UNAVAILABLE);
      return { ...health, status: 'error', services: { database: 'error' } };
    }
  }

  @Get('live')
  live() {
    return {
      status: 'ok',
      service: 'coforma-studio',
      version: '0.1.0',
      timestamp: new Date().toISOString(),
    };
  }
}
