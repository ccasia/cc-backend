/**
 * One-off cleanup: remove mock SourcedCreator fixtures after switching the
 * Sourcing Tool to live Meta data. Mock rows are identified by the fixture
 * igCreatorId prefix '17841400000' (see metaCreatorMarketplaceMock.ts).
 * Shortlist entries and message logs cascade via onDelete: Cascade.
 *
 * Run: docker exec cc-backend npx tsx src/scripts/cleanupMockSourcedCreators.ts
 */
import { prisma } from '../prisma/prisma';

async function main() {
  const mocks = await prisma.sourcedCreator.findMany({
    where: { igCreatorId: { startsWith: '17841400000' } },
    select: { username: true },
  });
  console.log('mock rows found:', mocks.map((m) => m.username).join(', ') || 'none');

  const deleted = await prisma.sourcedCreator.deleteMany({
    where: { igCreatorId: { startsWith: '17841400000' } },
  });
  console.log('deleted:', deleted.count);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect())
  .catch(() => {});
