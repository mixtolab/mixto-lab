/**
 * Contrato del conector: lo que cumple cualquier fuente de datos para conectarse al producto.
 * El detalle de cada parte está en su archivo y la decisión, en el ADR 0022.
 */
export * from "./address-format";
export * from "./bytes";
export * from "./column-sql";
export * from "./connector";
export * from "./cursor";
export * from "./errors";
export * from "./fields";
export * from "./formula-postgres";
export * from "./limits";
export * from "./manifest";
export * from "./redaction";
export * from "./registry";
export * from "./settings";
export * from "./text";
export * from "./uploads";
export * from "./values";

/** Nombre del paquete, usado por la prueba de humo. */
export const PACKAGE_NAME = "@mixto/connectors";
