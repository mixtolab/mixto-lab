/**
 * A goal is changed on screen (ADR 0367): until when it goes, whether it is a limit, how it is drawn
 * and what is said over it. What is chosen is seen at once, and one made before keeps its thin arc
 * until somebody asks for the new drawing.
 */
import type { Locator } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { openTool } from "./page-editor";
import { prepararSeries } from "./series";
import { crearPagina } from "./visor";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const t = es.pages.panel;
const editor = es.pages.editor;
const w = es.widgets.goalGauge;

/** What twelve days of March cost, 105,000, against a goal of 300,000 for the month. */
async function openEditor(page: Page, typeVersion: number) {
  const dataset = await prepararSeries(page);
  const box = { x: 0, y: 0, w: 12, h: 6 };
  const dated = typeVersion > 1;
  const { pageId } = await crearPagina(page, dataset, "goal", [
    {
      id: "goal",
      type: "goal-gauge",
      typeVersion,
      title: "Of the month",
      layout: { phone: box, tablet: { ...box, w: 8 }, desktop: box },
      options: { goal: 300_000 },
      data: {
        dataset: "ventas",
        params: {},
        shape: {
          ...(dated ? { groupBy: ["dia"] } : {}),
          measures: [{ name: "costo", agg: "sum", field: "costo" }],
          ...(dated ? { sort: [{ field: "dia", direction: "asc" }] } : {}),
        },
        slots: { value: ["costo"], ...(dated ? { axis: ["dia"] } : {}) },
      },
    },
  ]);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  const goal = page
    .getByRole("region", { name: editor.previewLabel })
    .getByRole("region", { name: "Of the month" });
  await page
    .getByRole("button", { name: es.viewer.configure.replace("{name}", "Of the month") })
    .press("Enter");
  await openTool(page, es.pages.strip.look);
  const panel = page.getByRole("region", {
    name: t.label.replace("{name}", "Avance de la meta"),
  });
  await expect(panel).toBeVisible();
  // Nothing of it is left in the code.
  await expect(panel.getByRole("button", { name: t.seeCode })).toHaveCount(0);
  return { goal, panel };
}

async function openSection(panel: Locator, name: string) {
  const section = panel.getByRole("button", { name, exact: true });
  await expect(section).toHaveAttribute("aria-expanded", "false");
  await section.click();
}

test("until when it goes, whether it is a limit and how it is drawn are chosen on the page, and stay", async ({
  page,
}) => {
  const { goal, panel } = await openEditor(page, 2);
  const choose = (name: string, label: string) =>
    panel.getByRole("combobox", { name, exact: true }).selectOption({ label });

  // 105,000 in twelve days: 8,750 a day, so 271,250 by the end of March.
  await expect(goal.getByText("105.000", { exact: true }).first()).toBeVisible();
  await expect(goal.getByText("271.250", { exact: true }).first()).toBeVisible();
  // Beside the panel the days do not fit one by one: the last week goes until the 31st.
  const last = goal.getByRole("columnheader", { name: /31/ });
  await expect(last).toHaveCount(1);

  await openSection(panel, "Meta");
  await choose("Hasta cuándo", "La última fecha que llega");
  await expect(last).toHaveCount(0);
  await expect(goal.getByText(w.closes, { exact: true })).toHaveCount(0);
  await choose("Hasta cuándo", "Fin de mes");
  await expect(goal.getByText("Quedan", { exact: true })).toHaveCount(0);
  await panel
    .getByRole("group", { name: "La meta es", exact: true })
    .getByRole("button", { name: "No pasarse", exact: true })
    .click();
  await expect(goal.getByText("Quedan", { exact: true })).toBeVisible();

  await openSection(panel, "Dibujo");
  await choose("Forma", "En una barra");
  await expect(goal.getByRole("table")).toHaveCount(0);
  await expect(goal.getByText(w.soFar, { exact: true }).first()).toBeVisible();

  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await page.reload();
  await expect(goal.getByText("Quedan", { exact: true })).toBeVisible();
  await expect(goal.getByRole("table")).toHaveCount(0);
});

test("pointing at a date says how it was going, inside its card", async ({ page }) => {
  const { goal } = await openEditor(page, 2);
  const drawing = goal.locator("[data-plot-drawing]");
  const box = await drawing.boundingBox();
  await drawing.hover({ position: { x: (box?.width ?? 0) / 4, y: (box?.height ?? 0) / 2 } });
  await expect(goal.getByText(w.evenPace, { exact: true }).last()).toBeVisible();
  await expect(goal.getByText(w.sum, { exact: true })).toBeVisible();
});

test("one made before keeps its thin arc, and takes the new drawing if asked", async ({ page }) => {
  const { goal, panel } = await openEditor(page, 1);
  await expect(goal.getByRole("meter")).toHaveAttribute("aria-valuetext", /35,0/);
  await expect(goal.getByText("Faltan", { exact: true })).toHaveCount(0);
  await openSection(panel, "Dibujo");
  await panel
    .getByRole("combobox", { name: "Forma", exact: true })
    .selectOption({ label: "En una barra" });
  await expect(goal.getByText("Faltan", { exact: true })).toBeVisible();
  await expect(goal.getByText("195.000", { exact: true }).first()).toBeVisible();
});
