/**
 * Los proveedores que el conector sabe leer. Sumar uno es escribir su adaptador (`FileProvider`),
 * anotarlo aquí y sumar sus campos y su opción al manifiesto.
 */
import { type FieldValues, SourceError } from "@mixto/connectors";
import type { FileProvider } from "../provider";
import { driveProvider } from "./drive";
import { LINK_ID, linkProvider } from "./link";
import { s3Provider } from "./s3";

export const PROVIDERS: readonly FileProvider[] = [linkProvider, s3Provider(), driveProvider];

/** El proveedor por defecto: el de las conexiones que no dicen cuál. */
export const DEFAULT_PROVIDER_ID = LINK_ID;

/** El adaptador que la conexión eligió, entre `providers`. Uno que no se conoce es `configuration`. */
export function providerOf(
  config: FieldValues,
  providers: readonly FileProvider[] = PROVIDERS,
): FileProvider {
  const id = typeof config.provider === "string" ? config.provider : DEFAULT_PROVIDER_ID;
  const found = providers.find((provider) => provider.id === id);
  if (found === undefined) {
    // Nunca se repite lo escrito en el campo.
    throw new SourceError("configuration", "The provider is not one this connector reads");
  }
  return found;
}
