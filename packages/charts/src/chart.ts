/**
 * The chart with the whole library already registered: what the drawing tests and their pages use.
 * The app does not load this file: it goes through `create.ts`, which loads only what each option
 * needs (ADR 0350).
 */
import { registerAllModules } from "./all-modules";

registerAllModules();

export { type ChartHandle, type ChartLanguage, type ChartSettings, openChart } from "./open";
