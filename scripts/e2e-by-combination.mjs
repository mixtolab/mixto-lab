// Runs all the end-to-end walks once for each cache adapter (F1 portability
// criterion, task 21, ADR 0124) and says how long each run takes.
//
//   node scripts/e2e-by-combination.mjs --lista
//   node scripts/e2e-by-combination.mjs --comando="$HOME/.mixto/e2e-con-turno.sh"
//   node scripts/e2e-by-combination.mjs --solo=redis
//
// A run of the walks brings up the installations in server mode and, with the tests' S3
// service, also those in serverless mode: each combination of the criterion (mode × adapter) is
// one of those runs with a different adapter. The valid ones are those the configuration allows
// (`packages/core/src/config.ts`): in serverless the cache cannot be in memory.
//
// The adapter reaches the installations through `FLOWS_CACHE_DRIVER` (and the Redis address through
// `FLOWS_REDIS_URL`, which comes from `TEST_REDIS_URL`). Who reads those variables is `apps/web/e2e/env.ts`
// (since task 21, ADR 0132); its test is in `e2e-by-combination.test.mjs`. With
// `--solo=memory`, the serverless installations stay on Postgres (memory is not valid there): that
// run measures the server cell. If `env.ts` stopped reading the variable, the runs with an
// adapter other than Postgres would change nothing and would give a green that says nothing: this script
// does not run them and says so, with code 3.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";

export const DRIVERS = ["postgres", "memory", "redis"];

/** What `env.ts` has to do with the variables (it already does; it is printed if it stops doing it). */
export const ENV_TS_CHANGE = [
  "In appEnvironment (apps/web/e2e/env.ts), in both branches:",
  "  CACHE_DRIVER: whatever FLOWS_CACHE_DRIVER says (memory, postgres or redis; postgres if there is none);",
  "  in the serverless branch, memory is not valid: there it stays on postgres;",
  "  with redis: REDIS_URL: process.env.FLOWS_REDIS_URL (a database of the walks' own).",
].join("\n");

/**
 * What can be run. `envTs` is the text of `e2e/env.ts`, `env` the process's variables.
 * Returns one entry per adapter: `{ driver, run, reason }`.
 */
export function plan({ envTs, env, only }) {
  const wanted = only ?? DRIVERS;
  const readsDriver = envTs.includes("FLOWS_CACHE_DRIVER");
  return wanted.map((driver) => {
    if (!DRIVERS.includes(driver)) return { driver, run: false, reason: "unknown adapter" };
    if (!env.TEST_S3_ENDPOINT)
      return {
        driver,
        run: false,
        reason:
          "the tests' S3 service is missing (TEST_S3_*): without it there is no serverless mode",
      };
    if (driver === "redis" && !env.TEST_REDIS_URL)
      return {
        driver,
        run: false,
        reason: "TEST_REDIS_URL is missing (the tests' Redis service)",
      };
    if (driver !== "postgres" && !readsDriver)
      return {
        driver,
        run: false,
        reason:
          "apps/web/e2e/env.ts does not read FLOWS_CACHE_DRIVER yet (without it the runs would change nothing)",
      };
    return { driver, run: true, reason: "" };
  });
}

function main(argv) {
  const only = argv
    .find((a) => a.startsWith("--solo="))
    ?.slice(7)
    .split(",");
  const root = fileURLToPath(new URL("..", import.meta.url));
  const envTs = readFileSync(`${root}/apps/web/e2e/env.ts`, "utf8");
  const items = plan({ envTs, env: process.env, only });
  if (argv.includes("--lista")) {
    for (const { driver, run, reason } of items)
      console.log(`${driver.padEnd(9)} ${run ? "can be run" : `BLOCKED: ${reason}`}`);
    return items.every((i) => i.run) ? 0 : 3;
  }
  const blocked = items.filter((i) => !i.run);
  if (blocked.length > 0) {
    for (const { driver, reason } of blocked) console.error(`${driver}: not run. ${reason}`);
    if (blocked.some((b) => b.reason.includes("env.ts"))) console.error(`\n${ENV_TS_CHANGE}`);
    return 3;
  }
  const command = (
    argv.find((a) => a.startsWith("--comando="))?.slice(10) ?? "pnpm --filter @mixto/web test:e2e"
  ).split(" ");
  const summary = [];
  for (const { driver } of items) {
    const started = Date.now();
    const result = spawnSync(command[0], command.slice(1), {
      cwd: root,
      stdio: "inherit",
      env: {
        ...process.env,
        FLOWS_CACHE_DRIVER: driver,
        ...(driver === "redis" ? { FLOWS_REDIS_URL: process.env.TEST_REDIS_URL } : {}),
      },
    });
    summary.push({
      driver,
      ok: result.status === 0,
      seconds: Math.round((Date.now() - started) / 1000),
    });
  }
  console.log("\n| Cache adapter | Result | Takes |\n| --- | --- | --- |");
  for (const { driver, ok, seconds } of summary)
    console.log(`| ${driver} | ${ok ? "green" : "RED"} | ${seconds} s |`);
  return summary.every((s) => s.ok) ? 0 : 1;
}

if (calledDirectly(import.meta.url)) process.exit(main(process.argv.slice(2)));
