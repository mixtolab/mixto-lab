/**
 * Volver a dar los mismos datos no redibuja. La librería arma el gráfico de cero con cada opción
 * nueva, y con eso se van el aviso abierto y lo que la persona eligió en la leyenda. Una pantalla
 * que se pide de nuevo arma otra vez la misma opción (ADR 0142).
 */

function isPlain(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

/**
 * Una copia de la opción como está ahora, para comparar con la que llegue después: quien cambie su
 * objeto por dentro y lo vuelva a dar también redibuja. Las funciones y lo que no es un objeto
 * simple quedan por referencia.
 */
export function snapshot(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(snapshot);
  if (!isPlain(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, snapshot(inner)]));
}

/**
 * Si las dos dicen lo mismo. Ante la duda, no: una función nueva o un objeto de otra clase (una
 * fecha, un arreglo con tipo) cuenta como cambio, que a lo sumo redibuja de más.
 */
export function sameOption(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => sameOption(v, b[i]));
  }
  if (!isPlain(a) || !isPlain(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameOption(a[key], b[key]))
  );
}
