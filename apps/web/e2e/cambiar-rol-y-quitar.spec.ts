import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import {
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

  // Como administradora ve los ajustes y la lista de miembros.
  const ajustes = paginaInvitada.getByRole("link", { name: "Ajustes" }).first();
  await expect(ajustes).toBeVisible();
  await paginaInvitada.goto(`/w/${ESPACIO.direccion}/settings/members`);
  await expect(paginaInvitada.getByRole("heading", { name: "Miembros" })).toBeVisible();

  // La propietaria le baja el rol a lector.
  await page.goto(`/w/${ESPACIO.direccion}/settings/members`);
  await page.getByLabel(`Cambiar el rol de ${INVITADO.nombre}`).selectOption({ label: "Lector" });
  // El cambio se manda solo al elegirlo: se espera a que la base lo tenga, no a que la lista lo muestre.
  await expect(async () => {
    await page.reload();
    await expect(page.getByLabel(`Cambiar el rol de ${INVITADO.nombre}`)).toHaveValue("viewer");
  }).toPass();

  // En su petición siguiente ya no ve los ajustes ni puede abrirlos.
  await paginaInvitada.goto(`/w/${ESPACIO.direccion}`);
  await expect(paginaInvitada.getByRole("link", { name: "Ajustes" })).toHaveCount(0);
  await paginaInvitada.goto(`/w/${ESPACIO.direccion}/settings/members`);
  await expect(
    paginaInvitada.getByRole("heading", { name: "No tienes permiso para ver esto" }),
  ).toBeVisible();

  // La propietaria la quita, con una segunda confirmación.
  await page.reload();
  await page.getByRole("button", { name: "Quitar" }).click();
  await page.getByRole("button", { name: `Confirmar: quitar a ${INVITADO.nombre}` }).click();
  await expect(page.getByText(INVITADO.correo)).toHaveCount(0);

  // Su sesión abierta ya no sirve: la petición siguiente la lleva a entrar.
  await paginaInvitada.goto(`/w/${ESPACIO.direccion}`);
  await expect(paginaInvitada).toHaveURL(/\/login/);

  // Aunque vuelva a entrar con su clave, ya no pertenece al espacio.
  await entrar(paginaInvitada, INVITADO);
  await expect(
    paginaInvitada.getByRole("heading", { name: "No perteneces a ningún espacio" }),
  ).toBeVisible();
  await paginaInvitada.goto(`/w/${ESPACIO.direccion}`);
  await expect(
    paginaInvitada.getByRole("heading", { name: "No encontramos esta página" }),
  ).toBeVisible();

  // Cada cambio quedó en la auditoría, con su autora: crear el espacio, invitar, cambiar el rol y quitar.
  await page.goto(`/w/${ESPACIO.direccion}/settings/audit`);
  const filas = page.getByRole("paragraph");
  await expect(filas.filter({ hasText: /^Rol de un miembro cambiado$/ })).toHaveCount(1);
  await expect(filas.filter({ hasText: /^Miembro quitado$/ })).toHaveCount(1);
  await expect(filas.filter({ hasText: `Por ${PROPIETARIO.nombre}` })).toHaveCount(4);

  await invitada.close();
});
