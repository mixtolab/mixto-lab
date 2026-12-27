/**
 * Los topes por persona y los del almacén de lectura (tarea 24 de F1, ADR 0114), tal como los usa la
 * app. Las variables se declaran y se validan en `config.ts`, con las demás: un valor raro (0,
 * negativo, una letra) detiene el arranque con la variable y el motivo, nunca se cambia por otro en
 * silencio. Aquí se derivan los valores que dependen de otra variable.
 *
 * Un tope por persona o por espacio mayor que el total no es un error: manda el menor, porque una
 * conexión puede bajar su propio tope.
 */
import type { AppConfig } from "./config";

export interface ConcurrencyLimits {
  maxPerPerson: number;
  queuePerPerson: number;
  jobsPerPerson: number;
  /** Conexiones de lectura del almacén por instancia. */
  materializationPoolMax: number;
  /** Conexiones de lectura del almacén que puede tener un espacio. */
  materializationPoolMaxPerSpace: number;
}

/** El tope por espacio cuando no se pidió uno: la mitad del total hacia arriba, mínimo uno. */
export function defaultPoolMaxPerSpace(poolMax: number): number {
  return Math.max(1, Math.ceil(poolMax / 2));
}

/**
 * Los topes de una configuración ya validada. El del almacén, sin valor, es el del pool de la base
 * (`DATABASE_POOL_MAX`); el de un espacio, sin valor, la mitad del anterior.
 */
export function concurrencyLimitsOf(
  config: Pick<
    AppConfig,
    | "DATABASE_POOL_MAX"
    | "QUERY_MAX_PER_PERSON"
    | "QUERY_QUEUE_PER_PERSON"
    | "QUERY_JOBS_PER_PERSON"
    | "MATERIALIZATION_POOL_MAX"
    | "MATERIALIZATION_POOL_MAX_PER_SPACE"
  >,
): ConcurrencyLimits {
  const poolMax = config.MATERIALIZATION_POOL_MAX ?? config.DATABASE_POOL_MAX;
  return {
    maxPerPerson: config.QUERY_MAX_PER_PERSON,
    queuePerPerson: config.QUERY_QUEUE_PER_PERSON,
    jobsPerPerson: config.QUERY_JOBS_PER_PERSON,
    materializationPoolMax: poolMax,
    // Un tope por espacio mayor que el total no es un error: manda el menor.
    materializationPoolMaxPerSpace: Math.min(
      poolMax,
      config.MATERIALIZATION_POOL_MAX_PER_SPACE ?? defaultPoolMaxPerSpace(poolMax),
    ),
  };
}
