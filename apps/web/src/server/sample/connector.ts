import type { ConnectorRegistry } from "@mixto/connectors";

/**
 * The connector the sample is uploaded with: one that takes CSV files a person uploads and asks for
 * nothing to connect. `undefined` if none is installed. The app names no connector (ADR 0124).
 */
export function sampleConnectorId(registry: ConnectorRegistry): string | undefined {
  return registry
    .list()
    .find(
      (manifest) =>
        manifest.family !== "sql" &&
        manifest.resource.upload?.extensions.includes("csv") === true &&
        manifest.config.fields.every((field) => field.required !== true),
    )?.id;
}
