/**
 * What the gallery uses of Vega. The weight of the candidate is measured by bundling this file.
 * Expressions are interpreted (`vega-interpreter`): without that Vega compiles functions with
 * `Function`, which the app content policy does not allow.
 */
export { parse, View, Warn } from "vega";
export { expressionInterpreter } from "vega-interpreter";
export { compile } from "vega-lite";
export { Handler } from "vega-tooltip";
