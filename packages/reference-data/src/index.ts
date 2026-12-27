/**
 * Los datos de referencia: una empresa de retail inventada, generada con semilla fija y cargable
 * en las familias de conectores (ADR 0152).
 */
export {
  API_BASE_PATH,
  type ApiService,
  type ApiServiceOptions,
  createApiService,
  DEFAULT_API_MAX_ROWS,
  DEFAULT_API_TABLES,
  listen,
} from "./api-service";
export { type Config, resolveConfig, SCHEMA_VERSION, SIZES, type Size } from "./config";
export { parseConfigDocument } from "./config-document";
export { csvLine, writeCsv } from "./csv-sink";
export { type FolderOptions, MANIFEST_FILE } from "./folder";
export {
  generate,
  MANIFEST_VERSION,
  type Manifest,
  parseManifest,
  type Sink,
  type TableSummary,
} from "./generate";
export { BASE_CURRENCY } from "./international";
export {
  type CurrencyMeasures,
  InternationalTally,
  type InternationalTotals,
  type MonthMeasures,
  type SourceRecord,
} from "./international-totals";
export { jsonLine, warehouseSchema, writeJson } from "./json-sink";
export { loadIntoPostgres, MANIFEST_TABLE, type PostgresLoadOptions } from "./postgres-sink";
export {
  type Column,
  type ColumnType,
  type Row,
  TABLE_NAMES,
  TABLES,
  type Table,
  type TableName,
  type Value,
} from "./schema";
export type { ClockChange, ClockRule } from "./time";
export type { SalesMeasures, Totals } from "./totals";
export { MAX_SHEET_ROWS, writeXlsx } from "./xlsx-sink";
