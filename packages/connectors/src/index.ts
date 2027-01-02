/**
 * Connector contract: what any data source meets to connect to the product. The detail of each part
 * is in its file and the decision, in ADR 0022.
 */
export * from "./address-format";
export * from "./bytes";
export * from "./column-sql";
export * from "./connector";
export * from "./cursor";
export * from "./encryption-help";
export * from "./errors";
export * from "./fields";
export * from "./formula-postgres";
export * from "./grouping-postgres";
export * from "./limits";
export * from "./manifest";
export * from "./redaction";
export * from "./registry";
export * from "./settings";
export * from "./text";
export * from "./uploads";
export * from "./values";

/** Package name, used by the smoke test. */
export const PACKAGE_NAME = "@mixto/connectors";
