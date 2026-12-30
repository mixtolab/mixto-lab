/**
 * Test helpers of the file connector. Only for tests: nothing from here is installed in a real app.
 */
// The builders of test CSV files and Excel workbooks live in `source-kit`: other connectors use
// them too, and the app takes them from here.
export * from "@mixto/source-kit/testing/csv-text";
export * from "@mixto/source-kit/testing/workbook";
export * from "./harness";
