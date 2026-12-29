/**
 * The providers the connector knows how to read. Adding one is writing its adapter
 * (`FileProvider`), noting it here and adding its fields and its option to the manifest.
 */
import { type FieldValues, SourceError } from "@mixto/connectors";
import type { FileProvider } from "../provider";
import { driveProvider } from "./drive";
import { LINK_ID, linkProvider } from "./link";
import { s3Provider } from "./s3";

export const PROVIDERS: readonly FileProvider[] = [linkProvider, s3Provider(), driveProvider];

/** The default provider: that of the connections that do not say which. */
export const DEFAULT_PROVIDER_ID = LINK_ID;

/** The adapter the connection chose, among `providers`. One that is not known is `configuration`. */
export function providerOf(
  config: FieldValues,
  providers: readonly FileProvider[] = PROVIDERS,
): FileProvider {
  const id = typeof config.provider === "string" ? config.provider : DEFAULT_PROVIDER_ID;
  const found = providers.find((provider) => provider.id === id);
  if (found === undefined) {
    // What was written in the field is never repeated.
    throw new SourceError("configuration", "The provider is not one this connector reads");
  }
  return found;
}
