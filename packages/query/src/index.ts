/**
 * Query engine. The analyzer (F1 task 8, ADR 0030): parameters, optional blocks, context variables and
 * building the query for the source. And the execution (task 9, ADR 0031): the read-only filter, the limits
 * and the normalization of the result. And the data access gate (task 25, ADR 0032): which rows and which
 * columns whoever asks receives. And the shape engine (F2 task 6, ADR 0160): what is done to a result
 * before drawing it. And the period comparison (F2 task 7, ADR 0162). And what is grouped at the source
 * when the result does not fit (F2 task 38, ADR 0226).
 */
export * from "./access";
export * from "./cache-expiry";
export * from "./calculated-columns";
export * from "./compare";
export * from "./compare-dates";
export * from "./compare-rules";
export * from "./compare-variation";
export * from "./compile";
export * from "./context";
export * from "./date-levels";
export * from "./dates";
export * from "./execute";
export * from "./looking";
export * from "./packed-rows";
export * from "./parameters";
export * from "./pushdown";
export * from "./read-only";
export * from "./result-memory";
export * from "./shape";
export * from "./source-compare";
export * from "./source-formulas";
export * from "./source-shape";
export * from "./stream";
export * from "./template";

/** Package name, used by the smoke test. */
export const PACKAGE_NAME = "@mixto/query";
