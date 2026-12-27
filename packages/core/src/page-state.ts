/**
 * Lo que una persona recuerda de una página (ADR 0178): el último valor que eligió en cada
 * variable marcada con `remember`. Va en `user_page_state`, una fila por persona y página.
 *
 * Es un documento guardado (ADR 0005). El esquema solo dice qué formas tiene un valor: si le sirve
 * a su variable lo decide `parseVariableValue` contra la página publicada al leerlo, porque la
 * página puede haber cambiado desde que se guardó. Un valor que ya no sirve se ignora.
 */
import { z } from "zod";
import { defineDocument } from "./documents";
import {
  comparisonSchema,
  dateDefaultSchema,
  nameSchema,
  rangeDefaultSchema,
} from "./page-document";

/**
 * Un valor recordado: las formas de `PageVariableValue`, con los topes más anchos de la v1 de
 * página (un texto de 1.000, una lista de 100).
 */
const rememberedValueSchema = z.union([
  z.string().max(1000),
  z.number().min(-1e15).max(1e15),
  z.boolean(),
  z.null(),
  z.array(z.union([z.string().max(200), z.number()])).max(100),
  dateDefaultSchema,
  rangeDefaultSchema,
  comparisonSchema,
]);

const pageStateV1Schema = z.strictObject({
  /** Nombre de variable → su último valor elegido. `null` es «nada elegido», y se recuerda. */
  variables: z.record(nameSchema, rememberedValueSchema),
});

export const pageStateDocument = defineDocument({
  kind: "page-state",
  versions: { 1: pageStateV1Schema },
  current: pageStateV1Schema,
  upgrades: {},
});
export type PageState = z.output<typeof pageStateV1Schema>;
