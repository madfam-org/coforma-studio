import { describe, expect, it } from 'vitest';

import { RecordNotFoundException } from '../../src/lib/errors';
import { LoggerService } from '../../src/lib/logger/logger.service';
import type { PrismaService } from '../../src/lib/prisma/prisma.service';
import { CABService } from '../../src/modules/cab/cab.service';
import { adminPrisma, prisma } from '../setup';

describe('CAB deletion tenant isolation', () => {
  it('deletes an owned CAB once while preserving foreign CABs and their sessions', async () => {
    const tenants = await Promise.all(
      ['tenant-a', 'tenant-b'].map((slug) =>
        adminPrisma.tenant.create({ data: { name: slug, slug } })
      )
    );
    const [ownedCab, foreignCab] = await Promise.all(
      tenants.map((tenant) =>
        adminPrisma.cAB.create({
          data: {
            tenantId: tenant.id,
            name: 'Fixture CAB',
            slug: 'fixture-cab',
          },
        })
      )
    );
    const [ownedSession, foreignSession] = await Promise.all(
      [ownedCab, foreignCab].map((cab) =>
        adminPrisma.session.create({
          data: {
            cabId: cab.id,
            tenantId: cab.tenantId,
            title: 'Fixture session',
            scheduledAt: new Date(),
          },
        })
      )
    );

    const logger = new LoggerService();
    // The two fixture clients share PrismaService's generated model delegates
    // and transaction API. Only their database roles differ.
    const restricted = new CABService(prisma as PrismaService, logger);
    const fixtureOwner = new CABService(adminPrisma as PrismaService, logger);

    expect(await prisma.cAB.count()).toBe(0);
    await expect(
      restricted.delete(ownedCab.tenantId, foreignCab.id)
    ).rejects.toBeInstanceOf(RecordNotFoundException);
    await expect(
      fixtureOwner.delete(ownedCab.tenantId, foreignCab.id)
    ).rejects.toBeInstanceOf(RecordNotFoundException);

    const results = await Promise.allSettled([
      restricted.delete(ownedCab.tenantId, ownedCab.id),
      restricted.delete(ownedCab.tenantId, ownedCab.id),
    ]);
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(
      1
    );
    expect(results.filter(({ status }) => status === 'rejected')).toEqual([
      { status: 'rejected', reason: expect.any(RecordNotFoundException) },
    ]);

    expect(
      await adminPrisma.cAB.findUnique({ where: { id: ownedCab.id } })
    ).toBeNull();
    expect(
      await adminPrisma.session.findUnique({ where: { id: ownedSession.id } })
    ).toBeNull();
    expect(
      await adminPrisma.cAB.findUnique({ where: { id: foreignCab.id } })
    ).not.toBeNull();
    expect(
      await adminPrisma.session.findUnique({ where: { id: foreignSession.id } })
    ).not.toBeNull();
    expect(await prisma.cAB.count()).toBe(0);
  });
});
