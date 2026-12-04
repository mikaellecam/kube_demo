import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

async function runMigrations() {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    // A migration runner needs ONE connection. It matters that this is small:
    // the deploy runs it while the outgoing container is still holding its own
    // pool, so for a few seconds the environment's real footprint is the sum of
    // both. See the note in database.module.ts.
    max: 2,
    connectionTimeoutMillis: 10_000,
  });
  const db = drizzle(pool);

  await migrate(db, { migrationsFolder: "./drizzle" });
  await pool.end();
}

runMigrations()
  .then(() => {
    console.log("Migrations completed successfully");
    process.exit(0);
  })
  .catch((err) => {
    console.error("Migration failed:", err);
    process.exit(1);
  });
