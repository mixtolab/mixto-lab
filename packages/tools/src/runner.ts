/**
 * Por dónde `runTool` llega al `run` de una herramienta anotada. Este archivo no sale del paquete
 * (no está en `index.ts`): lo que el registro entrega hacia afuera no trae `run`, así que quien
 * atiende a un agente no puede ejecutar una herramienta saltándose los permisos, el turno, el
 * registro y los topes (ADR 0262).
 *
 * La marca vale entre copias del módulo, como la de `AppError`: Next trae más de una, y el registro
 * armado con una tiene que ejecutarse con el `runTool` de otra.
 */
export const RUNNER: unique symbol = Symbol.for("mixto.tools.runner");
