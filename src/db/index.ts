import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { env } from "@/lib/env";
import * as schema from "./schema";

// Reuse one pool across Next.js hot reloads in dev.
const globalForDb = globalThis as unknown as { pg?: ReturnType<typeof postgres>; locks?: ReturnType<typeof postgres> };
const client = globalForDb.pg ?? postgres(env.DATABASE_URL, {
  max: 10,
  // A query or an open transaction that hangs errors out instead of holding its connection forever.
  connection: { statement_timeout: 120_000, idle_in_transaction_session_timeout: 120_000 },
});
/**
 * Job locks (runJob) hold a connection for the whole run. They get their own pool so ten jobs starting in the same
 * minute can't take every query connection and then wait forever for one more. One connection per job, plus spare.
 */
const locks = globalForDb.locks ?? postgres(env.DATABASE_URL, { max: 16, idle_timeout: 60 });
if (process.env.NODE_ENV !== "production") Object.assign(globalForDb, { pg: client, locks });

export const db = drizzle(client, { schema });
/** Raw client for advisory locks only (stays on one connection per job run). */
export const pgLocks = locks;
export { schema };
