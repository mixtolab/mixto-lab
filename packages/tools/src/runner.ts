/**
 * How `runTool` reaches the `run` of a recorded tool. This file does not leave the package (it is
 * not in `index.ts`): what the registry delivers outward does not bring `run`, so whoever serves an
 * agent cannot run a tool skipping the permissions, the turn, the log and the caps (ADR 0262).
 *
 * The mark holds across copies of the module, like that of `AppError`: Next brings more than one,
 * and the registry built with one has to run with the `runTool` of another.
 */
export const RUNNER: unique symbol = Symbol.for("mixto.tools.runner");
