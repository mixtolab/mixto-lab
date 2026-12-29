/**
 * The providers the connector knows how to read. Adding one is writing its adapter
 * (`SheetsProvider`), noting it here and adding its fields and its option to the manifest.
 */
import { type FieldValues, SourceError } from "@mixto/connectors";
import type { SheetsProvider } from "../provider";
import { GOOGLE_SHEETS_ID, googleSheets } from "./google-sheets";

export const PROVIDERS: readonly SheetsProvider[] = [googleSheets];

/** The default provider: that of the connections that do not say which. */
export const DEFAULT_PROVIDER_ID = GOOGLE_SHEETS_ID;

/** The adapter the connection chose. A provider that is not known is `configuration`. */
export function providerOf(config: FieldValues): SheetsProvider {
  const id = typeof config.provider === "string" ? config.provider : DEFAULT_PROVIDER_ID;
  const found = PROVIDERS.find((provider) => provider.id === id);
  if (found === undefined) {
    // What was written in the field is never repeated.
    throw new SourceError("configuration", "The provider is not one this connector reads");
  }
  return found;
}
