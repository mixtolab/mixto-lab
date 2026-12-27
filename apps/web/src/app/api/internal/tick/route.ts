import { AppError, createLogger, toPublicError } from "@mixto/core";
import { NextResponse } from "next/server";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db";
import { getCache, getFileStore } from "@/server/platform";
import { getQueryJobDeps } from "@/server/query-run-deps";
import { REQUEST_ID_HEADER } from "@/server/request-guard";
import { getSecretBox } from "@/server/secrets";
import { NO_STORE } from "@/server/security-headers";
import { handleTick } from "@/server/tick";

// Cada llamada corre las tareas vencidas: nunca se guarda una respuesta.
export const dynamic = "force-dynamic";

/** Toda salida de esta ruta, buena o mala, va sin copia en ningún intermediario (ADR 0058). */
function reply(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { "cache-control": NO_STORE } });
}

export async function POST(request: Request) {
  const config = getConfig();
  const requestId = request.headers.get(REQUEST_ID_HEADER) ?? undefined;
  const logger = createLogger({ level: config.LOG_LEVEL }).child({ requestId });
  try {
    const outcome = await handleTick(request.headers.get("authorization"), {
      db: getDb(),
      cache: getCache(),
      files: getFileStore(),
      secretBox: getSecretBox(),
      secret: config.TICK_SECRET,
      logger,
      queryJobs: () => getQueryJobDeps(requestId),
      queryRunRetentionDays: config.QUERY_RUN_RETENTION_DAYS,
    });
    if (outcome.status === 401) {
      const error = new AppError("unauthenticated", "Missing or wrong tick secret");
      return reply({ error: toPublicError(error) }, 401);
    }
    return reply(outcome.result);
  } catch (error) {
    logger.error("jobs.tick_failed", { error });
    return reply({ error: toPublicError(error) }, 500);
  }
}
