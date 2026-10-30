import "@/lib/load-env";
import { count } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, settings } from "@/db/schema";
import { DEFAULT_SETTINGS } from "@/lib/settings";

/**
 * Idempotent seed: a sample campaign (only when there are no campaigns yet)
 * and a row for every default setting that is missing. Never overwrites.
 *
 *   npm run db:seed
 */

async function seedCampaign(): Promise<string> {
  const [{ n }] = await db.select({ n: count() }).from(campaigns);
  if (n > 0) return `campaigns: ${n} already exist, skipped sample`;
  const [created] = await db
    .insert(campaigns)
    .values({ name: "Landscaping — Austin, TX", niche: "landscaping", location: "Austin, TX" })
    .returning({ id: campaigns.id });
  return `campaigns: created "Landscaping — Austin, TX" (#${created.id})`;
}

async function seedSettings(): Promise<string> {
  const rows = Object.entries(DEFAULT_SETTINGS).map(([key, value]) => ({ key, value }));
  const inserted = await db
    .insert(settings)
    .values(rows)
    .onConflictDoNothing({ target: settings.key })
    .returning({ key: settings.key });
  return inserted.length
    ? `settings: added ${inserted.map((r) => r.key).join(", ")}`
    : "settings: all keys already present";
}

async function main() {
  console.log(await seedCampaign());
  console.log(await seedSettings());
}

main()
  .then(() => 0)
  .catch((err: unknown) => {
    console.error(err instanceof Error ? (err.stack ?? err.message) : err);
    return 1;
  })
  .then(async (code) => {
    await db.$client.end({ timeout: 5 }).catch(() => undefined);
    process.exit(code);
  });
