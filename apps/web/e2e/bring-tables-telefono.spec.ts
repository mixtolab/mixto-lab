/** Bringing a table on a phone (ADR 0391): what it joins with is seen before it is brought. */
import es from "../messages/es.json" with { type: "json" };
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test.beforeEach(async () => {
  await resetInstallation();
});

const { bring } = es;
const API = `/api/w/${ESPACIO.direccion}`;
const SOURCE = { nombre: "source_bring_phone", clave: "made-up-key-of-bring-02" };

test("a table is chosen from below, and its join is in sight", async ({ page }) => {
  await completarPrimerArranque(page);
  await crearFuente(SOURCE, {
    visits:
      "select n as visit, 11 + n % 3 as room_id, 501 + n % 4 as guide_id from generate_series(1, 60) as n",
    rooms: "select 10 + n as id, 'Sala ' || n as room from generate_series(1, 3) as n",
    guides: "select 500 + n as id, 'Guía ' || n as guide from generate_series(1, 4) as n",
    weather: "select 'Día ' || n as day from generate_series(1, 5) as n",
  });
  const connection = await conectarFuente(page.request, SOURCE, "Museum with a rather long name");
  await page.request.post(`${API}/connections/${connection}/catalog/refresh`);
  for (const name of ["rooms", "weather"]) {
    const made = await page.request.post(`${API}/bring`, {
      data: { table: { connectionId: connection, path: await pathOf(name) } },
    });
    expect(made.ok(), await made.text()).toBe(true);
  }

  await page.goto(`/w/${ESPACIO.direccion}/data/bring`);
  const list = page.getByRole("region", { name: bring.from, exact: true });
  await list.getByRole("button", { name: /^visits/ }).click();
  // The list leaves, and everything that will be done is on screen.
  await expect(list).toBeHidden();
  const line = page.getByRole("region", {
    name: bring.lineOf.replace("{name}", "Visits"),
    exact: true,
  });
  await expect(line.getByRole("button", { name: "Rooms calzan 60 de 60" })).toBeInViewport({
    ratio: 1,
  });
  await expect(line.getByLabel(bring.modelLabel)).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: bring.bring, exact: true })).toBeInViewport({
    ratio: 1,
  });
  await sinDesbordeHorizontal(page, "traer una tabla");
  await page.screenshot({ path: test.info().outputPath("phone.png"), animations: "disabled" });

  // With a finger, a bar looks at its rows and nothing else is chosen; what is brought is all of it.
  const bar = page.getByRole("listbox").first().getByRole("option").first();
  await bar.scrollIntoViewIfNeeded();
  await bar.tap();
  const looking = page.getByRole("region", { name: es.datasets.table.looking.looking });
  await expect(looking.getByRole("status")).toBeInViewport({ ratio: 1 });
  await expect(looking.getByRole("button", { name: bring.bringWhole })).toBeInViewport({
    ratio: 1,
  });
  await sinDesbordeHorizontal(page, "mirar unas filas antes de traerlas");
  await page.screenshot({ path: test.info().outputPath("looking.png"), animations: "disabled" });
  await looking.getByRole("button", { name: es.datasets.table.looking.all }).tap();

  await page.getByRole("button", { name: bring.bring, exact: true }).click();
  await page.waitForURL(/\/models\/[0-9a-f-]{36}/);

  // One that ends up with two others says so without covering what can still be chosen.
  for (const go of ["bring", "look"]) {
    await page.goto(`/w/${ESPACIO.direccion}/data/bring`);
    await list.getByRole("button", { name: /^guides/ }).click();
    if (go === "look") break;
    await expect(page.getByRole("button", { name: "Visits calzan 60 de 60" })).toBeVisible();
    await page.getByRole("button", { name: bring.bring, exact: true }).click();
    await page.waitForURL(/\/models\/[0-9a-f-]{36}/);
  }
  await expect(page.getByText("Rooms y Visits", { exact: true })).toBeInViewport({ ratio: 1 });
  await sinDesbordeHorizontal(page, "una tabla que ya está unida");
  await page.screenshot({ path: test.info().outputPath("joined.png"), animations: "disabled" });
  await page.getByRole("button", { name: bring.noJoin }).click();
  await expect(page.getByText(bring.joinedAre.replace("{names}", "Rooms y Visits"))).toBeInViewport(
    { ratio: 1 },
  );

  async function pathOf(name: string): Promise<string[]> {
    const all = await page.request.get(`${API}/bring`);
    const { sources } = (await all.json()) as {
      sources: { tables: { name: string; path: string[] }[] }[];
    };
    const found = sources.flatMap((one) => one.tables).find((one) => one.name === name);
    if (found === undefined) throw new Error(`There is no table ${name}`);
    return found.path;
  }
});
