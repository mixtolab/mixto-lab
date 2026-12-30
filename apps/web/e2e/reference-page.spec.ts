import type { ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDatabase, createDatabase, runMigrations } from "@mixto/db";
import { sql } from "drizzle-orm";
import { ADMIN_DATABASE_URL, appEnvironment, FLOWS_BOOT, flowsDatabaseUrl } from "./env";
import { expect, test } from "./fixtures";
import { borrarFuente } from "./fuente";
import { completarPrimerArranque } from "./helpers";
import { lanzarApp } from "./lanzar";
import { dropReaderStores } from "./limpieza";
import {
  answerTo,
  differencesWithSource,
  FILTER,
  keepAnswers,
  publishReferencePage,
  REFERENCE_PAGE,
  REFERENCE_WIDGETS,
  serveFrom,
} from "./reference-page";
import { rutaDe } from "./visor";

/**
 * The reference page shows the same numbers as its source (#27): twelve widgets over 89,120 lines
 * of sales, visits and budget, whole and with each chain in the filter, read from the source and
 * from a saved copy. How long it takes is said by `measure:page`, not by this walk (ADR 0124).
 *
 * It starts an app of its own: the other installations of the walks cut at 50 rows per query.
 */
const SOURCE = { nombre: "reference_page", clave: "made-up-key-of-the-page-7731" };
const CHAINS = ["Casa Lumbra", "Quorva", "Punto Velario"];

let files = "";
let app: ChildProcess | null = null;

test.beforeEach(async () => {
  files = await mkdtemp(join(tmpdir(), "mixto-reference-page-"));
  await dropReaderStores(FLOWS_BOOT);
  const admin = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
  try {
    const name = sql.identifier(FLOWS_BOOT.databaseName);
    await admin.execute(sql`drop database if exists ${name} with (force)`);
    await admin.execute(sql`create database ${name}`);
  } finally {
    await closeDatabase(admin);
  }
  const fresh = createDatabase(flowsDatabaseUrl(FLOWS_BOOT), { poolMax: 2 });
  try {
    await runMigrations(fresh);
  } finally {
    await closeDatabase(fresh);
  }
  app = lanzarApp(
    {
      ...process.env,
      ...appEnvironment(files, FLOWS_BOOT),
      RUN_MODE: "server",
      FILES_DRIVER: "disk",
      FILES_DIR: files,
      QUERY_MAX_ROWS: "100000",
      CONNECTOR_INSTALLATION_ALLOW: "database",
      PORT: String(FLOWS_BOOT.port),
      HOSTNAME: "localhost",
    },
    { salida: "inherit" },
  );
  await expect
    .poll(async () => (await fetch(`${FLOWS_BOOT.url}/login`).catch(() => null))?.status, {
      timeout: 30_000,
    })
    .toBe(200);
});

test.afterEach(async () => {
  app?.kill("SIGTERM");
  await borrarFuente(SOURCE);
  await dropReaderStores(FLOWS_BOOT);
  await rm(files, { recursive: true, force: true });
});

test("the reference page shows the same numbers as its source, whole and filtered", async ({
  browser,
}) => {
  // It loads the reference data, and draws the twelve widgets eight times.
  test.setTimeout(120_000);
  const context = await browser.newContext({
    baseURL: FLOWS_BOOT.url,
    locale: "es-ES",
    viewport: { width: 1440, height: 3200 },
  });
  await keepAnswers(context);
  const page = await context.newPage();
  await completarPrimerArranque(page);
  const reference = await publishReferencePage(context.request, SOURCE);

  for (const from of ["source", "copy"] as const) {
    await serveFrom(context.request, reference.datasets, from);
    const whole = await answerTo(page, () => page.goto(rutaDe(REFERENCE_PAGE)));
    expect(await differencesWithSource(whole, reference, null), from).toEqual([]);
    // The check sees what is wrong: the figures of the whole page are not those of a chain.
    expect((await differencesWithSource(whole, reference, "Quorva")).length).toBeGreaterThan(20);
    for (const chain of CHAINS) {
      await page.locator(`[data-mx-cell="${FILTER}"] button`).first().click();
      const filtered = await answerTo(page, () =>
        page.getByRole("button", { name: chain, exact: true }).click(),
      );
      expect(await differencesWithSource(filtered, reference, chain), `${from}, ${chain}`).toEqual(
        [],
      );
    }
    // All twelve are drawn, and none in place of its data.
    await expect(page.locator("[data-mx-cell] [aria-busy]")).toHaveCount(0);
    await expect(page.locator("[data-mx-cell] [role=alert]")).toHaveCount(0);
    await expect(page.locator("[data-mx-cell]")).toHaveCount(REFERENCE_WIDGETS.length);
  }
  await context.close();
});
