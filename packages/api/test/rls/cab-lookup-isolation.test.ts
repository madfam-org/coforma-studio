import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';

import { RecordNotFoundException } from '../../src/lib/errors';
import { LoggerService } from '../../src/lib/logger/logger.service';
import { PrismaService } from '../../src/lib/prisma/prisma.service';
import { CABService } from '../../src/modules/cab/cab.service';
import { adminPrisma, appRoleUrl } from '../setup';

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}

describe('CAB lookup with transaction-local tenant context', () => {
  let pooledPrisma: PrismaService;
  let cabs: CABService;

  beforeAll(async () => {
    const logger = new LoggerService();
    vi.stubEnv('DATABASE_URL', appRoleUrl(process.env.DATABASE_URL ?? '', 2));
    try {
      pooledPrisma = new PrismaService(logger);
      await pooledPrisma.$connect();
    } finally {
      vi.unstubAllEnvs();
    }
    cabs = new CABService(pooledPrisma, logger);
  });

  afterAll(async () => {
    await pooledPrisma?.$disconnect();
  });

  it('isolates interleaved CAB lookups and releases context on commit and rollback', async () => {
    const setSessionContext = vi.spyOn(pooledPrisma, 'setTenantContext');
    const clearSessionContext = vi.spyOn(pooledPrisma, 'clearTenantContext');
    const [tenantA, tenantB] = await Promise.all([
      adminPrisma.tenant.create({
        data: { name: 'Tenant A', slug: 'tenant-a' },
      }),
      adminPrisma.tenant.create({
        data: { name: 'Tenant B', slug: 'tenant-b' },
      }),
    ]);
    const [cabA, cabB] = await Promise.all([
      adminPrisma.cAB.create({
        data: { tenantId: tenantA.id, name: 'CAB A', slug: 'cab-a' },
      }),
      adminPrisma.cAB.create({
        data: { tenantId: tenantB.id, name: 'CAB B', slug: 'cab-b' },
      }),
    ]);

    expect(await pooledPrisma.cAB.count()).toBe(0);
    await expect(cabs.findById(tenantA.id, cabA.id)).resolves.toMatchObject({
      id: cabA.id,
      tenantId: tenantA.id,
      _count: { members: 0, sessions: 0, feedbackItems: 0 },
    });

    const firstStarted = gate();
    const releaseFirst = gate();
    const rollback = new Error('fixture rollback');
    const first = pooledPrisma
      .withTenantContext(tenantA.id, async (transaction) => {
        const visibleCabs = () =>
          transaction.cAB.findMany({ select: { id: true } });

        expect(await visibleCabs()).toEqual([{ id: cabA.id }]);
        firstStarted.open();
        await releaseFirst.wait;
        expect(await visibleCabs()).toEqual([{ id: cabA.id }]);
        throw rollback;
      })
      .catch((error: unknown) => error);

    try {
      // Only the other connection is available while this transaction is open.
      await Promise.race([
        firstStarted.wait,
        first.then((error) => {
          throw error;
        }),
      ]);
      await expect(cabs.findById(tenantB.id, cabB.id)).resolves.toMatchObject({
        id: cabB.id,
        tenantId: tenantB.id,
      });
      await expect(cabs.findById(tenantB.id, cabA.id)).rejects.toBeInstanceOf(
        RecordNotFoundException
      );
      expect(await pooledPrisma.cAB.count()).toBe(0);
    } finally {
      releaseFirst.open();
      expect(await first).toBe(rollback);
    }

    const bothChecked = gate();
    let checked = 0;
    const inspectConnection = () =>
      pooledPrisma.$transaction(async (transaction) => {
        const [state] = await transaction.$queryRaw<
          Array<{ pid: number; tenant: string | null }>
        >`
          SELECT pg_backend_pid() AS pid,
                 NULLIF(current_setting('app.tenant_id', true), '') AS tenant
        `;
        checked += 1;
        if (checked === 2) bothChecked.open();
        await bothChecked.wait;
        return state;
      });

    const [firstConnection, secondConnection] = await Promise.all([
      inspectConnection(),
      inspectConnection(),
    ]);
    expect(firstConnection.pid).not.toBe(secondConnection.pid);
    expect(firstConnection.tenant).toBeNull();
    expect(secondConnection.tenant).toBeNull();
    expect(setSessionContext).not.toHaveBeenCalled();
    expect(clearSessionContext).not.toHaveBeenCalled();
  });
});
