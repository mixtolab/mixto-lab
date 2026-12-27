/**
 * Los servicios reales que las pruebas exigen (ADR 0107). La regla vive en
 * `@mixto/connectors/testing/services-env`, que no importa vitest ni Playwright, para que también la
 * usen los conectores sin depender de este paquete (ADR 0119). Aquí se reexporta, porque las
 * pruebas de la plataforma y los recorridos la importan desde `@mixto/platform/testing/services`.
 */
export * from "@mixto/connectors/testing/services-env";
