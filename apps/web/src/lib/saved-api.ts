/**
 * La forma de lo que entran y devuelven las rutas de un dataset guardado (F4 tarea 3, ADR 0269).
 * Lo usan el servidor (para validar) y el editor (para saber qué recibe), así que no importa nada
 * del servidor.
 */
import { SAVED_DATASET_FALLBACKS } from "@mixto/core";
import { z } from "zod";

const count = z.number().int().min(0);
/** Un entero desde 1. Hasta dónde llega lo dice la instalación (`ceilings`) o nadie. */
const positive = z.number().int().min(1);

export const savedSettingsInput = z.strictObject({
  /** Guardado, o en vivo. */
  enabled: z.boolean(),
  /** Lo más que puede tener la copia. `null`: el tope de la instalación. */
  maxRows: positive.nullable(),
  maxBytes: positive.nullable(),
  /** Cada cuánto se espera que esté al día. `null`: no se declara. */
  expectedSeconds: positive.nullable(),
  /** Qué pasa si no hay una copia que valga: se consulta la fuente, o se dice que no está. */
  fallback: z.enum(SAVED_DATASET_FALLBACKS),
});
export type SavedSettingsDto = z.output<typeof savedSettingsInput>;

export const savedDatasetDto = z.strictObject({
  settings: savedSettingsInput,
  /** Lo que la instalación deja guardar: por dataset, y todas las copias del espacio juntas. */
  ceilings: z.strictObject({ maxRows: count, maxBytes: count, workspaceBytes: count }),
  /** `null`: hay copias con filas que quien pide no recibe, y este número las contaría. */
  workspaceBytesUsed: count.nullable(),
  /** Si quien pide puede cambiar el modo y refrescar: tiene que ver toda la conexión. */
  mayChange: z.boolean(),
  published: z.boolean(),
  /** Lo que le impide guardarse a la versión publicada. */
  blockers: z.strictObject({ parameters: z.array(z.string()), variables: z.array(z.string()) }),
  copy: z
    .strictObject({
      version: count,
      readAt: z.string(),
      /** `null` los dos: quien pide no recibe todas las filas del dataset, y se dice. */
      rowCount: count.nullable(),
      bytes: count.nullable(),
      sizesWithheld: z.boolean(),
      /** Por qué ya no se lee: se publicó otra versión, o cambió la conexión o el espacio. */
      outdated: z.enum(["version", "source"]).nullable(),
      late: z.boolean(),
      /** Alguna de las copias de las que salió ya tiene una más nueva (ADR 0275). */
      behindSources: z.boolean(),
    })
    .nullable(),
  refreshing: z.strictObject({ startedAt: z.string() }).nullable(),
  /** El último refresco falló, y desde entonces ninguno terminó bien. */
  failure: z
    .strictObject({
      failedAt: z.string(),
      code: z.string(),
      reason: z.string().nullable(),
      errorClass: z.string().nullable(),
      limit: z.string().nullable(),
    })
    .nullable(),
});
export type SavedDatasetDto = z.output<typeof savedDatasetDto>;

export const savedRefreshInput = z.strictObject({
  /** Lo que quien pide aceptó leer, si la conexión pide confirmar (ADR 0090). */
  confirmRead: z.strictObject({ bytesRead: z.number().min(0).nullable() }).optional(),
});
export type SavedRefreshInput = z.output<typeof savedRefreshInput>;

const savedEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("progress"), phase: z.enum(["waiting", "copying"]), rows: count }),
  z.object({ type: z.literal("done"), saved: savedDatasetDto }),
  z.object({
    type: z.literal("error"),
    error: z.object({ code: z.string(), details: z.record(z.string(), z.unknown()).optional() }),
  }),
]);
export type SavedEvent = z.output<typeof savedEvent>;

/** Una línea del avance de un refresco, si tiene la forma que la pantalla espera. */
export function parseSavedEvent(line: string): SavedEvent | null {
  try {
    const parsed = savedEvent.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
