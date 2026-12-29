/**
 * State of the installation for `/api/health`. It is read by the image health check, whoever
 * operates the installation and the restore script; an intermediary can also use it to stop sending
 * requests to an instance that cannot serve. It is public: it says no versions, names, quantities
 * or anything of the workspaces.
 *
 * - `database`: the database responds.
 * - `masterKey`: the installation key opens what it saved (see `readKeyCheck`). `missing` is a new
 *   installation before the first call to the task entry point.
 * - `heartbeat`: when the last heartbeat ended well. If it lags behind, the scheduler is not
 *   calling.
 *
 * The instance cannot serve (503) if the database does not respond or if the key does not
 * correspond to what is saved: in that case it is better not to serve than to save secrets with a
 * wrong key.
 */
import type { Logger, SecretBox } from "@mixto/core";
import { type DatabaseExecutor, job, jobRun } from "@mixto/db";
import { HEARTBEAT, type KeyCheckStatus, readKeyCheck } from "@mixto/platform";
import { and, eq, max, sql } from "drizzle-orm";

export interface HealthReport {
  status: "ok" | "unavailable";
  database: "ok" | "unreachable";
  masterKey: KeyCheckStatus | "unknown";
  heartbeat: { lastSucceededAt: string | null };
}

export interface HealthDeps {
  db: DatabaseExecutor;
  secretBox: SecretBox;
  logger: Logger;
}

/** A key that opened once keeps opening while the process lives: it is not looked at again. */
const confirmedKeys = new WeakSet<SecretBox>();

export async function checkHealth({ db, secretBox, logger }: HealthDeps): Promise<HealthReport> {
  try {
    await db.execute(sql`select 1`);
  } catch (error) {
    logger.error("health.database_unreachable", { error });
    return {
      status: "unavailable",
      database: "unreachable",
      masterKey: "unknown",
      heartbeat: { lastSucceededAt: null },
    };
  }
  let masterKey: KeyCheckStatus = "ok";
  if (!confirmedKeys.has(secretBox)) {
    masterKey = await readKeyCheck(db, secretBox);
    if (masterKey === "ok") confirmedKeys.add(secretBox);
    if (masterKey === "mismatch") logger.error("secrets.key_mismatch");
  }
  const [last] = await db
    .select({ at: max(jobRun.finishedAt) })
    .from(jobRun)
    .innerJoin(job, eq(job.id, jobRun.jobId))
    .where(and(eq(job.kind, HEARTBEAT), eq(jobRun.status, "succeeded")));
  const lastAt = last?.at ?? null;
  return {
    status: masterKey === "mismatch" ? "unavailable" : "ok",
    database: "ok",
    masterKey,
    heartbeat: {
      lastSucceededAt: lastAt === null ? null : new Date(lastAt).toISOString(),
    },
  };
}
