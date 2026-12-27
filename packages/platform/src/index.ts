/**
 * Adaptadores de la instalación: caché, archivos, correo y tareas programadas. Cada adaptador tiene
 * su contrato y su suite de conformidad (`@mixto/platform/testing`); sumar un servicio nuevo es
 * escribir la implementación y pasar esa suite.
 */
export * from "./cache/deadline";
export * from "./cache/memory";
export * from "./cache/postgres";
export * from "./cache/redis";
export * from "./cache/types";
export * from "./factory";
export * from "./files/disk";
export * from "./files/s3";
export * from "./files/types";
export * from "./jobs/builtin";
export * from "./jobs/query-run-prune";
export * from "./jobs/runner";
export * from "./jobs/schedule";
export * from "./mail/smtp";
export * from "./mail/types";
export * from "./materialization/names";
export {
  CONNECTION_SCHEMA_PREFIX,
  createPostgresMaterializationStore,
  LEGACY_SCHEMA_PATTERN,
  LOAD_SCHEMA,
  materializationRoleSecret,
  POSTGRES_STORE_CAPABILITIES,
  POSTGRES_STORE_DIALECT,
  type PostgresMaterializationStore,
  type PostgresMaterializationStoreOptions,
  READER_ROLE_PREFIX,
  SAVED_SCHEMA_PREFIX,
  STORE_SCHEMA_PREFIX,
  type StorePlace,
} from "./materialization/postgres";
export { isStoreMissingTable } from "./materialization/postgres-errors";
export * from "./materialization/service";
export * from "./materialization/types";
export * from "./result-cache/result-cache";
export * from "./secrets/key-check";
export * from "./secrets/reseal";
