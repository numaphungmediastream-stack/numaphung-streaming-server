"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const client_1 = require("@prisma/client");
const prisma = new client_1.PrismaClient();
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
//# sourceMappingURL=print_logs.js.map