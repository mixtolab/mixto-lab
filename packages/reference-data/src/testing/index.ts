/**
 * Test helpers for whoever reads the reference data from a source (the connector of a spreadsheet,
 * of an object store): generate them in memory and get the answers of sales abroad from what the
 * source delivered.
 */
export { type InternationalRecords, tallyOf } from "./international";
export { type Run, runInMemory, SHORT_CONFIG, type TableRecord } from "./run";
