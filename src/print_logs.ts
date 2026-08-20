import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();

async function main() {
  const logs = await prisma.log.findMany({
    take: 20,
    orderBy: { timestamp: 'desc' }
  });
  console.log('--- RECENT SYSTEM LOGS ---');
  for (const log of logs) {
    console.log(`[${log.timestamp.toISOString()}] [${log.level}] ${log.message}`);
  }
}

main()
  .catch(console.error)
  .finally(async () => {
    await prisma.$disconnect();
  });
