import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import {
  abrirPersona,
  aceptarInvitacion,
  completarPrimerArranque,
  ESPACIO,
  elegirClaveNueva,
  entrar,
  esperarEnlaceGastado,
  INVITADO,
  invitar,
  PROPIETARIO,
} from "./helpers";

const CLAVE_NUEVA = "clave-nueva-inventada-333";

test.beforeEach(async () => {
  await resetInstallation();
});

test("recuperar la contraseña sin correo: quien administra genera el enlace, sirve una vez y cierra las sesiones", async ({
  page,
  browser,
}) => {
  await completarPrimerArranque(page);
  const invitacion = await invitar(page, INVITADO.correo, "Lector");

  // The invited person is left with an open session in their browser.
  const invitada = await browser.newContext({ locale: "es-ES" });
  const paginaInvitada = await invitada.newPage();
  await aceptarInvitacion(paginaInvitada, invitacion, INVITADO);

  // From another machine they forgot the password: the screen tells them whom to ask for the link.
  const otroEquipo = await browser.newContext({ locale: "es-ES" });
  const paginaOlvido = await otroEquipo.newPage();
  await paginaOlvido.goto("/login");
  await paginaOlvido.getByRole("link", { name: "¿Olvidaste tu contraseña?" }).click();
  await expect(
    paginaOlvido.getByRole("heading", { name: "Pide un enlace a quien administra tu espacio" }),
  ).toBeVisible();
  await expect(paginaOlvido.getByLabel("Correo")).toHaveCount(0);

  // The owner generates the link from Settings, People. For herself there is no button.
  await page.goto(`/w/${ESPACIO.direccion}/settings/members`);
  await expect(
    page.getByRole("button", {
      name: `Generar un enlace para que ${PROPIETARIO.nombre} elija otra contraseña`,
    }),
  ).toHaveCount(0);
  await abrirPersona(page, INVITADO);
  await page
    .getByRole("button", {
      name: `Generar un enlace para que ${INVITADO.nombre} elija otra contraseña`,
    })
    .click();
  const campo = page.getByLabel("Enlace para cambiar la contraseña");
  await expect(campo).toBeVisible();
  const enlace = await campo.inputValue();
  expect(enlace).toMatch(/\/reset-password\/[A-Za-z0-9_-]{43}$/);
  // The link is shown only once: on reloading it is gone.
  await page.reload();
  await expect(page.getByLabel("Enlace para cambiar la contraseña")).toHaveCount(0);

  // Opening the link does not spend it: it can be opened twice before using it.
  await paginaOlvido.goto(enlace);
  await expect(paginaOlvido.getByText(INVITADO.correo)).toBeVisible();
  await elegirClaveNueva(paginaOlvido, enlace, CLAVE_NUEVA);

  // The session they had open no longer works.
  await paginaInvitada.goto(`/w/${ESPACIO.direccion}`);
  await expect(paginaInvitada).toHaveURL(/\/login/);

  // The earlier password no longer gets in; the new one does.
  await entrar(paginaOlvido, INVITADO);
  await expect(paginaOlvido.getByText("El correo o la contraseña no son correctos.")).toBeVisible();
  await entrar(paginaOlvido, { ...INVITADO, clave: CLAVE_NUEVA });
  await paginaOlvido.waitForURL(`**/w/${ESPACIO.direccion}`);

  // The link does not serve twice.
  const tercero = await browser.newContext({ locale: "es-ES" });
  await esperarEnlaceGastado(await tercero.newPage(), enlace);

  // It was left in the audit: who generated the link and that the person changed their password.
  await page.goto(`/w/${ESPACIO.direccion}/settings/audit`);
  const filas = page.getByRole("paragraph");
  await expect(
    filas.filter({ hasText: /^Enlace de contraseña generado por un administrador$/ }),
  ).toHaveCount(1);
  await expect(filas.filter({ hasText: /^Contraseña cambiada con un enlace$/ })).toHaveCount(1);
  // Two rows carry the invited person as author: they accepted the invitation and changed their
  // password.
  await expect(filas.filter({ hasText: `Por ${INVITADO.nombre}` })).toHaveCount(2);

  await tercero.close();
  await otroEquipo.close();
  await invitada.close();
});
