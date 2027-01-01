import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import {
  aceptarInvitacion,
  completarPrimerArranque,
  ESPACIO,
  enElInicio,
  INVITADO,
  invitar,
  PROPIETARIO,
} from "./helpers";

test.beforeEach(async () => {
  await resetInstallation();
});

test("invitar y aceptar: la invitada crea su cuenta con el enlace, entra con su rol y el enlace no sirve dos veces", async ({
  page,
  browser,
}) => {
  await completarPrimerArranque(page);
  const enlace = await invitar(page, INVITADO.correo, "Editor");

  // It stays pending, with its role and its expiry.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Invitaciones pendientes" })).toBeVisible();
  await expect(page.getByText(INVITADO.correo)).toBeVisible();

  // The invited person opens the link from their own browser.
  const invitada = await browser.newContext({ locale: "es-ES" });
  const paginaInvitada = await invitada.newPage();
  await paginaInvitada.goto(enlace);
  await expect(
    paginaInvitada.getByRole("heading", {
      name: `${PROPIETARIO.nombre} te invitó a ${ESPACIO.nombre}`,
    }),
  ).toBeVisible();
  await expect(
    paginaInvitada.getByText(
      "Entras como editor: puedes preparar los datos, y crear y cambiar páginas.",
    ),
  ).toBeVisible();
  await expect(paginaInvitada.getByLabel("Correo")).toHaveValue(INVITADO.correo);
  await aceptarInvitacion(paginaInvitada, enlace, INVITADO);
  await enElInicio(paginaInvitada, INVITADO);

  // Appears among the members with the invited role and is no longer pending.
  await page.goto(`/w/${ESPACIO.direccion}/settings/members`);
  const fila = page.getByRole("listitem").filter({ hasText: INVITADO.correo });
  await expect(fila.filter({ hasText: "Editor" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Invitaciones pendientes" })).toHaveCount(0);

  // The link served once: another person who opens it does not get in.
  const otra = await browser.newContext({ locale: "es-ES" });
  const paginaOtra = await otra.newPage();
  await paginaOtra.goto(enlace);
  await expect(paginaOtra.getByRole("heading", { name: "Este enlace ya no sirve" })).toBeVisible();

  await invitada.close();
  await otra.close();
});
