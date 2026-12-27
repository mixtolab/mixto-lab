/**
 * La forma de lo que entran y devuelven las rutas de la política de caché (tarea 10 de F1, ADR
 * 0041). Lo usan el servidor (para validar) y el editor (para saber qué recibe), así que no
 * importa nada del servidor.
 */
import { CACHE_DURATION_MAX_SECONDS, CACHE_DURATION_MIN_SECONDS } from "@mixto/core";
import { z } from "zod";

/** Lo más que se entrega lo vencido: siete días. */
export const STALE_MAX_SECONDS = 7 * 24 * 60 * 60;

export const cachePolicyDto = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({ kind: z.literal("manual") }),
  z.strictObject({
    kind: z.literal("duration"),
    seconds: z.number().int().min(CACHE_DURATION_MIN_SECONDS).max(CACHE_DURATION_MAX_SECONDS),
  }),
  z.strictObject({
    kind: z.literal("daily_at"),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  }),
]);
export type CachePolicyDto = z.output<typeof cachePolicyDto>;

/** Cambiar la política: `null` quita la propia y vuelve a heredar. */
export const cachePolicyInput = z.strictObject({ policy: cachePolicyDto.nullable() });

export const cacheSettingsDto = z.strictObject({
  /** La propia; `null` si hereda. */
  own: cachePolicyDto.nullable(),
  /** La de la conexión del dataset, si tiene. Solo en la ficha de un dataset. */
  connection: cachePolicyDto.nullable().optional(),
  /** La de la instalación. */
  installation: cachePolicyDto,
  /** La que rige hoy y de dónde sale. */
  effective: z.strictObject({
    policy: cachePolicyDto,
    source: z.enum(["dataset", "connection", "installation"]),
  }),
  /**
   * "Servir y refrescar" (ADR 0111). Solo en la ficha de un dataset. `seconds`: cuánto después de
   * vencido se entrega lo guardado, o `null` si nunca. `available`: la fuente lo permite.
   * `applies`: la política que rige hoy vence por tiempo (con "manual" o "sin caché" no hace nada).
   * `unconfirmedReads`: la conexión tiene umbral de aviso, y los refrescos no piden confirmar.
   */
  stale: z
    .strictObject({
      seconds: z.number().int().min(1).max(STALE_MAX_SECONDS).nullable(),
      available: z.boolean(),
      applies: z.boolean(),
      unconfirmedReads: z.boolean(),
    })
    .optional(),
  /** El precalentado (ADR 0043). Solo en la ficha de un dataset. */
  prewarm: z
    .strictObject({
      enabled: z.boolean(),
      /** Quién lo encendió: el precalentado corre con sus permisos. */
      byUserId: z.string().nullable(),
      /** Si quien lo encendió ya puede hacerlo correr y no le falta ningún valor por defecto. */
      active: z.boolean(),
      /** Los parámetros obligatorios sin valor por defecto de la versión publicada (ADR 0116). */
      blocked: z.array(z.string()),
    })
    .optional(),
});
export type CacheSettingsDto = z.output<typeof cacheSettingsDto>;

/** Las unidades en que se escribe una duración. Se guarda en segundos. */
export const DURATION_UNITS = [
  { unit: "seconds", factor: 1 },
  { unit: "minutes", factor: 60 },
  { unit: "hours", factor: 3600 },
] as const;
export type DurationUnit = (typeof DURATION_UNITS)[number]["unit"];

/** La unidad más grande en que una duración da un entero, para mostrarla ("2 horas", no "7200 s"). */
export function splitDuration(seconds: number): { amount: number; unit: DurationUnit } {
  for (const { unit, factor } of [...DURATION_UNITS].reverse()) {
    if (seconds % factor === 0) return { amount: seconds / factor, unit };
  }
  return { amount: seconds, unit: "seconds" };
}

export function joinDuration(amount: number, unit: DurationUnit): number {
  const found = DURATION_UNITS.find((entry) => entry.unit === unit);
  return amount * (found?.factor ?? 1);
}

/** Encender o apagar "servir y refrescar" de un dataset: `null` lo apaga. */
export const staleInput = z.strictObject({
  seconds: z.number().int().min(1).max(STALE_MAX_SECONDS).nullable(),
});

/** Encender o apagar el precalentado de un dataset. */
export const prewarmInput = z.strictObject({ enabled: z.boolean() });

/** Lo que responde invalidar: hasta dónde y cuándo. */
export const cacheInvalidationDto = z.strictObject({
  scope: z.enum(["all", "connection", "dataset"]),
  invalidatedAt: z.string(),
});
export type CacheInvalidationDto = z.output<typeof cacheInvalidationDto>;
