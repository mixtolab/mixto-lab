/**
 * Estado de la instalación para `/api/health`. Lo leen la revisión de salud de la imagen, quien
 * opera la instalación y el guion de restauración; un intermediario también puede usarlo para
 * dejar de mandar peticiones a una instancia que no puede atender. Es público: no dice
 * versiones, nombres, cantidades ni nada de los espacios.
 *
 * - `database`: la base responde.
 * - `masterKey`: la llave de la instalación abre lo que guardó (ver `readKeyCheck`). `missing`
 *   es una instalación nueva antes de la primera llamada al punto de entrada de tareas.
 * - `heartbeat`: cuándo terminó bien el último latido. Si se queda atrás, el programador no
 *   está llamando.
 *
 * La instancia no puede atender (503) si la base no responde o si la llave no corresponde a lo
 * guardado: en ese caso es mejor no atender que guardar secretos con una llave equivocada.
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

/** Una llave que abrió una vez sigue abriendo mientras viva el proceso: no se vuelve a mirar. */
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
