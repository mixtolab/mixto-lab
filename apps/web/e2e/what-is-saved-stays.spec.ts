/**
 * After saving, a form goes on showing what was saved. React empties a form when its action ends and a list
 * goes back to its first option: saving a second time stored that one, which nobody had chosen.
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import {
  abrirPersona,
  aceptarInvitacion,
  completarPrimerArranque,
  ESPACIO,
  enviarCuentaInicial,
  INVITADO,
  invitar,
} from "./helpers";

test.beforeEach(async () => {
  await resetInstallation();
});

test("los ajustes del espacio siguen mostrando lo guardado, y guardar otra vez no cambia nada", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await page.goto(`/w/${ESPACIO.direccion}/settings/general`);
  const t = es.forms.workspace;
  const chosen = {
    [t.timezone]: "America/Santiago",
    [t.locale]: "es",
    [t.formatLocale]: "es-CL",
    [t.currency]: "CLP",
    [t.weekStart]: "3",
  };
  for (const [label, value] of Object.entries(chosen))
    await page.getByLabel(label, { exact: true }).selectOption(value);
  const save = page.getByRole("button", { name: es.forms.save, exact: true });
  const saved = page.getByRole("status").filter({ hasText: es.forms.saved });
  const stays = async () => {
    for (const [label, value] of Object.entries(chosen))
      await expect.soft(page.getByLabel(label, { exact: true }), label).toHaveValue(value);
  };

  for (let time = 1; time <= 2; time += 1) {
    await save.click();
    await expect(saved).toBeVisible();
    await stays();
  }
  await page.reload();
  await stays();
});

test("el primer arranque con un error conserva lo que se eligió del espacio", async ({ page }) => {
  await enviarCuentaInicial(page);
  const t = es.forms.workspace;
  await page.getByLabel(t.currency).selectOption("CLP");
  // The formats are those of the computer, in one line until someone wants others.
  await page.getByRole("button", { name: t.looksChange }).click();
  await page.getByLabel(t.timezone).selectOption("America/Bogota");
  await page.getByLabel(t.formatLocale).selectOption("es-CO");
  await page.getByRole("button", { name: es.setup.submit }).click();
  await expect(page.locator('[aria-invalid="true"]').first()).toBeVisible();
  await expect.soft(page.getByLabel(t.currency)).toHaveValue("CLP");
  await expect.soft(page.getByLabel(t.timezone)).toHaveValue("America/Bogota");
  await expect.soft(page.getByLabel(t.formatLocale)).toHaveValue("es-CO");
});

test("el rol de un miembro sigue siendo el que se le dio", async ({ page, browser }) => {
  await completarPrimerArranque(page);
  const link = await invitar(page, INVITADO.correo, "Editor");
  const other = await (await browser.newContext()).newPage();
  await aceptarInvitacion(other, link, INVITADO);
  await other.context().close();
  await page.goto(`/w/${ESPACIO.direccion}/settings/members`);
  await abrirPersona(page, INVITADO);
  const role = page.getByLabel(es.settings.members.changeRole.replace("{name}", INVITADO.nombre));
  const before = await role.inputValue();
  await role.selectOption("viewer");
  await expect(role).toBeEnabled();
  await page.waitForLoadState("networkidle");
  expect(before).not.toBe("viewer");
  await expect.soft(role).toHaveValue("viewer");
  await page.reload();
  await abrirPersona(page, INVITADO);
  await expect(role).toHaveValue("viewer");
});
