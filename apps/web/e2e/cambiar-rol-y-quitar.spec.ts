import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import {
  abrirPersona,
  aceptarInvitacion,
  completarPrimerArranque,
  ESPACIO,
  entrar,
  INVITADO,
  invitar,
  PROPIETARIO,
} from "./helpers";

test.beforeEach(async () => {
  await resetInstallation();
});

test("cambiar un rol y quitar a un miembro: el permiso cambia en la petición siguiente y quitarlo corta su sesión", async ({
  page,
  browser,
}) => {
  await completarPrimerArranque(page);
  const enlace = await invitar(page, INVITADO.correo, "Administrador");

  const invitada = await browser.newContext({ locale: "es-ES" });
  const paginaInvitada = await invitada.newPage();
  await aceptarInvitacion(paginaInvitada, enlace, INVITADO);

  // As administrator sees the sections of the workspace in Settings, and its people.
  const secciones = paginaInvitada.getByRole("navigation", { name: "Secciones de ajustes" });
  await paginaInvitada.goto(`/w/${ESPACIO.direccion}/settings/members`);
  await expect(paginaInvitada.getByRole("heading", { name: "Personas" })).toBeVisible();
  await expect(secciones.getByRole("link", { name: "Personas" })).toBeVisible();

  // The owner lowers her role to viewer.
  await page.goto(`/w/${ESPACIO.direccion}/settings/members`);
  await abrirPersona(page, INVITADO);
  await page.getByLabel(`Cambiar el rol de ${INVITADO.nombre}`).selectOption({ label: "Lector" });
  // The change is sent just on choosing it: it is waited for the database to have it, not for the list
  // to show it.
  await expect(async () => {
    await page.reload();
    const fila = page.getByRole("listitem").filter({ hasText: INVITADO.correo });
    await expect(fila).toContainText("Lector", { timeout: 1000 });
  }).toPass();

  // On her next request Settings only has what is hers: she neither sees the sections of the
  // workspace nor can open them.
  await paginaInvitada.goto(`/w/${ESPACIO.direccion}/settings`);
  await expect(secciones.getByRole("link")).toHaveText(
    ["Tu cuenta", "Idioma y apariencia", "Sesiones"],
    { useInnerText: true },
  );
  await paginaInvitada.goto(`/w/${ESPACIO.direccion}/settings/members`);
  await expect(
    paginaInvitada.getByRole("heading", { name: "No tienes permiso para ver esto" }),
  ).toBeVisible();

  // The owner removes her, with a second confirmation.
  await page.reload();
  await abrirPersona(page, INVITADO);
  await page.getByRole("button", { name: "Quitar" }).click();
  await page.getByRole("button", { name: `Confirmar: quitar a ${INVITADO.nombre}` }).click();
  await expect(page.getByText(INVITADO.correo)).toHaveCount(0);

  // Her open session no longer works: the next request takes her to sign-in.
  await paginaInvitada.goto(`/w/${ESPACIO.direccion}`);
  await expect(paginaInvitada).toHaveURL(/\/login/);

  // Even if she signs in again with her password, she no longer belongs to the workspace.
  await entrar(paginaInvitada, INVITADO);
  await expect(
    paginaInvitada.getByRole("heading", { name: "No perteneces a ningún espacio" }),
  ).toBeVisible();
  await paginaInvitada.goto(`/w/${ESPACIO.direccion}`);
  await expect(
    paginaInvitada.getByRole("heading", { name: "No encontramos esta página" }),
  ).toBeVisible();

  // Each change was left in the audit, with its author: creating the workspace, inviting, changing the
  // role and removing.
  await page.goto(`/w/${ESPACIO.direccion}/settings/audit`);
  const filas = page.getByRole("paragraph");
  await expect(filas.filter({ hasText: /^Rol de un miembro cambiado$/ })).toHaveCount(1);
  await expect(filas.filter({ hasText: /^Miembro quitado$/ })).toHaveCount(1);
  await expect(filas.filter({ hasText: `Por ${PROPIETARIO.nombre}` })).toHaveCount(4);

  await invitada.close();
});
