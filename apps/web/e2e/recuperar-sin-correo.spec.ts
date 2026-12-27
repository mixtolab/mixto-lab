import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import {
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

  // La persona invitada queda con una sesión abierta en su navegador.
  const invitada = await browser.newContext({ locale: "es-ES" });
  const paginaInvitada = await invitada.newPage();
  await aceptarInvitacion(paginaInvitada, invitacion, INVITADO);

  // Desde otro equipo olvidó la clave: la pantalla le dice a quién pedirle el enlace.
  const otroEquipo = await browser.newContext({ locale: "es-ES" });
  const paginaOlvido = await otroEquipo.newPage();
  await paginaOlvido.goto("/login");
  await paginaOlvido.getByRole("link", { name: "¿Olvidaste tu contraseña?" }).click();
  await expect(
    paginaOlvido.getByRole("heading", { name: "Pide un enlace a quien administra tu espacio" }),
  ).toBeVisible();
  await expect(paginaOlvido.getByLabel("Correo")).toHaveCount(0);

  // La propietaria genera el enlace desde Ajustes, Miembros. Para sí misma no hay botón.
  await page.goto(`/w/${ESPACIO.direccion}/settings/members`);
  await expect(
    page.getByRole("button", {
      name: `Generar un enlace para que ${PROPIETARIO.nombre} elija otra contraseña`,
    }),
  ).toHaveCount(0);
  await page
    .getByRole("button", {
      name: `Generar un enlace para que ${INVITADO.nombre} elija otra contraseña`,
    })
    .click();
  const campo = page.getByLabel("Enlace para cambiar la contraseña");
  await expect(campo).toBeVisible();
  const enlace = await campo.inputValue();
  expect(enlace).toMatch(/\/reset-password\/[A-Za-z0-9_-]{43}$/);
  // El enlace se muestra una sola vez: al recargar ya no está.
  await page.reload();
  await expect(page.getByLabel("Enlace para cambiar la contraseña")).toHaveCount(0);

  // Abrir el enlace no lo gasta: se puede abrir dos veces antes de usarlo.
  await paginaOlvido.goto(enlace);
  await expect(paginaOlvido.getByText(INVITADO.correo)).toBeVisible();
  await elegirClaveNueva(paginaOlvido, enlace, CLAVE_NUEVA);

  // La sesión que tenía abierta ya no sirve.
  await paginaInvitada.goto(`/w/${ESPACIO.direccion}`);
  await expect(paginaInvitada).toHaveURL(/\/login/);

  // La clave de antes ya no entra; la nueva sí.
  await entrar(paginaOlvido, INVITADO);
  await expect(paginaOlvido.getByText("El correo o la contraseña no son correctos.")).toBeVisible();
  await entrar(paginaOlvido, { ...INVITADO, clave: CLAVE_NUEVA });
  await paginaOlvido.waitForURL(`**/w/${ESPACIO.direccion}`);

  // El enlace no sirve dos veces.
  const tercero = await browser.newContext({ locale: "es-ES" });
  await esperarEnlaceGastado(await tercero.newPage(), enlace);

  // Quedó en la auditoría: quién generó el enlace y que la persona cambió su contraseña.
  await page.goto(`/w/${ESPACIO.direccion}/settings/audit`);
  const filas = page.getByRole("paragraph");
  await expect(
    filas.filter({ hasText: /^Enlace de contraseña generado por un administrador$/ }),
  ).toHaveCount(1);
  await expect(filas.filter({ hasText: /^Contraseña cambiada con un enlace$/ })).toHaveCount(1);
  // Dos filas llevan a la invitada como autora: aceptó la invitación y cambió su contraseña.
  await expect(filas.filter({ hasText: `Por ${INVITADO.nombre}` })).toHaveCount(2);

  await tercero.close();
  await otroEquipo.close();
  await invitada.close();
});
