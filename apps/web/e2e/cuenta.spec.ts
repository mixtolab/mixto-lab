import {
  cerrarSesionesDeUnMiembro,
  recorrerCuenta,
  sinDesbordeHorizontal,
  sinSesionYSoloProveedor,
} from "./cuenta";
import { resetInstallation } from "./db";
import { test } from "./fixtures";

/** La pantalla de cuenta en escritorio (ADR 0060; otro cambio, ADR 0117). El mismo recorrido va en teléfono. */
test.beforeEach(async () => {
  await resetInstallation();
});

test("cuenta: confirmar con la contraseña para ver las sesiones, cerrar otra desde la lista y cambiar la contraseña con la actual, que cierra las demás y deja esta", async ({
  page,
  browser,
}) => {
  await recorrerCuenta(page, browser, (pantalla) => sinDesbordeHorizontal(page, pantalla));
});

test("cuenta: un administrador cierra las sesiones de un miembro, que sigue en el espacio", async ({
  page,
  browser,
}) => {
  await cerrarSesionesDeUnMiembro(page, browser, (pantalla) =>
    sinDesbordeHorizontal(page, pantalla),
  );
});

test("cuenta: sin sesión lleva a entrar y vuelve a la cuenta; entrar no basta para ver las sesiones, la confirmación vence, y quien entra solo con el proveedor ve qué salida tiene", async ({
  page,
  browser,
}) => {
  await sinSesionYSoloProveedor(page, browser, (pantalla) => sinDesbordeHorizontal(page, pantalla));
});
