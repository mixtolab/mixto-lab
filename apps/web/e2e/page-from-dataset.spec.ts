/**
 * A new page starts from a dataset (ADR 0377): a proposal is shown, what is not wanted is unticked,
 * and the page opens in the editor with the rest, drawn with the data.
 */
import { plainColumn } from "@mixto/core";
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { conectarFuente, crearFuente, type Fuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const API = `/api/w/${ESPACIO.direccion}`;
const SOURCE: Fuente = { nombre: "proposal_source", clave: "made-up-password-of-proposal-1" };
const from = es.pages.new.from;

const ROWS =
  "select date '2026-03-01' + n as day, (array['Norte', 'Sur', 'Centro'])[1 + n % 3] as region, " +
  "(100 + n)::numeric as sales from generate_series(0, 11) as n";

async function publishDataset(page: Page): Promise<void> {
  await completarPrimerArranque(page);
  await crearFuente(SOURCE, { movements: ROWS });
  const connectionId = await conectarFuente(page.request, SOURCE, "Invented source");
  const created = await page.request.post(`${API}/datasets`, {
    data: { connectionId, name: "Invented movements" },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const draft = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: "select day, region, sales from movements",
      definition: {
        parameters: [],
        columns: [
          plainColumn("day", "date"),
          plainColumn("region", "text"),
          plainColumn("sales", "decimal"),
        ],
        references: [],
        summaryOf: null,
      },
      expectedRevision: 1,
    },
  });
  expect(draft.status(), await draft.text()).toBe(200);
  const version = await page.request.post(`${API}/datasets/${id}/versions`, {
    data: { publish: true },
  });
  expect(version.status()).toBe(201);
}

/** The types of the widgets of the version the editor opened. */
async function savedTypes(page: Page): Promise<string[]> {
  const pageId = new URL(page.url()).pathname.split("/").at(-1);
  const list = await page.request.get(`${API}/pages/${pageId}/versions`);
  const versions = (await list.json()) as { id: string }[];
  const found = await page.request.get(`${API}/pages/${pageId}/versions/${versions[0]?.id}`);
  const { document } = (await found.json()) as { document: { widgets: { type: string }[] } };
  return document.widgets.map((widget) => widget.type);
}

test("a page starts from a dataset with what was accepted", async ({ page }) => {
  await publishDataset(page);
  await page.goto(`/w/${ESPACIO.direccion}/pages/new`);
  await page.getByLabel(es.pages.new.name).fill("Invented proposal");
  const proposal = page.getByRole("group", { name: from.proposal });
  await expect(proposal).toHaveCount(0);

  await page.getByLabel(from.dataset).selectOption({ label: "Invented movements" });
  await expect(proposal.getByRole("checkbox")).toHaveCount(4);
  await page.screenshot({ path: test.info().outputPath("proposal.png"), fullPage: true });

  // One is left out and another is changed to a different type.
  await proposal.getByRole("checkbox", { name: from.kind.tables }).uncheck();
  await proposal
    .getByRole("combobox", { name: from.typeOf.replace("{piece}", from.kind.series) })
    .selectOption("line-chart");

  await page.getByRole("button", { name: es.pages.new.create }).click();
  await page.waitForURL(/\/pages\/[0-9a-f-]{36}$/);
  const preview = page.getByRole("region", { name: es.pages.editor.previewLabel });
  await expect(preview.getByText("Total", { exact: true })).toBeVisible();
  await expect(preview.getByText("Centro").first()).toBeVisible();
  expect(await savedTypes(page)).toEqual(["kpi-row", "line-chart", "donut"]);
  // It is ready to publish as it is.
  await page.getByRole("button", { name: es.pages.editor.publish, exact: true }).click();
  await expect(page.getByRole("link", { name: es.pages.editor.open })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("editor.png"), fullPage: true });
});

test("without datasets the form is as before", async ({ page }) => {
  await completarPrimerArranque(page);
  await page.goto(`/w/${ESPACIO.direccion}/pages/new`);
  await expect(page.getByLabel(es.pages.new.name)).toBeVisible();
  await expect(page.getByLabel(from.dataset)).toHaveCount(0);
});
