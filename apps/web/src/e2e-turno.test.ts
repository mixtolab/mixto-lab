/**
 * El turno de la base de los recorridos (ADR 0235). Con puertos libres, dos corridas que
 * comparten Postgres ya no se frenan por el puerto, y las bases se llaman igual: la segunda tiene
 * que salir antes de tocarlas.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { testDatabaseAdminUrl, withServerLock } from "@mixto/db/testing";
import { describe, expect, it } from "vitest";

const WEB = fileURLToPath(new URL("..", import.meta.url));

describe("dos corridas de los recorridos sobre el mismo Postgres", () => {
  it("la segunda no toca la base que la primera usa, y dice por qué", { timeout: 60_000 }, () => {
    // Un nombre propio: con el de verdad, unos recorridos sobre este mismo Postgres harían esperar
    // a la prueba hasta que terminen, y si el turno fallara, serve.ts les borraría la base.
    const base = `mixto_turno_${randomUUID().replaceAll("-", "")}`;
    return withServerLock(testDatabaseAdminUrl(), `recorridos:${base}`, async () => {
      const segunda = spawn(process.execPath, ["--import", "tsx", "e2e/serve.ts"], {
        cwd: WEB,
        env: {
          ...process.env,
          FLOWS_ADMIN_DATABASE_URL: testDatabaseAdminUrl(),
          FLOWS_DATABASE_PREFIX: base,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      try {
        let dicho = "";
        segunda.stderr.on("data", (trozo: Buffer) => {
          dicho += trozo.toString();
        });
        const [codigo] = await once(segunda, "close");
        expect(dicho).toContain(`otra corrida de los recorridos usa la base ${base}`);
        expect(codigo).toBe(1);
      } finally {
        segunda.kill("SIGKILL");
      }
    });
  });
});
