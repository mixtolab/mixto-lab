/**
 * Los proveedores que el conector sabe leer. Sumar uno es escribir su adaptador (`SheetsProvider`),
 * anotarlo aquí y sumar sus campos y su opción al manifiesto.
 */
import { type FieldValues, SourceError } from "@mixto/connectors";
import type { SheetsProvider } from "../provider";
import { GOOGLE_SHEETS_ID, googleSheets } from "./google-sheets";

export const PROVIDERS: readonly SheetsProvider[] = [googleSheets];

/** El proveedor por defecto: el de las conexiones que no dicen cuál. */
export const DEFAULT_PROVIDER_ID = GOOGLE_SHEETS_ID;

/** El adaptador que la conexión eligió. Un proveedor que no se conoce es `configuration`. */
export function providerOf(config: FieldValues): SheetsProvider {
  const id = typeof config.provider === "string" ? config.provider : DEFAULT_PROVIDER_ID;
  const found = PROVIDERS.find((provider) => provider.id === id);
  if (found === undefined) {
    // Nunca se repite lo escrito en el campo.
    throw new SourceError("configuration", "The provider is not one this connector reads");
  }
  return found;
}
