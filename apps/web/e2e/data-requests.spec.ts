/**
 * Whoever builds pages looks at the tables and the models, puts them in theirs and asks for what they
 * cannot change; whoever changes the data answers (ADR 0393).
 */
import { textScale } from "@mixto/core";
import es from "../messages/es.json" with { type: "json" };
import { block, DATA, openData, tableIn } from "./data-place";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente } from "./fuente";
import { aceptarInvitacion, completarPrimerArranque, ESPACIO, INVITADO, invitar } from "./helpers";
import { armarModelo, MODELO, mapa, publicarVentas } from "./modelos";
import { dataList, datum } from "./page-editor";

test.use({ viewport: { width: 1440, height: 900 } });

const SOURCE = { nombre: "source_data_requests", clave: "made-up-key-of-data-requests-1" };
const ROOT = `/w/${ESPACIO.direccion}`;
const texts = es.dataRequests;
const { editor, measure } = es.pages;

test.beforeEach(async () => {
  await resetInstallation();
});
test.afterAll(async () => {
  await borrarFuente(SOURCE);
});

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const windowOf = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true });

/** Writes what is missing in the window that is open, and sends it. */
async function send(page: Page, title: string, note: string | null, by: string): Promise<void> {
  const asking = windowOf(page, title);
  if (note !== null) await asking.getByRole("textbox").fill(note);
  await asking.getByRole("button", { name: by, exact: true }).click();
  await expect(asking.getByRole("status")).toHaveText(texts.asked);
}

test("whoever builds pages uses the data, asks for a change and proposes a measure, and is answered", async ({
  page,
  browser,
}) => {
  await completarPrimerArranque(page);
  await publicarVentas(page, SOURCE);
  await armarModelo(page);
  const link = await invitar(page, INVITADO.correo, es.roles.page_editor);
  const other = await browser.newContext({
    locale: "es-ES",
    viewport: { width: 1440, height: 900 },
  });
  const builder = await other.newPage();
  await builder.goto(link);
  await expect(builder.getByText(es.invite.as.page_editor)).toBeVisible();
  await aceptarInvitacion(builder, link, INVITADO);

  // The data is there, with its figures, and where others bring it they ask for it.
  await openData(builder);
  const model = block(builder, MODELO);
  await expect(model.getByRole("link", { name: /Venta.*450/ })).toBeVisible();
  await expect(builder.getByRole("link", { name: es.data.bring, exact: true })).toHaveCount(0);
  await expect(button(builder, texts.title)).toHaveCount(0);
  await button(builder, texts.ask.data).click();
  // What was not written is not sent.
  await expect(
    windowOf(builder, texts.ask.data).getByRole("button", { name: texts.send, exact: true }),
  ).toBeDisabled();
  await button(builder, texts.cancel).click();

  // A table is looked at, with its rows and its columns, and not changed.
  await tableIn(model, "Ventas").getByRole("link", { name: "Ventas", exact: true }).click();
  await builder.waitForURL(/\/datasets\/[0-9a-f-]+/);
  await expect(builder.getByText(texts.canUse.dataset)).toBeVisible();
  await expect(builder.getByRole("cell", { name: "Centro", exact: true }).first()).toBeVisible();
  for (const name of [editor.save, editor.publish]) {
    await expect(button(builder, name)).toHaveCount(0);
  }

  // So is the model, and there they ask for a change of what they have chosen.
  await openData(builder);
  await model.getByRole("link", { name: es.data.openModel }).click();
  await expect(builder.getByText(texts.canUse.model)).toBeVisible();
  await expect(mapa(builder)).toContainText("450");
  await expect(button(builder, editor.publish)).toHaveCount(0);
  await button(builder, texts.ask.change).click();
  await send(builder, texts.ask.change, "Falta separar por hora", texts.send);

  // In their page they write a measure, which is only of it, and propose it for all of them.
  await builder.goto(`${ROOT}/pages/new`);
  await builder.getByRole("textbox", { name: es.pages.new.name }).fill("Tiendas");
  await builder.getByRole("button", { name: es.pages.new.create }).click();
  await expect(datum(builder, "monto")).toBeVisible();
  await expect(dataList(builder).getByRole("button", { name: texts.ask.data })).toBeVisible();
  await dataList(builder).getByRole("button", { name: measure.new, exact: true }).click();
  const card = builder.getByRole("region", { name: measure.new, exact: true });
  await card.getByRole("textbox", { name: measure.name }).fill("Doble");
  await card.getByRole("textbox", { name: measure.formula, exact: true }).click();
  await builder.keyboard.type("[Venta] * 2");
  await expect(card).toContainText("900");
  await expect(card.getByText(measure.onlyHere)).toBeVisible();
  await expect(card.getByText(measure.propose)).toHaveCount(0);
  await card.getByRole("button", { name: measure.create, exact: true }).click();
  await dataList(builder)
    .getByRole("button", { name: es.pages.data.about.replace("{name}", "Doble"), exact: true })
    .click();
  await button(builder, measure.change).click();
  await button(builder, measure.propose).click();
  await send(builder, texts.ask.measure, null, texts.propose);
  // The card the window was opened from is still there, with what it had.
  await windowOf(builder, texts.ask.measure)
    .getByRole("button", { name: texts.close, exact: true })
    .last()
    .click();
  await expect(
    builder.getByRole("region", { name: measure.edit.replace("{name}", "Doble") }),
  ).toBeVisible();

  // Whoever changes the data sees both, adds the measure as it was written and says no to the other.
  await openData(page);
  await page.getByRole("button", { name: new RegExp(`^${texts.title}`) }).click();
  const list = windowOf(page, texts.title);
  await expect(list.getByRole("listitem")).toHaveCount(2);
  const proposed = list.getByRole("listitem").filter({ hasText: "Doble" });
  await expect(proposed).toContainText("[Venta] * 2");
  await expect(proposed).toContainText(INVITADO.nombre);
  await proposed.getByRole("button", { name: texts.add, exact: true }).click();
  await expect(proposed).toContainText(texts.state.done);
  const change = list.getByRole("listitem").filter({ hasText: "Falta separar por hora" });
  await change.getByRole("button", { name: texts.toAnswer, exact: true }).click();
  await change.getByRole("textbox").fill("La fuente no guarda la hora");
  await change.getByRole("button", { name: texts.state.declined, exact: true }).click();
  await expect(list).toContainText(texts.nothingWaiting);

  // Whoever asked reads the answer, and the measure is already one of the model.
  await builder.goto(`${DATA}?requests=all`);
  const mine = windowOf(builder, texts.mine);
  await expect(mine).toContainText("La fuente no guarda la hora");
  await expect(mine.getByRole("button", { name: texts.toAnswer })).toHaveCount(0);
  // What it asks for does not say its size, so it has that of the page and not that of the browser.
  const asked = mine.getByText("Falta separar por hora", { exact: true });
  await expect(asked).toHaveCSS("font-size", `${textScale.body.size}px`);
  await expect(asked).toHaveCSS("line-height", `${textScale.body.line}px`);
  await mine.getByRole("button", { name: texts.close, exact: true }).click();
  await expect(model.getByRole("link", { name: /Doble.*900/ })).toBeVisible();
  await other.close();
});
