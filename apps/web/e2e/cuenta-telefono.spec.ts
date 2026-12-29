import {
  cerrarSesionesDeUnMiembro,
  recorrerCuenta,
  sinDesbordeHorizontal,
  sinSesionYSoloProveedor,
} from "./cuenta";
import { resetInstallation } from "./db";
import { test } from "./fixtures";

/**
 * The account screen on a phone (390×844): the same walkthrough as on desktop, and on each screen
 * it is measured that nothing widens it (ADR 0060).
 */
test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("teléfono (390 px): confirmar con la contraseña, cerrar otra sesión y cambiar la contraseña, sin desplazarse de lado", async ({
  page,
  browser,
}) => {
  await recorrerCuenta(page, browser, (pantalla) => sinDesbordeHorizontal(page, pantalla));
});

test("teléfono (390 px): un administrador cierra las sesiones de un miembro, sin desplazarse de lado", async ({
  page,
  browser,
}) => {
  await cerrarSesionesDeUnMiembro(page, browser, (pantalla) =>
    sinDesbordeHorizontal(page, pantalla),
  );
});

test("teléfono (390 px): sin sesión vuelve a la cuenta, y la cuenta de quien entra solo con el proveedor", async ({
  page,
  browser,
}) => {
  await sinSesionYSoloProveedor(page, browser, (pantalla) => sinDesbordeHorizontal(page, pantalla));
});
