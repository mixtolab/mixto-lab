/**
 * `serviceSuite` para vitest (ADR 0107). La regla y la función viven en `@mixto/connectors/testing/services`
 * (ADR 0119); aquí se reexportan para las pruebas de la plataforma.
 */
export {
  type ServiceSuiteOptions,
  type ServiceSuiteRunner,
  serviceSuite,
} from "@mixto/connectors/testing/services";
