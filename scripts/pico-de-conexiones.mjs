// El pico de conexiones de clientes de un Postgres, reconstruido de su registro (ADR 0086).
//
// Mirar `pg_stat_activity` cada tanto puede perder un pico corto. El registro del servidor no: con
// `log_connections` y `log_disconnections` en `on`, cada conexión deja su línea de entrada y su
// línea de salida, y el pico exacto sale de contarlas en orden. No depende de mirar a tiempo.
//
// Uso (contra un Postgres de prueba en Docker):
//   docker exec <postgres> psql -U postgres -c "alter system set log_connections = on" \
//     -c "alter system set log_disconnections = on" -c "select pg_reload_conf()"
//   ... correr las pruebas ...
//   docker logs --since <hora UTC> <postgres> 2>&1 | node scripts/pico-de-conexiones.mjs
//   (al terminar: `alter system reset log_connections`, `... log_disconnections`, y recargar)
//
// Cuenta solo conexiones de clientes (las que cuentan para `max_connections`). Una conexión que el
// servidor rechaza o corta después de autorizarla termina con una línea `FATAL` y sin línea de
// salida: también cuenta como cerrada. Escribe el pico, cuándo fue, y quién lo puso (por nombre de
// aplicación), en JSON.
import { readFileSync } from "node:fs";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";

const ENTRADA = /\[(\d+)\] (?:LOG:\s+)?connection authorized: (.*)$/;
const SALIDA = /\[(\d+)\] (?:LOG:\s+)?disconnection: /;
const FATAL = /\[(\d+)\] FATAL:/;
const HORA = /(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+ \S+) \[\d+\]/;

/** @param {string} texto el registro del servidor, con o sin la hora que le pone Docker */
export function picoDeConexiones(texto) {
  /** @type {Map<string, string>} proceso del servidor -> nombre de la aplicación */
  const vivas = new Map();
  /** @type {Map<string, number>} */
  const porApp = new Map();
  /** @type {Map<string, number>} */
  const picoPorApp = new Map();
  let pico = 0;
  let cuando = "";
  /** @type {Record<string, number>} */
  let quien = {};

  const cierra = (pid) => {
    const app = vivas.get(pid);
    if (app === undefined) return;
    vivas.delete(pid);
    porApp.set(app, (porApp.get(app) ?? 1) - 1);
  };

  for (const linea of texto.split("\n")) {
    const entrada = ENTRADA.exec(linea);
    if (entrada) {
      const [, pid, resto] = entrada;
      const app = /application_name=(\S*)/.exec(resto)?.[1] || "-";
      vivas.set(pid, app);
      porApp.set(app, (porApp.get(app) ?? 0) + 1);
      picoPorApp.set(app, Math.max(picoPorApp.get(app) ?? 0, porApp.get(app) ?? 0));
      if (vivas.size > pico) {
        pico = vivas.size;
        cuando = HORA.exec(linea)?.[1] ?? "";
        quien = Object.fromEntries([...porApp].filter(([, n]) => n > 0));
      }
      continue;
    }
    const salida = SALIDA.exec(linea) ?? FATAL.exec(linea);
    if (salida) cierra(salida[1]);
  }
  return {
    pico,
    cuando,
    quien,
    picoPorAplicacion: Object.fromEntries(picoPorApp),
    abiertasAlFinal: vivas.size,
  };
}

if (llamadoDirecto(import.meta.url)) {
  const archivo = process.argv[2];
  const texto = readFileSync(archivo ?? 0, "utf8");
  process.stdout.write(`${JSON.stringify(picoDeConexiones(texto), null, 2)}\n`);
}
