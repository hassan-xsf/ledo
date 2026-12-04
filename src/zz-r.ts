import "@/lib/load-env";
import postgres from "postgres";
const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
const since = process.argv[2];
const rows = await sql`select job, status, started_at, left(coalesce(message, error, ''), 160) as msg from job_runs where started_at > ${since} order by started_at`;
for (const r of rows) console.log(`${r.started_at.toISOString().slice(11, 19)} ${r.job} ${r.status} ${r.msg}`);
await sql.end();
