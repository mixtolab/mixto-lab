/**
 * El límite de las pruebas de conexión (ADR 0125) y de los cambios de destino o secreto
 * (ADR 0244): cada uno es un intento nuevo contra una fuente. Probar una conexión abre la red hacia una
 * fuente: sin tope, una persona puede sondear puertos con borradores, adivinar la clave de una
 * base con otro secreto, o llenar `audit_log` con `connection.tested`.
 *
 * Se cuenta DESPUÉS de comprobar que quien pide administra el espacio (quien no puede recibe 403
 * y no gasta cupo de nadie) y ANTES de leer la conexión, abrir sus secretos o llamar a la fuente.
 * Un rechazo no deja fila en `audit_log` ni cambia la fecha de la última prueba: nada se probó.
 * Queda en el registro de seguridad (ADR 0122), con su propio tope.
 *
 * Las llaves y los topes están en `./auth/rate-limit` y `./auth/policy`.
 */
import { type Actor, AppError, type Logger } from "@mixto/core";
import type { Database } from "@mixto/db";
import type { ConnectionTestLimits } from "./auth/policy";
import { admit, createRules, draftTestRules, savedTestRules } from "./auth/rate-limit";
import type { RequestInfo, SecurityLog } from "./auth/security-log";

export interface ConnectionTestGuard {
  /** Cuenta una prueba de una conexión guardada. Lanza `rate_limited` si no cabe. */
  admitSaved(actor: Actor, target: { workspaceId: string; connectionId: string }): Promise<void>;
  /** Cuenta una prueba de datos que no se guardan. Lanza `rate_limited` si no cabe. */
  admitDraft(actor: Actor, target: { workspaceId: string; connectionId?: string }): Promise<void>;
  /**
   * Cuenta una conexión nueva que lleva datos de destino o secretos (ADR 0244): abrirla
   * después llega a la fuente con lo que se escribió.
   */
  admitCreate(actor: Actor, target: { workspaceId: string }): Promise<void>;
  /** Cuenta un cambio del destino o de los secretos de una conexión guardada (ADR 0244). */
  admitChange(actor: Actor, target: { workspaceId: string; connectionId: string }): Promise<void>;
}

export interface ConnectionTestGuardOptions {
  db: Database;
  logger: Logger;
  /** Topes por ventana. Obligatorios: olvidarlos sería quedar sin límite. */
  limits: ConnectionTestLimits;
  securityLog: SecurityLog;
  /** De qué petición viene, para el registro. */
  request?: RequestInfo;
  now?: () => Date;
}

export function createConnectionTestGuard(
  options: ConnectionTestGuardOptions,
): ConnectionTestGuard {
  const { db, logger, limits, securityLog } = options;
  const request = options.request ?? {};
  const config = { db, logger, ...(options.now ? { now: options.now } : {}) };

  async function check(
    scope: "connection_test" | "connection_draft" | "connection_write",
    rules: Parameters<typeof admit>[1],
    who: { userId: string; workspaceId: string; connectionId?: string | undefined },
  ): Promise<void> {
    const admission = await admit(config, rules);
    if (admission.ok) return;
    securityLog.rateLimited(
      {
        scope,
        by: admission.by,
        until: admission.until,
        subject: admission.subject,
        userId: who.userId,
        workspaceId: who.workspaceId,
        connectionId: who.connectionId,
      },
      request,
    );
    // A quien pide no se le dice qué llave se agotó: si fue la de todos, no se entera de quién
    // más prueba.
    throw new AppError("rate_limited", "Too many connection tests", {
      details: {
        reason: scope === "connection_write" ? "connection_change_limit" : "connection_test_limit",
        retryAfterSeconds: admission.retryAfterSeconds,
      },
    });
  }

  return {
    // Se toma campo por campo: quien llama puede pasar el borrador entero, con su configuración
    // y sus secretos, y de ahí solo interesan los números.
    admitSaved: (actor, target) =>
      check(
        "connection_test",
        savedTestRules(limits, { userId: actor.userId, connectionId: target.connectionId }),
        {
          userId: actor.userId,
          workspaceId: target.workspaceId,
          connectionId: target.connectionId,
        },
      ),
    admitDraft: (actor, target) =>
      check(
        "connection_draft",
        draftTestRules(limits, { userId: actor.userId, workspaceId: target.workspaceId }),
        {
          userId: actor.userId,
          workspaceId: target.workspaceId,
          // Lo escribió quien pide y nadie lo comprobó todavía: el registro lo anota solo si tiene
          // forma de identificador (`SecurityLog.rateLimited`).
          connectionId: target.connectionId,
        },
      ),
    admitCreate: (actor, target) =>
      check("connection_write", createRules(limits, { userId: actor.userId }), {
        userId: actor.userId,
        workspaceId: target.workspaceId,
      }),
    admitChange: (actor, target) =>
      check(
        "connection_write",
        savedTestRules(limits, { userId: actor.userId, connectionId: target.connectionId }),
        {
          userId: actor.userId,
          workspaceId: target.workspaceId,
          connectionId: target.connectionId,
        },
      ),
  };
}
