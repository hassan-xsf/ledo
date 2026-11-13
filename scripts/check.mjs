// npm run check: typecheck + every src/**/*.check.ts self-check. scripts/deploy.sh runs it before restarting anything.
import { execSync } from "node:child_process";
import { readdirSync } from "node:fs";

const run = (cmd) => execSync(cmd, { stdio: "inherit" });
run("npx tsc --noEmit");
for (const file of readdirSync("src", { recursive: true }).map(String).filter((f) => f.endsWith(".check.ts")).sort()) {
  run(`npx tsx "src/${file}"`);
}
console.log("all checks passed");
