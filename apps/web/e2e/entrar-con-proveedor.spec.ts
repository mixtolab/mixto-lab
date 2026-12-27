import { account, session, user } from "@mixto/db";
import { and, eq, inArray } from "drizzle-orm";
import {
  type FakeProvider,
  startFakeOidcProvider,
} from "../src/server/auth/testing/fake-oidc-provider";
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation, withDatabase } from "./db";
import {
  FLOWS_OIDC_AUTHORIZATION_HOST,
  FLOWS_OIDC_CLIENT_ID,
  FLOWS_OIDC_CLIENT_SECRET,
  FLOWS_OIDC_PORT,
  FLOWS_WITH_OIDC,
} from "./env";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO, PROPIETARIO, salir } from "./helpers";

/**
 * Entrar con el proveedor de identidad, con la política de contenido puesta (revisión,
 * ADR 0058). El proveedor es el de mentira, y su pantalla de entrada está en otro origen que su
 * emisor, como permite el estándar. La persona llega a esa pantalla y vuelve igual en los tres
 * casos: con la página ya lista, haciendo clic antes de que sus scripts carguen y sin JavaScript.
 *
 * Antes de la revisión, el inicio era un formulario que terminaba en una redirección al
 * proveedor. `form-action` rige también esas redirecciones: en los dos últimos casos el navegador
 * la bloqueaba y el clic no hacía nada.
 */

// Este recorrido corre contra la instalación que tiene un proveedor de identidad configurado.
test.use({ baseURL: FLOWS_WITH_OIDC.url });
// En orden y hasta la primera falla: tras una falla el proveedor de mentira vuelve a partir con
// llaves nuevas, y las pruebas que siguen fallarían por eso y no por lo que prueban.
test.describe.configure({ mode: "serial" });

const BOTON = "Entrar con la cuenta de tu organización";
/** La pantalla de entrada del proveedor, en otro origen que su emisor (`127.0.0.1`). */
const PANTALLA_DEL_PROVEEDOR = `http://${FLOWS_OIDC_AUTHORIZATION_HOST}:${FLOWS_OIDC_PORT}/authorize`;

let proveedor: FakeProvider;

test.beforeAll(async () => {
  proveedor = await startFakeOidcProvider({
    port: FLOWS_OIDC_PORT,
    clientId: FLOWS_OIDC_CLIENT_ID,
    clientSecret: FLOWS_OIDC_CLIENT_SECRET,
    authorizationHost: FLOWS_OIDC_AUTHORIZATION_HOST,
  });
});
test.afterAll(async () => {
  await proveedor.close();
});
test.beforeEach(async ({ page }) => {
  await resetInstallation(FLOWS_WITH_OIDC);
  proveedor.reset();
  // En el proveedor ya hay alguien dentro: al llegar a su pantalla, devuelve a la app.
  proveedor.signInAs({
    sub: "ana-en-el-proveedor",
    email: PROPIETARIO.correo,
    emailVerified: true,
    name: PROPIETARIO.nombre,
  });
  // La cuenta existe en la app (entrar con el proveedor no crea cuentas) y nadie está dentro.
  await completarPrimerArranque(page);
  await salir(page);
});

/** La vuelta del proveedor: la primera vez pide la contraseña de la cuenta para enlazarla. */
async function esperarLaVuelta(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { name: "Enlaza tu cuenta" })).toBeVisible();
  await expect(page).toHaveURL(/\/login\/link$/);
}

test("entrar con el proveedor: se va a su pantalla en otro origen, se enlaza la cuenta y después se entra directo", async ({
  page,
}) => {
  // La política de esta instalación no abre los formularios a ningún origen de afuera.
  const entrada = await page.request.get("/login");
  expect(entrada.headers()["content-security-policy"]).toContain("; form-action 'self'; ");
  // La página de paso trae un enlace al proveedor, por si el navegador no sigue la cabecera.
  const paso = await page.request.post("/api/auth/oidc/start", { form: { next: "/" } });
  expect(paso.status()).toBe(200);
  expect(await paso.text()).toMatch(
    new RegExp(
      `<a href="${PANTALLA_DEL_PROVEEDOR}\\?[^"]+">Continuar a tu proveedor de identidad</a>`,
    ),
  );

  await page.goto("/login");
  const inicio = page.waitForResponse((r) => r.url().endsWith("/api/auth/oidc/start"));
  const llegada = page.waitForRequest((r) => r.url().startsWith(PANTALLA_DEL_PROVEEDOR));
  await page.getByRole("button", { name: BOTON }).click();
  // El inicio no redirige: responde una página de la app que manda a la persona al proveedor.
  const respuesta = await inicio;
  expect(respuesta.status()).toBe(200);
  expect(await respuesta.headerValue("refresh")).toMatch(
    new RegExp(`^0;url=${PANTALLA_DEL_PROVEEDOR}\\?`),
  );
  expect(await respuesta.headerValue("cache-control")).toBe("no-store");
  await llegada;

  await esperarLaVuelta(page);
  await page.getByLabel("Contraseña de tu cuenta").fill(PROPIETARIO.clave);
  await page.getByRole("button", { name: "Enlazar y entrar" }).click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);

  // Ya enlazada, la vez siguiente entra directo.
  await salir(page);
  await page.getByRole("button", { name: BOTON }).click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
  // Atrás vuelve a la pantalla de entrada, que con sesión lleva al espacio: la página de paso no
  // queda en el historial y el formulario no se manda de nuevo.
  const reenvios: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") reenvios.push(request.url());
  });
  await page.goBack();
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
  expect(reenvios).toEqual([]);
});

test("entrar con el proveedor haciendo clic antes de que carguen los scripts de la página", async ({
  page,
  context,
}) => {
  // Los scripts de la página quedan retenidos hasta que la persona ya volvió del proveedor: el
  // clic llega sí o sí antes de que la página esté lista.
  let soltar: () => void = () => {};
  const retenidos = new Promise<void>((resolve) => {
    soltar = resolve;
  });
  await context.route("**/_next/static/**/*.js", async (route) => {
    await retenidos;
    await route.continue();
  });
  try {
    await page.goto("/login", { waitUntil: "commit" });
    await page.getByRole("button", { name: BOTON }).click();
    await esperarLaVuelta(page);
  } finally {
    soltar();
  }
});

test("entrar con el proveedor sin JavaScript", async ({ browser }) => {
  const sinJavaScript = await browser.newContext({
    baseURL: FLOWS_WITH_OIDC.url,
    locale: "es-ES",
    javaScriptEnabled: false,
  });
  try {
    const pagina = await sinJavaScript.newPage();
    await pagina.goto("/login");
    await pagina.getByRole("button", { name: BOTON }).click();
    await esperarLaVuelta(pagina);
  } finally {
    await sinJavaScript.close();
  }
});

/**
 * La cuenta de quien entra solo con el proveedor (revisión, ADR 0060; otro cambio, ADR 0117). No
 * tiene contraseña que escribir: para ver y cerrar sus sesiones confirma que es ella con el
 * proveedor, que tiene que demostrar una identificación nueva. Si el proveedor entrega una vieja,
 * vuelve a la cuenta con el aviso y sin ver nada. Si la demuestra, vuelve a la cuenta con la misma
 * sesión, que estrena token, y entonces cierra las demás. Entrar con el proveedor no cuenta. Va en
 * este archivo porque el proveedor de mentira es uno solo para toda la corrida.
 */
const sesiones = (page: Page) =>
  page
    .getByRole("heading", { name: "Sesiones abiertas" })
    .locator("xpath=../..")
    .getByRole("listitem");
const CONFIRMAR_CON_EL_PROVEEDOR = "Confirmar con la cuenta de tu organización";
const HAY_QUE_CONFIRMAR = "Para ver y cerrar tus sesiones, primero confirma que eres tú.";

test("cuenta sin contraseña: confirma con el proveedor, que tiene que identificarla de nuevo, y cierra las demás", async ({
  page,
  browser,
}) => {
  // La primera entrada con el proveedor enlaza la cuenta, y pide su contraseña para eso.
  await page.goto("/login");
  await page.getByRole("button", { name: BOTON }).click();
  await esperarLaVuelta(page);
  await page.getByLabel("Contraseña de tu cuenta").fill(PROPIETARIO.clave);
  await page.getByRole("button", { name: "Enlazar y entrar" }).click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
  // Otra sesión de la misma persona, en otro navegador, también con el proveedor.
  const otro = await browser.newContext({ locale: "es-ES", baseURL: FLOWS_WITH_OIDC.url });
  const otraPagina = await otro.newPage();
  await otraPagina.goto("/login");
  await otraPagina.getByRole("button", { name: BOTON }).click();
  await otraPagina.waitForURL(`**/w/${ESPACIO.direccion}`);

  // Desde aquí la cuenta entra solo con el proveedor (la fila de contraseña se quita a mano: la
  // pantalla no tiene cómo).
  await withDatabase(async (db) => {
    const owner = db.select({ id: user.id }).from(user).where(eq(user.email, PROPIETARIO.correo));
    await db
      .delete(account)
      .where(and(inArray(account.userId, owner), eq(account.providerId, "credential")));
  }, FLOWS_WITH_OIDC);

  // Acaba de entrar con el proveedor, y aun así no ve sus sesiones: entrar no cuenta. La pantalla
  // deja el botón para confirmar con el proveedor, y ningún campo de contraseña.
  await page.goto("/account");
  await expect(page.getByText(HAY_QUE_CONFIRMAR)).toBeVisible();
  await expect(sesiones(page)).toHaveCount(0);
  await expect(page.getByLabel("Tu contraseña", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cerrar las demás sesiones" })).toHaveCount(0);
  await sinDesbordeHorizontal(page, "cuenta con el botón de confirmar con el proveedor");

  // Un proveedor que no pide identificarse de nuevo y entrega la entrada de hace once minutos:
  // vuelve a la cuenta con el aviso, sin ver nada.
  proveedor.tamper.ignoreReauth = true;
  proveedor.signInAs({
    sub: "ana-en-el-proveedor",
    email: PROPIETARIO.correo,
    emailVerified: true,
    name: PROPIETARIO.nombre,
    authenticatedAt: Math.floor(Date.now() / 1000) - 11 * 60,
  });
  await page.getByRole("button", { name: CONFIRMAR_CON_EL_PROVEEDOR }).click();
  await page.waitForURL("**/account?reauth=failed");
  await expect(page.getByText("Tu proveedor de identidad no confirmó que eres tú.")).toBeVisible();
  await expect(sesiones(page)).toHaveCount(0);
  await sinDesbordeHorizontal(page, "cuenta con el aviso del proveedor");
  delete proveedor.tamper.ignoreReauth;

  // Con un proveedor que sí identifica de nuevo, vuelve a la cuenta con la misma sesión, que estrena
  // token: su cookie, copiada antes, ya no entra, y no se abrió ninguna sesión nueva.
  const antes = (await page.context().cookies()).filter((c) => c.name.endsWith("session_token"));
  expect(antes).toHaveLength(1);
  await page.getByRole("button", { name: CONFIRMAR_CON_EL_PROVEEDOR }).click();
  await page.waitForURL((url) => url.pathname === "/account" && url.search === "");
  await expect(sesiones(page)).toHaveCount(2);
  await expect(sesiones(page).first()).toContainText("Esta sesión");
  const copia = await browser.newContext({ locale: "es-ES", baseURL: FLOWS_WITH_OIDC.url });
  await copia.addCookies(antes);
  const conLaDeAntes = await copia.newPage();
  await conLaDeAntes.goto(`/w/${ESPACIO.direccion}`);
  await expect(conLaDeAntes).toHaveURL(/\/login/);
  await copia.close();
  const marcadas = await withDatabase(async (db) => {
    const owner = db.select({ id: user.id }).from(user).where(eq(user.email, PROPIETARIO.correo));
    return db
      .select({ identifiedAt: session.identifiedAt })
      .from(session)
      .where(inArray(session.userId, owner));
  }, FLOWS_WITH_OIDC);
  expect(marcadas).toHaveLength(2);
  expect(marcadas.filter((s) => s.identifiedAt !== null)).toHaveLength(1);

  // Y cierra las demás, sin escribir nada.
  await page.getByRole("button", { name: "Cerrar las demás sesiones" }).click();
  await expect(page.getByText("Se cerró 1 sesión.")).toBeVisible();
  await expect(sesiones(page)).toHaveCount(1);
  await otraPagina.goto(`/w/${ESPACIO.direccion}`);
  await expect(otraPagina).toHaveURL(/\/login/);
  await otro.close();
});
