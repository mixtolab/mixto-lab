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
import {
  completarPrimerArranque,
  ESPACIO,
  enviarEspacioInicial,
  PROPIETARIO,
  salir,
} from "./helpers";

/**
 * Signing in with the identity provider, with the content policy in place (review, ADR 0058). The
 * provider is the fake one, and its sign-in screen is on another origin than its issuer, as the
 * standard allows. The person reaches that screen and comes back the same in all three cases: with
 * the page already ready, clicking before its scripts load and without JavaScript.
 *
 * Before the review, the start was a form that ended in a redirect to the provider. `form-action`
 * governs those redirects too: in the last two cases the browser blocked it and the click did
 * nothing.
 */

// This walkthrough runs against the installation that has an identity provider configured.
test.use({ baseURL: FLOWS_WITH_OIDC.url });
// In order and up to the first failure: after a failure the fake provider starts again with new
// keys, and the tests that follow would fail because of that and not because of what they test. For the
// same reason what gets in with this provider, in this installation, is all in this file.
test.describe.configure({ mode: "serial" });

const BOTON = "Continuar con la cuenta de tu organización";
/** The provider's sign-in screen, on another origin than its issuer (`127.0.0.1`). */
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
  // Someone is already signed in at the provider: on reaching its screen, it sends back to the app.
  proveedor.signInAs({
    sub: "ana-en-el-proveedor",
    email: PROPIETARIO.correo,
    emailVerified: true,
    name: PROPIETARIO.nombre,
  });
  // The account exists in the app (signing in with the provider does not create accounts) and
  // nobody is signed in.
  await completarPrimerArranque(page);
  await salir(page);
});

/** The return from the provider: the first time it asks for the account password to link it. */
async function esperarLaVuelta(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { name: "Enlaza tu cuenta" })).toBeVisible();
  await expect(page).toHaveURL(/\/login\/link$/);
}

test("entrar con el proveedor: se va a su pantalla en otro origen, se enlaza la cuenta y después se entra directo", async ({
  page,
}) => {
  // This installation's policy does not open forms to any outside origin.
  const entrada = await page.request.get("/login");
  expect(entrada.headers()["content-security-policy"]).toContain("; form-action 'self'; ");
  // The interstitial page brings a link to the provider, in case the browser does not follow the
  // header.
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
  // The start does not redirect: it responds with an app page that sends the person to the
  // provider.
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

  // Once linked, the next time signs in directly.
  await salir(page);
  await page.getByRole("button", { name: BOTON }).click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
  // Back returns to the sign-in screen, which with a session leads to the workspace: the
  // interstitial page is not left in the history and the form is not sent again.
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
  // The page scripts are held until the person has already come back from the provider: the click
  // arrives no matter what before the page is ready.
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
 * The account of whoever signs in only with the provider (review, ADR 0060; another change, ADR
 * 0117). They have no password to type: to see and close their sessions they confirm it is them
 * with the provider, which has to prove a new authentication. If the provider delivers an old one,
 * it goes back to the account with the warning and without seeing anything. If it proves it, it
 * goes back to the account with the same session, which gets a new token, and then closes the
 * others. Signing in with the provider does not count. It goes in this file because the fake
 * provider is only one for the whole run.
 */
const sesiones = (page: Page) => page.getByRole("list", { name: "Sesiones" }).getByRole("listitem");
const SESIONES = `/w/${ESPACIO.direccion}/settings/sessions`;
const CONFIRMAR_CON_EL_PROVEEDOR = "Confirmar con la cuenta de tu organización";
const HAY_QUE_CONFIRMAR = "Para ver y cerrar tus sesiones, primero confirma que eres tú.";

test("cuenta sin contraseña: confirma con el proveedor, que tiene que identificarla de nuevo, y cierra las demás", async ({
  page,
  browser,
}) => {
  // The first sign-in with the provider links the account, and asks for its password for that.
  await page.goto("/login");
  await page.getByRole("button", { name: BOTON }).click();
  await esperarLaVuelta(page);
  await page.getByLabel("Contraseña de tu cuenta").fill(PROPIETARIO.clave);
  await page.getByRole("button", { name: "Enlazar y entrar" }).click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
  // Another session of the same person, in another browser, also with the provider.
  const otro = await browser.newContext({ locale: "es-ES", baseURL: FLOWS_WITH_OIDC.url });
  const otraPagina = await otro.newPage();
  await otraPagina.goto("/login");
  await otraPagina.getByRole("button", { name: BOTON }).click();
  await otraPagina.waitForURL(`**/w/${ESPACIO.direccion}`);

  // From here on the account signs in only with the provider (the password row is removed by hand:
  // the screen has no way).
  await withDatabase(async (db) => {
    const owner = db.select({ id: user.id }).from(user).where(eq(user.email, PROPIETARIO.correo));
    await db
      .delete(account)
      .where(and(inArray(account.userId, owner), eq(account.providerId, "credential")));
  }, FLOWS_WITH_OIDC);

  // Just signed in with the provider, and even so does not see their sessions: signing in does not
  // count. The screen leaves the button to confirm with the provider, and no password field.
  await page.goto(SESIONES);
  await expect(page.getByText(HAY_QUE_CONFIRMAR)).toBeVisible();
  await expect(sesiones(page)).toHaveCount(0);
  await expect(page.getByLabel("Tu contraseña", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cerrar las demás sesiones" })).toHaveCount(0);
  await sinDesbordeHorizontal(page, "cuenta con el botón de confirmar con el proveedor");

  // A provider that does not ask to authenticate again and delivers the sign-in of eleven minutes
  // ago: it goes back to the account with the warning, without seeing anything.
  proveedor.tamper.ignoreReauth = true;
  proveedor.signInAs({
    sub: "ana-en-el-proveedor",
    email: PROPIETARIO.correo,
    emailVerified: true,
    name: PROPIETARIO.nombre,
    authenticatedAt: Math.floor(Date.now() / 1000) - 11 * 60,
  });
  await page.getByRole("button", { name: CONFIRMAR_CON_EL_PROVEEDOR }).click();
  await page.waitForURL(`**${SESIONES}?reauth=failed`);
  await expect(page.getByText("Tu proveedor de identidad no confirmó que eres tú.")).toBeVisible();
  await expect(sesiones(page)).toHaveCount(0);
  await sinDesbordeHorizontal(page, "cuenta con el aviso del proveedor");
  delete proveedor.tamper.ignoreReauth;

  // With a provider that does authenticate again, it goes back to the account with the same session,
  // which gets a new token: its cookie, copied before, no longer gets in, and no new session was
  // opened.
  const antes = (await page.context().cookies()).filter((c) => c.name.endsWith("session_token"));
  expect(antes).toHaveLength(1);
  await page.getByRole("button", { name: CONFIRMAR_CON_EL_PROVEEDOR }).click();
  await page.waitForURL((url) => url.pathname === SESIONES && url.search === "");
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

  // And closes the others, without typing anything.
  await page.getByRole("button", { name: "Cerrar las demás sesiones" }).click();
  await expect(page.getByText("Se cerró 1 sesión.")).toBeVisible();
  await expect(sesiones(page)).toHaveCount(1);
  await otraPagina.goto(`/w/${ESPACIO.direccion}`);
  await expect(otraPagina).toHaveURL(/\/login/);
  await otro.close();
});

test("confirming with the provider to create an agent's key goes back to that screen (ADR 0317)", async ({
  page,
}) => {
  await page.goto("/login");
  await page.getByRole("button", { name: BOTON }).click();
  await esperarLaVuelta(page);
  await page.getByLabel("Contraseña de tu cuenta").fill(PROPIETARIO.clave);
  await page.getByRole("button", { name: "Enlazar y entrar" }).click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);

  const agents = `/w/${ESPACIO.direccion}/settings/agents`;
  const create = page.getByRole("button", { name: "Crear clave" });
  await page.goto(agents);
  // The provider does not confirm: back to the same screen, with the notice and without the form.
  proveedor.tamper.ignoreReauth = true;
  proveedor.signInAs({
    sub: "ana-en-el-proveedor",
    email: PROPIETARIO.correo,
    emailVerified: true,
    name: PROPIETARIO.nombre,
    authenticatedAt: Math.floor(Date.now() / 1000) - 11 * 60,
  });
  await page.getByRole("button", { name: CONFIRMAR_CON_EL_PROVEEDOR }).click();
  await page.waitForURL(
    (url) => url.pathname === agents && url.search === "?connect=1&reauth=failed",
  );
  await expect(page.getByText("Tu proveedor de identidad no confirmó que eres tú.")).toBeVisible();
  await expect(create).toHaveCount(0);
  delete proveedor.tamper.ignoreReauth;

  await page.getByRole("button", { name: CONFIRMAR_CON_EL_PROVEEDOR }).click();
  await page.waitForURL((url) => url.pathname === agents && url.search === "?connect=1");
  await page.getByLabel("Nombre", { exact: true }).fill("Asistente de Ana");
  await create.click();
  await expect(page.getByLabel("Configuración", { exact: true })).toHaveValue(/Bearer mixto_key_/);
});

test("the first account is created with the provider of the installation, without a password", async ({
  page,
}) => {
  await resetInstallation(FLOWS_WITH_OIDC);
  await page.goto("/setup");
  await page.getByRole("button", { name: BOTON }).click();
  await expect(page.getByRole("heading", { name: "Ponle nombre a tu espacio" })).toBeVisible();
  await expect(page.getByText(PROPIETARIO.correo)).toBeVisible();
  // Nothing is created until the workspace has a name.
  const people = await withDatabase((db) => db.select({ id: user.id }).from(user), FLOWS_WITH_OIDC);
  expect(people).toEqual([]);
  await enviarEspacioInicial(page);
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);

  await salir(page);
  await page.getByRole("button", { name: BOTON }).click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
});
