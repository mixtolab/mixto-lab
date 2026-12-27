// El reportero de node:test para las cifras contra main (K1, ADR 0139): el TAP no dice en
// qué línea está una prueba que pasó. Escribe una línea de JSON por prueba terminada (los grupos de
// `describe` no son pruebas), con su nombre completo, su estado y su línea.
export default async function* reporteroConLineas(eventos) {
  const pila = [];
  for await (const { type, data } of eventos) {
    if (type === "test:start") {
      pila.length = data.nesting;
      pila[data.nesting] = data.name;
    } else if ((type === "test:pass" || type === "test:fail") && data.details?.type !== "suite") {
      let estado = type === "test:pass" ? "passed" : "failed";
      if (data.skip !== undefined && data.skip !== false) estado = "skipped";
      else if (data.todo !== undefined && data.todo !== false) estado = "todo";
      const nombre = [...pila.slice(0, data.nesting), data.name].join(" > ");
      yield `${JSON.stringify({ nombre, estado, linea: data.line ?? null })}\n`;
    }
  }
}
