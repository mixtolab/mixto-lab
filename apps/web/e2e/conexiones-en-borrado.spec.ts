import { connection } from "@mixto/db";
import { eq } from "drizzle-orm";
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation, withDatabase } from "./db";
import { expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

// The list of sources lives in the one place for data (ADR 0367): this address leads there.
const LISTA = `/w/${ESPACIO.direccion}/connections`;

test.beforeEach(async () => {
  await resetInstallation();
});

test("una conexión cuyo borrado no terminó se ve, dice por qué y se reintenta", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const created = await page.request.post(`/api/w/${ESPACIO.direccion}/connections`, {
    headers: { origin: new URL(page.url()).origin },
    data: { name: "Cifras inventadas", connectorId: "files", config: {} },
  });
  expect(created.status()).toBe(201);
  // As a pass that was cut leaves it: marked, and with what failed noted.
  await withDatabase((db) =>
    db
      .update(connection)
      .set({ deletingAt: new Date(), deletionFailure: "tables" })
      .where(eq(connection.name, "Cifras inventadas")),
  );

  await page.goto(LISTA);
  const panel = page.getByRole("region", { name: "Eliminándose" });
  await expect(panel).toContainText("Cifras inventadas");
  await expect(panel).toContainText("falló el almacén de sus tablas");
  await expect(panel.getByRole("link")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("deleting.png") });

  await panel
    .getByRole("button", { name: "Reintentar la eliminación de «Cifras inventadas»" })
    .click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByText(es.data.noSources)).toBeVisible();
});
