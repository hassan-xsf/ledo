import "@/lib/load-env";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";

/**
 * Apply drizzle/ migrations:  npm run db:migrate
 * (drizzle-kit's own migrate exits silently against the TLS VPS database, so we use the runtime migrator.)
 */
const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
try {
  await migrate(drizzle(sql), { migrationsFolder: "drizzle" });
  console.log("migrations applied");
} catch (err) {
  console.error(err instanceof Error ? `${err.message}${err.cause instanceof Error ? ` (${err.cause.message})` : ""}` : err);
  process.exitCode = 1;
} finally {
  await sql.end();
}
