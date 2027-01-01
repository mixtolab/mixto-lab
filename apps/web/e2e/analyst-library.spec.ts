import type { ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDatabase, createDatabase, runMigrations } from "@mixto/db";
import { sql } from "drizzle-orm";
import {
  ADMIN_DATABASE_URL,
  appEnvironment,
  FLOWS_BOOT,
  FLOWS_OIDC_CLIENT_ID,
  FLOWS_OIDC_CLIENT_SECRET,
  FLOWS_OIDC_ISSUER,
  FLOWS_S3,
  type FlowsInstance,
  flowsDatabaseUrl,
} from "./env";
import { expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { lanzarApp } from "./lanzar";
import { exigirS3EnElRecorrido } from "./servicios";

/**
 * The built app loads the model library without leaving an unhandled rejection in its log, on
 * starting and when the analyst is opened and asked (ADR 0378).
 *
 * The `standalone` output is started and everything it prints is read. The analyst runs for real,
 * with the library inside the bundle; only the provider is made up, by a `fetch` loaded before the
 * app that answers for its address. Once in server mode and once in serverless mode, which needs the
 * tests' S3 service.
 */

const ANSWER = "Costa es la que queda más lejos de su meta.";

const EVENTS = [
  {
    type: "message_start",
    message: {
      id: "msg_made_up",
      type: "message",
      role: "assistant",
      model: "made-up",
      content: [],
      stop_reason: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ANSWER } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } },
  { type: "message_stop" },
];

const STREAM = EVENTS.map(
  (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
).join("");

const FAKE_PROVIDER = `data:text/javascript,${encodeURIComponent(`
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "api.anthropic.com") return real(input, init);
    process.stdout.write("fake provider asked\\n");
    return Promise.resolve(new Response(${JSON.stringify(STREAM)}, {
      headers: { "content-type": "text/event-stream" },
    }));
  };
`)}`;

test.use({ baseURL: FLOWS_BOOT.url, viewport: { width: 1440, height: 900 } });

/** The installation of the boot walkthroughs, in each of the two modes. */
const MODES: readonly FlowsInstance[] = [{ ...FLOWS_BOOT, serverless: false }, FLOWS_BOOT];

async function emptyDatabase(): Promise<void> {
  const admin = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
  try {
    const name = sql.identifier(FLOWS_BOOT.databaseName);
    await admin.execute(sql`drop database if exists ${name} with (force)`);
    await admin.execute(sql`create database ${name}`);
  } finally {
    await closeDatabase(admin);
  }
  const db = createDatabase(flowsDatabaseUrl(FLOWS_BOOT), { poolMax: 1 });
  try {
    await runMigrations(db);
  } finally {
    await closeDatabase(db);
  }
}

for (const which of MODES) {
  test.describe(which.serverless ? "in serverless mode" : "in server mode", () => {
    let filesDir = "";
    let app: ChildProcess | null = null;
    let output = "";

    const expectCleanLog = (): void => {
      expect(output).not.toContain("unhandledRejection");
      expect(output).not.toContain("Cannot find module");
    };

    test.beforeAll(async () => {
      if (which.serverless && !FLOWS_S3) return;
      await emptyDatabase();
      filesDir = await mkdtemp(join(tmpdir(), "mixto-analyst-library-"));
      app = lanzarApp(
        {
          ...process.env,
          ...appEnvironment(filesDir, which),
          PORT: String(which.port),
          HOSTNAME: "localhost",
          // The installation of the boot walkthroughs has no identity provider of its own.
          OIDC_ISSUER: FLOWS_OIDC_ISSUER,
          OIDC_CLIENT_ID: FLOWS_OIDC_CLIENT_ID,
          OIDC_CLIENT_SECRET: FLOWS_OIDC_CLIENT_SECRET,
        },
        { preload: ["--import", FAKE_PROVIDER] },
      );
      const keep = (chunk: Buffer) => {
        output += chunk.toString();
      };
      app.stdout?.on("data", keep);
      app.stderr?.on("data", keep);
      await expect
        .poll(() =>
          fetch(`${which.url}/api/health`).then(
            (response) => response.ok,
            () => false,
          ),
        )
        .toBe(true);
    });

    test.afterAll(async () => {
      app?.kill("SIGKILL");
      if (filesDir !== "") await rm(filesDir, { recursive: true, force: true });
    });

    test("starting, opening the analyst and asking it leave no unhandled rejection", async ({
      page,
    }) => {
      if (which.serverless) exigirS3EnElRecorrido(test);
      expectCleanLog();

      await completarPrimerArranque(page);
      await page.goto(`/w/${ESPACIO.direccion}/settings/analyst`);
      await page.getByLabel("Empresa del modelo", { exact: true }).selectOption("anthropic");
      await page.getByLabel("Modelo", { exact: true }).selectOption({ index: 1 });
      await page.getByLabel("Clave", { exact: true }).fill("made-up-provider-key");
      await page.getByRole("button", { name: "Guardar", exact: true }).click();
      await expect(page.getByText("Las páginas publicadas muestran el analista.")).toBeVisible();

      await page.goto(`/w/${ESPACIO.direccion}`);
      await page.getByRole("button", { name: "Ver con datos de ejemplo" }).click();
      await page.waitForURL("**/p/metas-del-trimestre");
      await page.getByRole("button", { name: "Ver hallazgos" }).click();
      await expect(page.getByText(ANSWER)).toBeVisible();

      // The answer came through the library, not from somewhere else.
      expect(output).toContain("fake provider asked");
      expectCleanLog();
    });
  });
}
