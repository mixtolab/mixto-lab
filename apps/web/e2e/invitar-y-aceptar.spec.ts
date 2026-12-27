import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { aceptarInvitacion, completarPrimerArranque, ESPACIO, INVITADO, invitar } from "./helpers";

test.beforeEach(async () => {
  await resetInstallation();
});

test("invitar y aceptar: la invitada crea su cuenta con el enlace, entra con su rol y el enlace no sirve dos veces", async ({
  page,
  browser,
}) => {
  await completarPrimerArranque(page);
  const enlace = await invitar(page, INVITADO.correo, "Editor");

  // Queda pendiente, con su rol y su vencimiento.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Invitaciones pendientes" })).toBeVisible();
  await expect(page.getByText(INVITADO.correo)).toBeVisible();

  // La persona invitada abre el enlace desde su propio navegador.
  const invitada = await browser.newContext({ locale: "es-ES" });
  const paginaInvitada = await invitada.newPage();
  await paginaInvitada.goto(enlace);
  await expect(
    paginaInvitada.getByRole("heading", { name: `Invitación a ${ESPACIO.nombre}` }),
  ).toBeVisible();
  await expect(
    paginaInvitada.getByText(`Te invitaron como Editor con el correo ${INVITADO.correo}`),
  ).toBeVisible();
  await aceptarInvitacion(paginaInvitada, enlace, INVITADO);
  await expect(
    paginaInvitada.getByRole("heading", { name: `Te damos la bienvenida a ${ESPACIO.nombre}` }),
  ).toBeVisible();

  // Aparece entre los miembros con el rol invitado y ya no queda pendiente.
  await page.goto(`/w/${ESPACIO.direccion}/settings/members`);
  const fila = page.getByRole("listitem").filter({ hasText: INVITADO.correo });
  await expect(fila.filter({ hasText: "Editor" })).toBeVisible();
  await expect(page.getByText("No hay invitaciones pendientes.")).toBeVisible();

  // El enlace sirvió una vez: otra persona que lo abra no entra.
  const otra = await browser.newContext({ locale: "es-ES" });
  const paginaOtra = await otra.newPage();
  await paginaOtra.goto(enlace);
  await expect(paginaOtra.getByRole("heading", { name: "Este enlace ya no sirve" })).toBeVisible();

  await invitada.close();
  await otra.close();
});
