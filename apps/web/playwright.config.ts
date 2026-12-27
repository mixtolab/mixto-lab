import { defineConfig, devices } from "@playwright/test";
import {
  FLOWS,
  FLOWS_HTTPS,
  FLOWS_S3,
  FLOWS_SERVERLESS,
  FLOWS_SERVERLESS_HTTPS,
  FLOWS_WITH_MAIL,
  FLOWS_WITH_OIDC,
  FLOWS_WITH_TEST_CONNECTORS,
  type FlowsInstance,
} from "./e2e/env";

/**
 * El navegador dentro de la imagen fijada de Playwright (`scripts/navegador-de-recorridos.mjs`,
 * ADR 0260). Sin esta variable se usa el del equipo, como en un Mac.
 */
const BROWSER_WS = process.env.FLOWS_BROWSER_WS;

/**
 * Recorridos de punta a punta (F0, tareas 16 y 20). Corren contra la app ya construida y una
 * base propia que `e2e/serve.ts` crea desde cero. Van de a uno: comparten la misma instalación
 * y cada recorrido la deja vacía antes de empezar.
 *
 * Se levantan cinco instalaciones: la de siempre, sin correo; una con correo configurado que solo
 * usa el recorrido de recuperar la contraseña por correo; una con un conector de mentira en lugar
 * de los instalados, que solo usa el recorrido del secreto de varias líneas; una configurada con
 * una dirección https, para las cabeceras que solo van con https; y una con un proveedor de
 * identidad, para el recorrido de entrar con proveedor. Con un servicio S3 de pruebas
 * (`TEST_S3_*`) se levantan además dos en modo serverless: una para las consultas largas por la
 * cola y otra configurada con una dirección https, para las cabeceras.
 *
 * Cada corrida toma puertos libres al arrancar (`e2e/puertos.ts`), así que dos copias del repo
 * pueden correr a la vez, cada una con su Postgres. Si comparten Postgres, la segunda no arranca:
 * las bases de las instalaciones se llaman igual (ADR 0235).
 */
function server(which: FlowsInstance, argument: string) {
  return {
    // Con `node --import tsx` y no con el comando `tsx`: ese deja un proceso en medio que mata a
    // `serve.ts` si no contesta el aviso de cierre en 30 ms, y quedan sus carpetas temporales.
    command: `node --import tsx e2e/serve.ts ${argument}`.trim(),
    url: `${which.url}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "pipe" as const,
    stderr: "pipe" as const,
    env: { PORT: String(which.port) },
    // Con aviso antes de matarlo, `serve.ts` cierra su app y borra sus carpetas temporales.
    gracefulShutdown: { signal: "SIGTERM" as const, timeout: 10_000 },
  };
}

export default defineConfig({
  testDir: "./e2e",
  // Antes del primer recorrido: que el usuario de la base pueda lo que los recorridos piden. Si
  // no, se dice qué le falta en vez de fallar (o pasar sin mirar) recorrido por recorrido.
  globalSetup: ["./e2e/permisos.ts", "./e2e/roles-antes.ts"],
  // Después del último recorrido, también si alguno falló: borra lo que dejaron y comprueba que
  // los roles de lectura del servidor no crecieron.
  globalTeardown: "./e2e/roles-despues.ts",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  // Las capturas llevan el sistema donde se dibujan, no el de quien corre los recorridos: con el
  // navegador de la imagen son las de Linux, también al regenerarlas desde un Mac.
  ...(BROWSER_WS
    ? {
        snapshotPathTemplate:
          "{snapshotDir}/{testFileDir}/{testFileName}-snapshots/{arg}{-projectName}-linux{ext}",
      }
    : {}),
  use: {
    baseURL: FLOWS.url,
    locale: "es-ES",
    trace: "off",
    screenshot: "only-on-failure",
    // El navegador de la imagen llega a las instalaciones de este equipo por la misma conexión.
    ...(BROWSER_WS
      ? { connectOptions: { wsEndpoint: BROWSER_WS, exposeNetwork: "<loopback>" } }
      : {}),
    // En un equipo con el navegador ya instalado en otra ruta se indica con FLOWS_CHROMIUM_PATH.
    launchOptions: process.env.FLOWS_CHROMIUM_PATH
      ? { executablePath: process.env.FLOWS_CHROMIUM_PATH }
      : {},
  },
  projects: [{ name: "escritorio", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    server(FLOWS, ""),
    server(FLOWS_WITH_MAIL, "correo"),
    server(FLOWS_WITH_TEST_CONNECTORS, "conectores"),
    server(FLOWS_HTTPS, "https"),
    server(FLOWS_WITH_OIDC, "proveedor"),
    ...(FLOWS_S3
      ? [server(FLOWS_SERVERLESS, "serverless"), server(FLOWS_SERVERLESS_HTTPS, "serverless-https")]
      : []),
  ],
});
