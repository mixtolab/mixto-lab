// Retoma las capturas de referencia de Linux, las que compara CI (ADR 0260).
//
// Uso: pnpm capturas:linux
// Pide Docker y el Postgres de los recorridos (`FLOWS_ADMIN_DATABASE_URL`). Arma la app, levanta el
// navegador de la imagen fijada, corre los recorridos que comparan capturas y apaga el navegador.
// Solo escribe las `*-linux.png` que dejaron de calzar o que faltan: las de macOS no las toca, desde
// ningún equipo. Cada cambio se mira antes de guardarlo.
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";
import { levantar } from "./navegador-de-recorridos.mjs";

/** Los recorridos con capturas: su prueba comprueba que no hay capturas en otros. */
export const FILTRO = "componentes";

const RAIZ = fileURLToPath(new URL("..", import.meta.url));

/** Corre un comando a la vista y dice si salió bien. */
const correr = (args, env) =>
  new Promise((resolver, rechazar) => {
    const hijo = spawn("pnpm", args, {
      cwd: RAIZ,
      stdio: "inherit",
      env: { ...process.env, ...env },
    });
    hijo.once("error", rechazar);
    hijo.once("exit", (codigo) => resolver(codigo === 0));
  });

async function retomar() {
  // Los recorridos usan los widgets de prueba: solo este armado los lleva (ADR 0166).
  if (!(await correr(["build"], { MIXTO_BUILD_TEST_WIDGETS: "1" }))) return false;
  const { id, ws } = await levantar();
  try {
    return await correr(["--filter", "@mixto/web", "test:e2e", FILTRO, "--update-snapshots"], {
      FLOWS_BROWSER_WS: ws,
    });
  } finally {
    execFileSync("docker", ["rm", "--force", id], { stdio: "ignore" });
  }
}

if (llamadoDirecto(import.meta.url)) {
  // Un Ctrl-C también llega al comando que corre: se espera a que salga, para apagar el navegador.
  for (const senal of ["SIGINT", "SIGTERM"]) process.on(senal, () => {});
  if (!(await retomar())) process.exitCode = 1;
}
