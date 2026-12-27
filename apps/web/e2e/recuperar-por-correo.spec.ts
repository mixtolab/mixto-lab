import { type FakeSmtpServer, startFakeSmtpServer } from "@mixto/platform/testing/smtp";
import { resetInstallation } from "./db";
import { FLOWS_MAIL_FROM, FLOWS_SMTP_PORT, FLOWS_WITH_MAIL } from "./env";
import { expect, type Page, test } from "./fixtures";
import {
  completarPrimerArranque,
  ESPACIO,
  elegirClaveNueva,
  entrar,
  esperarEnlaceGastado,
  PROPIETARIO,
  salir,
} from "./helpers";

const CLAVE_NUEVA = "clave-nueva-inventada-444";
const AVISO = "Revisa tu correo";

// Este recorrido corre contra la segunda instalación, la que tiene correo configurado.
test.use({ baseURL: FLOWS_WITH_MAIL.url });

let correo: FakeSmtpServer;

test.beforeAll(async () => {
  correo = await startFakeSmtpServer({ port: FLOWS_SMTP_PORT });
});
test.afterAll(async () => {
  await correo.close();
});
test.beforeEach(async () => {
  await resetInstallation(FLOWS_WITH_MAIL);
  correo.messages.length = 0;
});

async function pedirEnlace(page: Page, direccion: string) {
  await page.goto("/login");
  await page.getByRole("link", { name: "¿Olvidaste tu contraseña?" }).click();
  await expect(page.getByRole("heading", { name: "Recuperar la contraseña" })).toBeVisible();
  await page.getByLabel("Correo").fill(direccion);
  await page.getByRole("button", { name: "Enviar enlace" }).click();
  const aviso = page.getByRole("status").filter({ hasText: AVISO });
  await expect(aviso).toBeVisible();
  return aviso.textContent();
}

test("recuperar la contraseña por correo: la respuesta no dice si la cuenta existe y el enlace llega, sirve una vez y cierra las sesiones", async ({
  page,
  browser,
}) => {
  await completarPrimerArranque(page);

  // Con correo configurado, quien administra no genera enlaces a mano.
  await page.goto(`/w/${ESPACIO.direccion}/settings/members`);
  await expect(page.getByRole("button", { name: /Generar un enlace/ })).toHaveCount(0);

  // Desde otro equipo: pedir por un correo que no tiene cuenta y por uno que sí dice lo mismo.
  const otroEquipo = await browser.newContext({ locale: "es-ES", baseURL: FLOWS_WITH_MAIL.url });
  const pagina = await otroEquipo.newPage();
  const respuestaSinCuenta = await pedirEnlace(pagina, "nadie@ejemplo.test");
  const respuestaConCuenta = await pedirEnlace(pagina, PROPIETARIO.correo);
  expect(respuestaConCuenta).toBe(respuestaSinCuenta);

  // Llega un solo correo, a la dueña de la cuenta, con el enlace de esta instalación.
  const [mensaje] = await correo.waitForMessages(1);
  expect(correo.messages).toHaveLength(1);
  expect(mensaje?.envelopeTo).toEqual([PROPIETARIO.correo]);
  expect(mensaje?.envelopeFrom).toBe(FLOWS_MAIL_FROM);
  expect(mensaje?.text).toContain(PROPIETARIO.nombre);
  const enlace = /http:\/\/localhost:\d+\/reset-password\/[A-Za-z0-9_-]{43}/.exec(
    mensaje?.text ?? "",
  )?.[0];
  expect(enlace?.startsWith(`${FLOWS_WITH_MAIL.url}/reset-password/`)).toBe(true);
  if (!enlace) throw new Error("El correo no trae el enlace");

  await elegirClaveNueva(pagina, enlace, CLAVE_NUEVA);

  // Llega el aviso de que la contraseña cambió, y ese no trae ningún enlace para cambiarla.
  const mensajes = await correo.waitForMessages(2);
  expect(mensajes[1]?.envelopeTo).toEqual([PROPIETARIO.correo]);
  expect(mensajes[1]?.text).not.toContain("/reset-password/");

  // La sesión que estaba abierta se cerró.
  await page.goto(`/w/${ESPACIO.direccion}`);
  await expect(page).toHaveURL(/\/login/);

  // La clave de antes ya no entra; la nueva sí. El enlace no sirve dos veces.
  await entrar(pagina, PROPIETARIO);
  await expect(pagina.getByText("El correo o la contraseña no son correctos.")).toBeVisible();
  await entrar(pagina, { ...PROPIETARIO, clave: CLAVE_NUEVA });
  await pagina.waitForURL(`**/w/${ESPACIO.direccion}`);
  await esperarEnlaceGastado(page, enlace);

  // Quedó en la auditoría: el pedido, sin autor, y el cambio, hecho por la dueña de la cuenta.
  await pagina.goto(`/w/${ESPACIO.direccion}/settings/audit`);
  const filas = pagina.getByRole("paragraph");
  await expect(
    filas.filter({ hasText: /^Recuperación de contraseña pedida por correo$/ }),
  ).toHaveCount(1);
  await expect(filas.filter({ hasText: /^Contraseña cambiada con un enlace$/ })).toHaveCount(1);

  await salir(pagina);
  await otroEquipo.close();
});
