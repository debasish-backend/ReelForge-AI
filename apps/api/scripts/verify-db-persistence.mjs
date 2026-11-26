import { PrismaClient } from "@prisma/client";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL must point to an isolated test database.");
}

const firstConnection = new PrismaClient();
const created = await firstConnection.project.create({
  data: { name: "phase-01-persistence-check" },
});
await firstConnection.$disconnect();

const restartedConnection = new PrismaClient();
const persisted = await restartedConnection.project.findUnique({ where: { id: created.id } });
if (!persisted || persisted.name !== "phase-01-persistence-check") {
  throw new Error("Project row was not present after reconnecting to SQLite.");
}
await restartedConnection.project.delete({ where: { id: created.id } });
await restartedConnection.$disconnect();
process.stdout.write("SQLite migration and reconnect persistence verified.\n");
