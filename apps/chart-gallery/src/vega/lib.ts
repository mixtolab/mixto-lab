/**
 * Lo que la galería usa de Vega. El peso de la candidata se mide empaquetando este archivo.
 * Las expresiones se interpretan (`vega-interpreter`): sin eso Vega compila funciones con
 * `Function`, que la política de contenido de la app no permite.
 */
export { parse, View, Warn } from "vega";
export { expressionInterpreter } from "vega-interpreter";
export { compile } from "vega-lite";
export { Handler } from "vega-tooltip";
