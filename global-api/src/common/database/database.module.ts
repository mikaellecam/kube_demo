import { Module, Global } from "@nestjs/common";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { envInt } from "@common/config/env";
import * as schema from "./schema";

export const DATABASE_CONNECTION = "DATABASE_CONNECTION";

export type Database = NodePgDatabase<typeof schema>;

const databaseProvider = {
  provide: DATABASE_CONNECTION,
  useFactory: () => {
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      // Bounded EXPLICITLY, because this instance shares one PostgreSQL server
      // with Authentik, the staging API, the billeterie backend and pgAdmin.
      //
      // On 2026-09-02 that server hit `remaining connection slots are reserved
      // for roles with the SUPERUSER attribute` at 10:19:47 UTC. Authentik
      // answered 500 on its OIDC discovery document from then on (it was alive;
      // its database was not reachable), every sign-in failed, students
      // retried, and the resulting storm exhausted better-auth's per-IP rate
      // limit — which is shared by the whole campus behind NAT. One connection
      // budget took out authentication for everybody.
      //
      // node-postgres defaults `max` to 10 and it was never set here. 10 is a
      // fine number; the problem was that it was implicit, so nobody could add
      // up the budget across services. It is now a declared, tunable share:
      // give staging a smaller one than production.
      max: envInt("DB_POOL_MAX", 10),
      // Default is 0, meaning `pool.connect()` waits FOREVER. That is what
      // turned "the database is full" into "the API is hanging": every request
      // queued indefinitely holding a Node handler instead of failing. Failing
      // fast sheds load and surfaces the real error in the logs.
      connectionTimeoutMillis: envInt("DB_POOL_CONNECT_TIMEOUT_MS", 5_000),
    });
    return drizzle(pool, { schema });
  },
};

@Global()
@Module({
  providers: [databaseProvider],
  exports: [databaseProvider],
})
export class DatabaseModule {}
