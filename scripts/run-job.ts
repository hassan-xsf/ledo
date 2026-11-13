import "@/lib/load-env";
import { db, pgLocks } from "@/db";
import { closeBrowser } from "@/lib/outreach/form";
import { runJob, type RunJobOutcome } from "@/lib/pipeline/run-job";
import { JOB_NAMES, type JobName, type JobOptions } from "@/lib/types";

/**
 * Run one job (or all, in pipeline order) from the command line and print the
 * outcome as JSON.
 *
 *   npm run job -- scrape --lead 12 --limit 5
 *   npm run job -- discover --campaign 1
 *   npm run job -- all
 */

const USAGE = `Usage: npm run job -- <job|all> [--limit N] [--lead ID] [--campaign ID]
Jobs: ${JOB_NAMES.join(", ")}`;

const FLAGS: Record<string, keyof JobOptions> = {
  "--limit": "limit",
  "--lead": "leadId",
  "--lead-id": "leadId",
  "--campaign": "campaignId",
  "--campaign-id": "campaignId",
};

function fail(message: string): never {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(2);
}

function parseArgs(argv: string[]): { jobs: JobName[]; opts: JobOptions } {
  let target: string | undefined;
  const opts: JobOptions = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [flag, inline] = arg.split("=", 2);
    const key = FLAGS[flag];
    if (key) {
      const value = inline ?? argv[++i];
      const n = Number(value);
      if (!Number.isInteger(n) || n <= 0) fail(`${flag} needs a positive integer, got "${value ?? ""}"`);
      opts[key] = n;
    } else if (arg.startsWith("-")) {
      fail(`Unknown flag ${arg}`);
    } else if (target) {
      fail(`Unexpected argument "${arg}"`);
    } else {
      target = arg;
    }
  }
  if (!target) fail("Missing job name");
  if (target === "all") return { jobs: [...JOB_NAMES], opts };
  if (!(JOB_NAMES as readonly string[]).includes(target)) fail(`Unknown job "${target}"`);
  return { jobs: [target as JobName], opts };
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return 0;
  }
  const { jobs, opts } = parseArgs(argv);

  const results: (RunJobOutcome & { job: JobName })[] = [];
  for (const job of jobs) results.push({ job, ...(await runJob(job, "manual", opts)) });
  console.log(JSON.stringify(jobs.length === 1 ? results[0] : results, null, 2));
  return results.some((r) => r.status === "error") ? 1 : 0;
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? (err.stack ?? err.message) : err);
    return 1;
  })
  .then(async (code) => {
    await closeBrowser().catch(() => undefined);
    await Promise.all([db.$client.end({ timeout: 5 }), pgLocks.end({ timeout: 5 })]).catch(() => undefined);
    process.exit(code);
  });
