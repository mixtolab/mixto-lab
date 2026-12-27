/**
 * Ayudas de prueba del conector de archivos. Solo para pruebas: nada de aquí se instala en una
 * app de verdad.
 */
// Los armadores de archivos CSV y de libros de Excel de prueba viven en `source-kit`: los usan
// también otros conectores, y la app los toma de aquí.
export * from "@mixto/source-kit/testing/csv-text";
export * from "@mixto/source-kit/testing/workbook";
export * from "./harness";
