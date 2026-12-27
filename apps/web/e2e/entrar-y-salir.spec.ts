import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO, entrar, PROPIETARIO, salir } from "./helpers";

test.beforeEach(async () => {
  await resetInstallation();
});

test("entrar y salir: sin sesión no se ve el espacio, con la clave correcta se entra y al salir se cierra", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await salir(page);

  // Sin sesión, el espacio no se abre: lleva a la pantalla de entrada.
  await page.goto(`/w/${ESPACIO.direccion}`);
  await expect(page).toHaveURL(/\/login/);

  // Una clave equivocada no entra y no revela si el correo existe.
  await entrar(page, { ...PROPIETARIO, clave: "una-clave-equivocada-99" });
  await expect(page.locator("#login-error")).toHaveText(
    "El correo o la contraseña no son correctos.",
  );
  await expect(page).toHaveURL(/\/login/);

  // La clave correcta entra al espacio.
  await entrar(page, PROPIETARIO);
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
  await expect(
    page.getByRole("heading", { name: `Te damos la bienvenida a ${ESPACIO.nombre}` }),
  ).toBeVisible();

  // Salir cierra la sesión de verdad: volver atrás no abre el espacio.
  await salir(page);
  await page.goto(`/w/${ESPACIO.direccion}/settings/members`);
  await expect(page).toHaveURL(/\/login/);
});

test("entrar y salir: diez intentos fallidos seguidos bloquean el siguiente, aun con la clave correcta", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await salir(page);

  for (let intento = 1; intento <= 10; intento += 1) {
    await entrar(page, { ...PROPIETARIO, clave: `clave-equivocada-${intento}` });
    await expect(page.locator("#login-error")).toHaveText(
      "El correo o la contraseña no son correctos.",
    );
  }

  await entrar(page, PROPIETARIO);
  await expect(page.locator("#login-error")).toContainText("Demasiados intentos fallidos");
  await expect(page).toHaveURL(/\/login/);
});
