// Corre todos los recorridos de punta a punta una vez por cada adaptador de caché (criterio de
// portabilidad de F1, tarea 21, ADR 0124) y dice cuánto tarda cada corrida.
//
//   node scripts/recorridos-por-combinacion.mjs --lista
//   node scripts/recorridos-por-combinacion.mjs --comando="$HOME/.mixto/e2e-con-turno.sh"
//   node scripts/recorridos-por-combinacion.mjs --solo=redis
//
// Una corrida de los recorridos levanta las instalaciones en modo servidor y, con el servicio S3 de
// las pruebas, también las de modo serverless: cada combinación del criterio (modo × adaptador) es
// una de esas corridas con un adaptador distinto. Las válidas son las que la configuración permite
// (`packages/core/src/config.ts`): en serverless la caché no puede ser de memoria.
//
// El adaptador llega a las instalaciones por `FLOWS_CACHE_DRIVER` (y la dirección de Redis por
// `FLOWS_REDIS_URL`, que sale de `TEST_REDIS_URL`). Quien lee esas variables es `apps/web/e2e/env.ts`
// (desde la tarea 21, ADR 0132); su prueba está en `recorridos-por-combinacion.test.mjs`. Con
// `--solo=memory`, las instalaciones serverless se quedan en Postgres (memoria no es válida ahí): esa
// corrida mide la celda de servidor. Si `env.ts` dejara de leer la variable, las corridas con un
// adaptador distinto de Postgres no cambiarían nada y darían un verde que no dice nada: este guion
// no las corre y lo dice, con código 3.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";

export const DRIVERS = ["postgres", "memory", "redis"];

/** Lo que `env.ts` tiene que hacer con las variables (ya lo hace; se imprime si deja de hacerlo). */
export const ENV_TS_CHANGE = [
  "En appEnvironment (apps/web/e2e/env.ts), en las dos ramas:",
  "  CACHE_DRIVER: lo que diga FLOWS_CACHE_DRIVER (memory, postgres o redis; postgres si no hay);",
  "  en la rama serverless, memory no es válido: ahí se queda en postgres;",
  "  con redis: REDIS_URL: process.env.FLOWS_REDIS_URL (una base propia de los recorridos).",
].join("\n");

/**
 * Qué se puede correr. `envTs` es el texto de `e2e/env.ts`, `env` las variables del proceso.
 * Devuelve una entrada por adaptador: `{ driver, run, reason }`.
 */
export function plan({ envTs, env, only }) {
  const wanted = only ?? DRIVERS;
  const readsDriver = envTs.includes("FLOWS_CACHE_DRIVER");
  return wanted.map((driver) => {
    if (!DRIVERS.includes(driver)) return { driver, run: false, reason: "adaptador desconocido" };
    if (!env.TEST_S3_ENDPOINT)
      return {
        driver,
        run: false,
        reason: "falta el servicio S3 de las pruebas (TEST_S3_*): sin él no hay modo serverless",
      };
    if (driver === "redis" && !env.TEST_REDIS_URL)
      return {
        driver,
        run: false,
        reason: "falta TEST_REDIS_URL (el servicio Redis de las pruebas)",
      };
    if (driver !== "postgres" && !readsDriver)
      return {
        driver,
        run: false,
        reason:
          "apps/web/e2e/env.ts todavía no lee FLOWS_CACHE_DRIVER (sin eso las corridas no cambiarían nada)",
      };
    return { driver, run: true, reason: "" };
  });
}

function main(argv) {
  const only = argv
    .find((a) => a.startsWith("--solo="))
    ?.slice(7)
    .split(",");
  const root = fileURLToPath(new URL("..", import.meta.url));
  const envTs = readFileSync(`${root}/apps/web/e2e/env.ts`, "utf8");
  const items = plan({ envTs, env: process.env, only });
  if (argv.includes("--lista")) {
    for (const { driver, run, reason } of items)
      console.log(`${driver.padEnd(9)} ${run ? "se puede correr" : `BLOQUEADA: ${reason}`}`);
    return items.every((i) => i.run) ? 0 : 3;
  }
  const blocked = items.filter((i) => !i.run);
  if (blocked.length > 0) {
    for (const { driver, reason } of blocked) console.error(`${driver}: no se corre. ${reason}`);
    if (blocked.some((b) => b.reason.includes("env.ts"))) console.error(`\n${ENV_TS_CHANGE}`);
    return 3;
  }
  const command = (
    argv.find((a) => a.startsWith("--comando="))?.slice(10) ?? "pnpm --filter @mixto/web test:e2e"
  ).split(" ");
  const summary = [];
  for (const { driver } of items) {
    const started = Date.now();
    const result = spawnSync(command[0], command.slice(1), {
      cwd: root,
      stdio: "inherit",
      env: {
        ...process.env,
        FLOWS_CACHE_DRIVER: driver,
        ...(driver === "redis" ? { FLOWS_REDIS_URL: process.env.TEST_REDIS_URL } : {}),
      },
    });
    summary.push({
      driver,
      ok: result.status === 0,
      seconds: Math.round((Date.now() - started) / 1000),
    });
  }
  console.log("\n| Adaptador de caché | Resultado | Tarda |\n| --- | --- | --- |");
  for (const { driver, ok, seconds } of summary)
    console.log(`| ${driver} | ${ok ? "verde" : "ROJO"} | ${seconds} s |`);
  return summary.every((s) => s.ok) ? 0 : 1;
}

if (llamadoDirecto(import.meta.url)) process.exit(main(process.argv.slice(2)));
