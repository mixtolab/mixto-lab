/**
 * Motor de consultas. El analizador (tarea 8 de F1, ADR 0030): parámetros, bloques opcionales,
 * variables de contexto y el armado de la consulta para la fuente. Y la ejecución (tarea 9,
 * ADR 0031): el filtro de solo lectura, los límites y la normalización del resultado. Y la puerta
 * de acceso a datos (tarea 25, ADR 0032): qué filas y qué columnas recibe quien pide. Y el motor
 * de forma (tarea 6 de F2, ADR 0160): lo que se le hace a un resultado antes de dibujarlo. Y la comparación
 * de período (tarea 7 de F2, ADR 0162). Y lo que
 * se agrupa en la fuente cuando el resultado no cabe (tarea 38 de F2, ADR 0226).
 */
export * from "./access";
export * from "./cache-expiry";
export * from "./compare";
export * from "./compare-dates";
export * from "./compare-rules";
export * from "./compare-variation";
export * from "./compile";
export * from "./context";
export * from "./dates";
export * from "./execute";
export * from "./packed-rows";
export * from "./parameters";
export * from "./pushdown";
export * from "./read-only";
export * from "./result-memory";
export * from "./shape";
export * from "./source-formulas";
export * from "./source-shape";
export * from "./stream";
export * from "./template";

/** Nombre del paquete, usado por la prueba de humo. */
export const PACKAGE_NAME = "@mixto/query";
