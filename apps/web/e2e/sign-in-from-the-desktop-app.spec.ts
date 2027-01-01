import { user } from "@mixto/db";
import type { BrowserContext } from "@playwright/test";
import { BROWSER_WAIT_PATH, SETUP_PATH } from "../src/server/auth/paths";
import type { FakeProvider } from "../src/server/auth/testing/fake-oidc-provider";
import { resetInstallation, withDatabase } from "./db";
import { FLOWS_DESKTOP } from "./env";
import { expect, type Page, test } from "./fixtures";
import { conGoogle, startFakeGoogle } from "./google";
import { ESPACIO, enviarEspacioInicial, PROPIETARIO, salir } from "./helpers";

/**
 * Signing in with Google from the desktop app (ADR 0383). Google does not let itself be opened inside
 * an app, so its window opens the person's browser, they choose the account there and the window gets
 * in by itself. Here the window is one context and the browser another one, with nothing in common:
 * what comes back to the browser opens no session there.
 */
test.use({ baseURL: FLOWS_DESKTOP.url, viewport: { width: 1100, height: 760 } });
test.describe.configure({ mode: "serial" });

const WITH_GOOGLE = "Continuar con Google";
const LEAVE = "Entrar de otra forma";
let google: FakeProvider;
test.beforeAll(async () => {
  google = await startFakeGoogle();
});
test.afterAll(() => google.close());
test.beforeEach(async () => {
  await resetInstallation(FLOWS_DESKTOP);
  google.reset();
  google.signInAs({
    sub: "google-ana",
    email: PROPIETARIO.correo,
    emailVerified: true,
    name: PROPIETARIO.nombre,
  });
});

/** The window does not leave the app: what goes outside opens in the browser (`src-tauri`). */
async function opened(window: BrowserContext): Promise<() => Promise<string>> {
  const asked: string[] = [];
  await window.route("https://accounts.google.com/**", (route) => {
    asked.push(route.request().url());
    return route.fulfill({ status: 204 });
  });
  return async () => {
    await expect.poll(() => asked.length).toBeGreaterThan(0);
    return asked.pop() as string;
  };
}

/** Keeps back what the window asks for until it is let go. */
async function held(page: Page, which: string | ((url: URL) => boolean)): Promise<() => void> {
  let letGo = () => {};
  const waiting = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  await page.route(which, async (route) => {
    await waiting;
    // The window may have given up on it meanwhile: then there is nothing to let go.
    await route.continue().catch(() => {});
  });
  return letGo;
}

test("the first account is created with Google in the browser, and the window goes on by itself", async ({
  page,
  context,
  browser,
}) => {
  const askedFor = await opened(context);
  const outside = await browser.newContext({ locale: "es-ES", baseURL: FLOWS_DESKTOP.url });
  await conGoogle(outside);
  const tab = await outside.newPage();

  await page.goto("/setup");
  await page.getByRole("button", { name: WITH_GOOGLE }).click();
  await page.waitForURL("**/login/browser", { waitUntil: "commit" });
  await expect(page.getByText("Esperando a Google…")).toBeVisible();

  await tab.goto(await askedFor());
  await tab.waitForURL("**/login/browser/done");
  await expect(tab.getByRole("heading", { name: "Ya puedes volver a Mixto Lab" })).toBeVisible();

  await expect(page.getByRole("heading", { name: "Ponle nombre a tu espacio" })).toBeVisible();
  await expect(page.getByText(PROPIETARIO.correo)).toBeVisible();
  await enviarEspacioInicial(page);
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
  expect(
    await withDatabase((db) => db.select({ email: user.email }).from(user), FLOWS_DESKTOP),
  ).toEqual([{ email: PROPIETARIO.correo }]);

  // The browser that brought the answer did not get in.
  await tab.goto(`/w/${ESPACIO.direccion}`);
  await expect(tab).toHaveURL(/\/login/);

  // The next time, the same button and the same way.
  await salir(page);
  await page.getByRole("button", { name: WITH_GOOGLE }).click();
  await tab.goto(await askedFor());
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
  await outside.close();
});

test("leaving the browser halfway leaves the other ways in at hand", async ({ page, context }) => {
  await opened(context);
  await page.goto("/setup");
  await page.getByRole("button", { name: WITH_GOOGLE }).click();
  await page.waitForURL("**/login/browser", { waitUntil: "commit" });
  await page.getByRole("link", { name: "Entrar de otra forma" }).click();
  await expect(page.getByLabel("Contraseña", { exact: true })).toBeVisible();
});

test("asking to leave before the screen has its code leaves all the same", async ({
  page,
  context,
}) => {
  const askedFor = await opened(context);
  const providerOpened: string[] = [];
  context.on("request", (request) => {
    if (request.url().startsWith("https://accounts.google.com/"))
      providerOpened.push(request.url());
  });
  await page.goto("/setup");
  await page.getByRole("button", { name: WITH_GOOGLE }).click();
  await askedFor();

  // The screen again, as the server draws it: its code is on the way and the setup takes a while.
  const letCodeIn = await held(page, "**/_next/static/**/*.js");
  const letSetupIn = await held(page, (url) => url.pathname === SETUP_PATH);
  await page.reload({ waitUntil: "commit" });
  await expect(page.getByText("Esperando a Google…")).toBeVisible();
  await expect(page.locator("body")).toHaveCSS("margin-top", "0px");

  // They ask to leave as soon as the screen lets them: right away if the link is already there, and
  // then the code is let in only once the way out has been asked for. A click is over when where it
  // leads has arrived, so it is waited for after the setup is let go.
  const leave = page.getByRole("link", { name: LEAVE });
  let click: Promise<void> | null = null;
  if (await leave.isVisible()) {
    const askedToLeave = page.waitForRequest((request) => request.url().endsWith(SETUP_PATH));
    click = leave.click();
    await askedToLeave;
  }
  letCodeIn();
  await askedFor();
  click ??= leave.click();
  letSetupIn();
  await expect(page.getByLabel("Contraseña", { exact: true })).toBeVisible();
  await click;
  // Once when the screen was first there and once after the reload, and not again.
  expect(providerOpened).toHaveLength(2);
});

test("asking to leave holds also when the browser comes back right then", async ({
  page,
  context,
  browser,
}) => {
  const askedFor = await opened(context);
  const outside = await browser.newContext({ locale: "es-ES", baseURL: FLOWS_DESKTOP.url });
  await conGoogle(outside);
  const tab = await outside.newPage();
  await page.goto("/setup");
  await page.getByRole("button", { name: WITH_GOOGLE }).click();
  await askedFor();

  // The setup takes a while, and so does the answer to the window's next look. The screen is loaded
  // again with the setup kept back, so that the app has not brought it ahead of the click.
  const letSetupIn = await held(page, (url) => url.pathname === SETUP_PATH);
  await page.reload({ waitUntil: "commit" });
  const provider = await askedFor();
  const letLookIn = await held(page, (url) => url.pathname === BROWSER_WAIT_PATH);
  const looking = page.waitForRequest((request) => request.url().endsWith(BROWSER_WAIT_PATH));
  await tab.goto(provider);
  await tab.waitForURL("**/login/browser/done");
  await looking;
  // Leaving moves within the app: a page the window loads from here on, it loads by itself.
  const loadedByItself: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest()) loadedByItself.push(request.url());
  });
  await page.getByRole("link", { name: LEAVE }).click();
  const answered = page.waitForResponse((response) => response.url().endsWith(BROWSER_WAIT_PATH));
  letLookIn();
  await (await answered).finished();
  // The window has had its turn with that answer once it has drawn twice since.
  await page
    .evaluate(
      () =>
        new Promise((drawn) => {
          requestAnimationFrame(() => requestAnimationFrame(drawn));
        }),
    )
    // A window that went somewhere has no page left to draw: the next line says where it went.
    .catch(() => {});
  expect(loadedByItself).toEqual([]);
  letSetupIn();

  await expect(page.getByLabel("Contraseña", { exact: true })).toBeVisible();
  expect(
    await withDatabase((db) => db.select({ email: user.email }).from(user), FLOWS_DESKTOP),
  ).toEqual([]);
  await outside.close();
});
