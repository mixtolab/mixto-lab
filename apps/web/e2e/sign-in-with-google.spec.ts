import { user } from "@mixto/db";
import type { FakeProvider } from "../src/server/auth/testing/fake-oidc-provider";
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation, withDatabase } from "./db";
import { FLOWS_GOOGLE_CLIENT_ID, FLOWS_GOOGLE_CLIENT_SECRET, FLOWS_WITH_OIDC } from "./env";
import { expect, type Page, test } from "./fixtures";
import { conGoogle, startFakeGoogle } from "./google";
import {
  abrirSeccion,
  completarPrimerArranque,
  ESPACIO,
  INVITADO,
  invitar,
  PROPIETARIO,
  salir,
} from "./helpers";

/**
 * Several ways in at once, and the owner putting one from the app (ADR 0383). The installation
 * already has the provider of its variables; Google is set up in Settings, without files. Google is
 * the fake one, at Google's address.
 */
test.use({ baseURL: FLOWS_WITH_OIDC.url });
test.describe.configure({ mode: "serial" });

const WITH_GOOGLE = "Continuar con Google";
const WITH_THE_ORGANIZATION = "Continuar con la cuenta de tu organización";
const OWNER = {
  sub: "google-ana",
  email: PROPIETARIO.correo,
  emailVerified: true,
  name: PROPIETARIO.nombre,
};
const GUEST = {
  sub: "google-beto",
  email: INVITADO.correo,
  emailVerified: true,
  name: INVITADO.nombre,
};

let google: FakeProvider;

test.beforeAll(async () => {
  google = await startFakeGoogle();
});
test.afterAll(async () => {
  await google.close();
});
test.beforeEach(async ({ context }) => {
  await resetInstallation(FLOWS_WITH_OIDC);
  google.reset();
  await conGoogle(context);
});

/** By its button: the list of sections names the providers that are on, and the steps are a list too. */
const googleRow = (page: Page) =>
  page
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: /^(Configurar|Editar|Cerrar) Google$/ }) });

/** The owner writes Google's keys in Settings. */
async function setUpGoogle(page: Page): Promise<void> {
  await abrirSeccion(page, "Inicio de sesión");
  await expect(page).toHaveURL(`/w/${ESPACIO.direccion}/settings/sign-in`);
  await page.getByRole("button", { name: "Configurar Google" }).click();
  await expect(
    page.getByText(`${FLOWS_WITH_OIDC.url}/api/auth/oidc/callback/google`),
  ).toBeVisible();
  await page.getByLabel("ID de cliente").fill(FLOWS_GOOGLE_CLIENT_ID);
  await page.getByLabel("Secreto", { exact: true }).fill(FLOWS_GOOGLE_CLIENT_SECRET);
  await page.getByRole("button", { name: "Probar y activar" }).click();
  await expect(googleRow(page).getByText("Activo")).toBeVisible();
}

const people = () =>
  withDatabase((db) => db.select({ email: user.email }).from(user), FLOWS_WITH_OIDC);

test("the owner turns Google on in Settings and from then on enters with it", async ({ page }) => {
  await completarPrimerArranque(page);

  // Keys Google does not recognize are not saved: the sign-in never shows a button that fails.
  await abrirSeccion(page, "Inicio de sesión");
  await page.getByRole("button", { name: "Configurar Google" }).click();
  await page.getByLabel("ID de cliente").fill(FLOWS_GOOGLE_CLIENT_ID);
  await page.getByLabel("Secreto", { exact: true }).fill("otro-secreto-inventado");
  await page.getByRole("button", { name: "Probar y activar" }).click();
  await expect(page.getByText("El proveedor no reconoce estos datos.")).toBeVisible();
  await page.reload();
  await expect(googleRow(page).getByText("Sin configurar")).toBeVisible();

  await setUpGoogle(page);
  // The secret does not come back to the browser.
  await page.reload();
  await page.getByRole("button", { name: "Editar Google" }).click();
  await expect(page.getByLabel("ID de cliente")).toHaveValue(FLOWS_GOOGLE_CLIENT_ID);
  await expect(page.getByLabel("Secreto", { exact: true })).toHaveValue("");
  expect(await page.content()).not.toContain(FLOWS_GOOGLE_CLIENT_SECRET);

  // Both ways at once, next to the email and the password.
  await salir(page);
  await expect(page.getByRole("button", { name: WITH_GOOGLE })).toBeVisible();
  await expect(page.getByRole("button", { name: WITH_THE_ORGANIZATION })).toBeVisible();
  await expect(page.getByLabel("Contraseña", { exact: true })).toBeVisible();

  // The first time it is linked with the password; after that one click is enough.
  google.signInAs(OWNER);
  await page.getByRole("button", { name: WITH_GOOGLE }).click();
  await expect(page.getByRole("heading", { name: "Enlaza tu cuenta" })).toBeVisible();
  await page.getByLabel("Contraseña de tu cuenta").fill(PROPIETARIO.clave);
  await page.getByRole("button", { name: "Enlazar y entrar" }).click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
  await salir(page);
  await page.getByRole("button", { name: WITH_GOOGLE }).click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);

  // Turned off, its button goes away from the sign-in.
  await abrirSeccion(page, "Inicio de sesión");
  await page.getByRole("button", { name: "Editar Google" }).click();
  await page.getByRole("button", { name: "Apagar" }).click();
  await expect(googleRow(page).getByText("Apagado")).toBeVisible();
  await salir(page);
  await expect(page.getByRole("button", { name: WITH_THE_ORGANIZATION })).toBeVisible();
  await expect(page.getByRole("button", { name: WITH_GOOGLE })).toHaveCount(0);
});

test("who was not invited gets no account with Google, and the invitation is accepted with it", async ({
  page,
  browser,
}) => {
  await completarPrimerArranque(page);
  await setUpGoogle(page);

  const other = await browser.newContext({ locale: "es-ES", baseURL: FLOWS_WITH_OIDC.url });
  await conGoogle(other);
  const guest = await other.newPage();
  google.signInAs(GUEST);
  await guest.goto("/login");
  await guest.getByRole("button", { name: WITH_GOOGLE }).click();
  await expect(
    guest.getByRole("heading", { name: "Ese correo no tiene cuenta aquí" }),
  ).toBeVisible();
  await expect(guest.getByText(INVITADO.correo)).toBeVisible();
  expect(await people()).toEqual([{ email: PROPIETARIO.correo }]);

  // With the invitation of that email the same button creates the account, without a password.
  const link = await invitar(page, INVITADO.correo, "Editor");
  await guest.goto(link);
  await guest.getByRole("button", { name: WITH_GOOGLE }).click();
  await guest.waitForURL(`**/w/${ESPACIO.direccion}`);
  expect((await people()).map((p) => p.email).sort()).toEqual(
    [PROPIETARIO.correo, INVITADO.correo].sort(),
  );

  // Turning Google off would leave them out: it is said before, and it stays on.
  await abrirSeccion(page, "Inicio de sesión");
  await page.reload();
  await page.getByRole("button", { name: "Editar Google" }).click();
  await page.getByRole("button", { name: "Apagar" }).click();
  await expect(page.getByText("1 persona entra solo con Google")).toBeVisible();
  await page.reload();
  await expect(googleRow(page).getByText("Activo")).toBeVisible();
  await other.close();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("the ways in and their setup fit, and Google is set up from there", async ({ page }) => {
    await completarPrimerArranque(page);
    await setUpGoogle(page);
    await page.getByRole("button", { name: "Editar Google" }).click();
    await sinDesbordeHorizontal(page, "Inicio de sesión con Google abierto");
    // Apple asks for a domain with https, which this installation does not have: it says so.
    await expect(
      page.getByText("Necesita que este Mixto Lab tenga un dominio propio"),
    ).toBeVisible();
    await page.context().clearCookies();
    await page.goto("/login");
    await expect(page.getByRole("button", { name: WITH_GOOGLE })).toBeVisible();
    await sinDesbordeHorizontal(page, "entrada con tres formas de entrar");
  });
});
