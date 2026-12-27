/**
 * La suite de conformidad del conector: lo que todo conector, propio o de un tercero, tiene que
 * pasar. Se corre con `pnpm conformance <módulo>` o, desde una prueba, con `runConformance`.
 */
export * from "./checks";
export * from "./command";
export * from "./fixture";
export { compareFormulas, FormulaComparison } from "./formulas";
export * from "./harness";
export * from "./run";
export { CheckFailure, CheckSkipped } from "./scope";
