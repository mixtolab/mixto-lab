/**
 * The database turn of the walkthroughs (ADR 0235). With free ports, two runs that share Postgres
 * no longer stop each other for the port, and the databases are named the same: the second has to
 * exit before touching them.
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
    // An own name: with the real one, some walkthroughs on this same Postgres would make the test
    // wait until they finish, and if the turn failed, serve.ts would drop their database.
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
