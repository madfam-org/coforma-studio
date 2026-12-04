import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import type { Prisma } from '@prisma/client';

import { LoggerService } from '../logger/logger.service';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(private readonly logger: LoggerService) {
    super({
      log: process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error'],
    });
  }

  async onModuleInit() {
    await this.$connect();
    this.logger.log('Database connected', 'PrismaService');
  }

  async onModuleDestroy() {
    await this.$disconnect();
    this.logger.log('Database disconnected', 'PrismaService');
  }

  async withTenantContext<T>(
    tenantId: string,
    operation: (transaction: Prisma.TransactionClient) => Promise<T>
  ): Promise<T> {
    if (!tenantId) {
      throw new TypeError('Tenant context is required');
    }

    return this.$transaction(async (transaction) => {
      // The bound setting and the operation share one connection. PostgreSQL
      // restores the previous setting when the transaction commits or rolls back.
      await transaction.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return operation(transaction);
    });
  }

  /**
   * Set Row-Level Security context on the current database session.
   * Use withTenantContext for operations that must stay on one pooled connection.
   */
  async setTenantContext(tenantId: string): Promise<void> {
    // Postgres does not accept bind parameters in SET, so the obvious
    // `SET app.tenant_id = ${tenantId}` compiles to `SET app.tenant_id = $1`
    // and fails with 42601 (syntax error at or near "$1") on EVERY call —
    // i.e. RLS context was never actually established. set_config() is the
    // parameterizable equivalent; the value stays bound, so it is still
    // injection-safe. `false` keeps this session-scoped, matching the
    // original SET semantics.
    await this.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, false)`;
  }

  /**
   * Clear tenant context
   */
  async clearTenantContext(): Promise<void> {
    await this.$executeRaw`RESET app.tenant_id`;
  }
}
