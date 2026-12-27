/**
 * Lo primero que corre el servidor, antes de atender ninguna petición: Next espera a `register()`.
 *
 * En Node, antes que nada, todo lo que se imprima por la consola pasa a salir como una línea del
 * registro, con los secretos tapados (ADR 0123). Un error que nadie atrapa en una página,
 * una ruta o una acción lo imprime Next por la consola, y el de una consulta trae los valores que
 * se mandaron, entre ellos el token de la sesión. Después se valida la configuración y arranca la
 * app (`instrumentation-node`).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { routeConsoleThroughLog } = await import("@mixto/core");
    routeConsoleThroughLog();
    await import("./instrumentation-node");
  }
}
