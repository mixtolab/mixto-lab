import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import {
  completarPrimerArranque,
  enviarCuentaInicial,
  enviarEspacioInicial,
  INVITADO,
  invitar,
  salir,
} from "./helpers";

/**
 * The light of the public screens (ADR 0355): the form can be used with it and without it, it can
 * be stopped and it does not move for whoever asked for less motion.
 *
 * Each walkthrough says which graphics card the browser has: the machines that run these have none,
 * and without this what is tested would depend on where it is run.
 */
const CARDS = {
  real: "Test graphics card",
  /** What Chrome says when it draws with the processor. */
  imitated: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)",
  none: null,
};

async function graphics(page: Page, card: keyof typeof CARDS): Promise<void> {
  await page.addInitScript((name: string | null) => {
    const original = HTMLCanvasElement.prototype.getContext;
    Reflect.set(
      HTMLCanvasElement.prototype,
      "getContext",
      function (this: HTMLCanvasElement, kind: string, options?: object) {
        return kind === "webgl2" && name === null
          ? null
          : Reflect.apply(original, this, [kind, options]);
      },
    );
    const asked = WebGL2RenderingContext.prototype.getParameter;
    const UNMASKED_RENDERER = 0x9246;
    WebGL2RenderingContext.prototype.getParameter = function (which) {
      return which === UNMASKED_RENDERER || which === this.RENDERER
        ? name
        : Reflect.apply(asked, this, [which]);
    };
  }, CARDS[card]);
}

/** Few points for each measure of the page: that way the processor draws as fast as a card would. */
const ROOM = { viewport: { width: 1100, height: 640 }, deviceScaleFactor: 0.25 };

const frame = (page: Page) => page.locator("[data-scene]");
const pause = (page: Page) => page.getByRole("button", { name: "Pausar el movimiento del fondo" });

/** The arches, without the button that is over them. */
const arches = (page: Page) =>
  page.screenshot({ clip: { x: 700, y: 100, width: 300, height: 400 } });

/** Lets the browser draw that many times. If the light is on, each other one changes the drawing. */
const drawn = (page: Page, frames: number) =>
  page.evaluate(
    (total) =>
      new Promise<void>((done) => {
        const next = (left: number) => {
          if (left === 0) done();
          else requestAnimationFrame(() => next(left - 1));
        };
        next(total);
      }),
    frames,
  );

async function moves(page: Page): Promise<boolean> {
  const before = await arches(page);
  await drawn(page, 12);
  return !before.equals(await arches(page));
}

test.use(ROOM);
test.beforeEach(async () => {
  await resetInstallation();
});

test("public screens: the light is on in the four of them, and one gets in with it", async ({
  page,
  browser,
}) => {
  await graphics(page, "real");
  await page.goto("/setup");
  await expect(frame(page)).toHaveAttribute("data-scene", "lit");
  await completarPrimerArranque(page);
  const link = await invitar(page, INVITADO.correo, "Lector");

  const guest = await browser.newContext(ROOM);
  const invited = await guest.newPage();
  await graphics(invited, "real");
  await invited.goto(link);
  await expect(frame(invited)).toHaveAttribute("data-scene", "lit");
  await expect(invited.getByLabel("Tu nombre")).toBeVisible();
  await guest.close();

  await salir(page);
  await expect(frame(page)).toHaveAttribute("data-scene", "lit");
  await page.getByRole("link", { name: "¿La olvidaste?" }).click();
  await page.waitForURL("**/forgot-password");
  await expect(frame(page)).toHaveAttribute("data-scene", "lit");
});

test("public screens: the light moves, it is stopped with a button and what is typed stays", async ({
  page,
}) => {
  await graphics(page, "real");
  await page.goto("/setup");
  await page.getByLabel("Tu nombre").fill("Ana Prueba");
  await expect(frame(page)).toHaveAttribute("data-scene", "lit");
  expect(await moves(page)).toBe(true);

  await pause(page).click();
  const resume = page.getByRole("button", { name: "Reanudar el movimiento del fondo" });
  await expect(resume).toBeVisible();
  // The frame that was already on its way.
  await drawn(page, 2);
  expect(await moves(page)).toBe(false);
  await expect(page.getByLabel("Tu nombre")).toHaveValue("Ana Prueba");

  await resume.click();
  await expect(pause(page)).toBeVisible();
  expect(await moves(page)).toBe(true);
});

test("public screens: with reduced motion the light is still and there is nothing to pause", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await graphics(page, "real");
  await page.goto("/setup");
  await expect(frame(page)).toHaveAttribute("data-scene", "lit");
  await expect(pause(page)).toBeHidden();
  expect(await moves(page)).toBe(false);
});

test("public screens: a computer that cannot keep up gets the light still, and may ask for it again", async ({
  page,
}) => {
  await graphics(page, "real");
  // Each frame says it arrived a fifth of a second later than it did.
  await page.addInitScript(() => {
    const original = window.requestAnimationFrame.bind(window);
    let behind = 0;
    window.requestAnimationFrame = (draw) =>
      original((now) => {
        behind += 200;
        draw(now + behind);
      });
  });
  await page.goto("/setup");
  const resume = page.getByRole("button", { name: "Reanudar el movimiento del fondo" });
  await expect(resume).toBeVisible();
  await expect(frame(page)).toHaveAttribute("data-scene", "lit");
  expect(await moves(page)).toBe(false);

  // It tries again, and it is still too much for it.
  await resume.click();
  await expect(resume).toBeVisible();
});

for (const card of ["imitated", "none"] as const) {
  test(`public screens: with the graphics card ${card} the form goes in its card, and one gets in`, async ({
    page,
  }) => {
    await graphics(page, card);
    await page.goto("/setup");
    await page.getByLabel("Tu nombre").fill("Ana Prueba");
    await expect(frame(page)).toHaveAttribute("data-scene", "none");
    await expect(page.getByLabel("Tu nombre")).toHaveValue("Ana Prueba");
    await expect(page.locator("canvas")).toBeHidden();
    await expect(pause(page)).toHaveCount(0);
    // The card is in the middle of the page.
    const box = await page.getByRole("main").boundingBox();
    expect(Math.abs((box?.x ?? 0) + (box?.width ?? 0) / 2 - 550)).toBeLessThan(10);

    await enviarCuentaInicial(page);
    await enviarEspacioInicial(page);
    await page.waitForURL("**/w/**");
  });
}

async function expectBelowTheForm(page: Page): Promise<void> {
  await expect(frame(page)).toHaveAttribute("data-scene", "lit");
  const form = await page.getByRole("main").boundingBox();
  const light = await page.locator("canvas").boundingBox();
  if (!form || !light) throw new Error("the form or the drawing is not on the screen");
  expect(light.y).toBeGreaterThanOrEqual(form.y + form.height);
  expect(light.width).toBe(390);
  expect(light.y + light.height).toBeLessThanOrEqual(845);
}

test("public screens: on a phone the arches go below the form, without covering it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await graphics(page, "real");
  await completarPrimerArranque(page);
  await page.context().clearCookies();
  await page.goto("/forgot-password");
  await expectBelowTheForm(page);
  await page.goto("/login");
  await expectBelowTheForm(page);
  // The page does not grow sideways, neither here nor when a window is made narrower.
  await page.setViewportSize({ width: 500, height: 844 });
  await expect.poll(async () => (await page.locator("canvas").boundingBox())?.width).toBe(500);
  // The button is over the drawing: something in front of it would take the click.
  await pause(page).click();
  await expect(
    page.getByRole("button", { name: "Reanudar el movimiento del fondo" }),
  ).toBeVisible();
});
