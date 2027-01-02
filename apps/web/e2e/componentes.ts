/**
 * The component catalog in the app (task 25 of F2, ADR 0161): reference captures of each component
 * in light and dark, its keyboard, and that everything painted comes from the theme.
 */

import { THEME_MODES, type ThemeMode } from "@mixto/core";
import { UI_COMPONENT_IDS } from "@mixto/ui/catalog";
import type { Locator } from "@playwright/test";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO, elegirPreferencia } from "./helpers";
import { letrasDibujadas } from "./letra";
import { lupaDentroDelCampo } from "./lupa";
import { guardarTema, rgb } from "./temas";
import { ABSURDO, ajenos, coloresPintados, delModo } from "./tokens";

const RUTA = `/w/${ESPACIO.direccion}/settings/appearance/components`;

/** Height of the window the sections are captured with: none gets to fill it. */
export const ALTO_DE_CAPTURA = 2600;

const seccion = (page: Page, id: string) => page.locator(`[data-ui="${id}"]`);
const muestra = (page: Page, id: string, marca: string) => seccion(page, id).locator(marca);

/** What is mounted off screen on opening, and how it opens. */
const CAPAS = [
  { nombre: "dialogo", abrir: "Abrir diálogo", rol: "dialog" },
  { nombre: "confirmacion", abrir: "Abrir confirmación", rol: "alertdialog" },
  { nombre: "panel", abrir: "Abrir panel", rol: "dialog" },
  { nombre: "hoja", abrir: "Abrir hoja", rol: "dialog" },
  { nombre: "menu", abrir: "Acciones", rol: "menu" },
] as const;

/**
 * Opens the catalog with the font of the theme in use already in place. With
 * `font-display: optional` (ADR 0144) a document whose font arrives late stays with the fallback
 * one, even if the face shows as loaded: the drawing engine is asked which font it painted with,
 * and if it is not the app's the document is loaded again, which already has it in cache.
 */
async function abrirCatalogo(page: Page): Promise<void> {
  await page.goto(RUTA);
  await expect(page.getByRole("heading", { name: "Catálogo de componentes" })).toBeVisible();
  await expect
    .poll(
      async () => {
        await page.evaluate(() => document.fonts.ready);
        const letras = await letrasDibujadas(page, "[data-ui='button'] h3");
        if (letras.join() !== "Geist de la app") await page.reload();
        return letras;
      },
      { message: "el catálogo se dibuja con la letra de fábrica" },
    )
    .toEqual(["Geist de la app"]);
}

/** Leaves the person's mode set for the whole site, before opening the screen. */
async function fijarModo(page: Page, modo: ThemeMode): Promise<void> {
  const domain = new URL(page.url()).hostname;
  await page.context().addCookies([{ name: "mixto-mode", value: modo, domain, path: "/" }]);
  await page.goto(RUTA);
  await expect(page.locator("html")).toHaveAttribute("data-mode", modo);
}

/** Chooses the mode as a person, from Settings, and comes back to the catalog. */
async function elegirModo(page: Page, modo: ThemeMode): Promise<void> {
  await elegirPreferencia(page, modo === "light" ? "Claro" : "Oscuro");
  await expect(page.locator("html")).toHaveAttribute("data-mode", modo);
}

/** Waits for the browser to have gone through two frames, with their events already dispatched. */
async function dosCuadros(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((listo) => requestAnimationFrame(() => requestAnimationFrame(listo))),
  );
}

/** Reaches with Tab the button that has the help, from the tabs panel, which goes before. */
async function llegarALaAyuda(page: Page): Promise<void> {
  await seccion(page, "tabs").getByRole("tabpanel").focus();
  await dosCuadros(page);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Qué es esto" })).toBeFocused();
}

/**
 * Takes the focus and the cursor away from wherever they are: a capture does not depend on the last
 * thing that was touched.
 */
async function enReposo(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

/**
 * The window of each size: the usual one and the tall one the sections are captured with. The
 * widths are written in each `.spec.ts`: from there `check-page-walks` reads which is the phone
 * one.
 */
export interface Ventanas {
  normal: (page: Page) => Promise<void>;
  alta: (page: Page) => Promise<void>;
}

export function recorridosDeComponentes(
  donde: string,
  ventanas: Ventanas,
  medir: (page: Page) => Promise<void>,
): void {
  // In the catalog each sample goes in a column: the bars of lists and tables, in a row.
  test(`componentes${donde}: la lupa del buscador queda dentro del campo`, async ({ page }) => {
    await completarPrimerArranque(page);
    await abrirCatalogo(page);
    const campos = seccion(page, "searchField").getByRole("searchbox");
    await expect(campos).toHaveCount(2);
    for (const campo of await campos.all()) await lupaDentroDelCampo(campo);
  });

  // A picture is accepted with whatever it shows: where the icon ends up is measured.
  test(`componentes${donde}: el ícono de un aviso queda a la altura de su título`, async ({
    page,
  }) => {
    await completarPrimerArranque(page);
    await abrirCatalogo(page);
    const avisos = seccion(page, "notice").locator("[role='status'], [role='alert']");
    await expect(avisos).toHaveCount(5);
    // Both in the same instant: what is on its way to its place would be read twice along it.
    const corridos = await avisos.evaluateAll((todos) =>
      todos.map((aviso) => {
        const [icono, titulo] = ["svg", "p"].map((parte) => {
          const caja = aviso.querySelector(parte)?.getBoundingClientRect();
          return caja ? caja.top + caja.height / 2 : Number.NaN;
        });
        return Math.abs((icono ?? Number.NaN) - (titulo ?? Number.NaN));
      }),
    );
    for (const corrido of corridos) {
      expect(corrido, "el ícono queda a media altura del título").toBeLessThanOrEqual(0.5);
    }
  });

  for (const modo of THEME_MODES) {
    test(`componentes${donde}, modo ${modo}: cada uno se ve como su captura de referencia`, async ({
      page,
    }) => {
      await completarPrimerArranque(page);
      await fijarModo(page, modo);
      await abrirCatalogo(page);
      await medir(page);
      // With a tall window and each section in the center, the frame's fixed bars do not fall on
      // top: a capture with the bar in the middle would not see what lies behind.
      await ventanas.alta(page);
      for (const id of UI_COMPONENT_IDS) {
        await enReposo(page);
        await seccion(page, id).evaluate((e) => e.scrollIntoView({ block: "center" }));
        const caja = await seccion(page, id).boundingBox();
        expect(caja?.height ?? ALTO_DE_CAPTURA, id).toBeLessThan(ALTO_DE_CAPTURA - 400);
        await expect.soft(seccion(page, id)).toHaveScreenshot(`${id}-${modo}.png`);
      }
      await ventanas.normal(page);
      for (const capa of CAPAS) {
        const abridor = page.getByRole("button", { name: capa.abrir, exact: true }).first();
        await abridor.click();
        const abierta = page.getByRole(capa.rol);
        await expect(abierta).toBeVisible();
        await page.mouse.move(0, 0);
        await expect.soft(page).toHaveScreenshot(`abierto-${capa.nombre}-${modo}.png`);
        await medir(page);
        await page.keyboard.press("Escape");
        await expect(abierta).toHaveCount(0);
        // The focus comes back an instant after closing: what follows waits for it.
        await expect(abridor).toBeFocused();
      }
      await enReposo(page);
      await llegarALaAyuda(page);
      await expect(page.getByRole("tooltip")).toBeVisible();
      await expect.soft(page).toHaveScreenshot(`abierto-ayuda-${modo}.png`);
    });
  }

  test(`componentes${donde}: con un tema absurdo, todo lo pintado sale del tema, también con foco, cursor y capas abiertas`, async ({
    page,
  }) => {
    await completarPrimerArranque(page);
    await guardarTema(ESPACIO.direccion, ABSURDO);
    for (const modo of THEME_MODES) {
      await fijarModo(page, modo);
      await abrirCatalogo(page);
      const permitidos = delModo(modo);
      const revisar = async (selector: string, cuando: string) => {
        const pintado = await coloresPintados(page, selector);
        expect(Object.keys(pintado).length, cuando).toBeGreaterThan(1);
        await expect
          .poll(async () => ajenos(await coloresPintados(page, selector), permitidos), {
            message: `${modo}, ${cuando}`,
          })
          .toEqual([]);
      };
      await revisar("[data-ui]", "en reposo, deshabilitado, con error y cargando");

      // Focus, with keyboard: each control of the catalog, one by one.
      const controles = page.locator(
        "[data-ui] :is(button, input, select, textarea, a, [tabindex='0']):not([disabled])",
      );
      const total = await controles.count();
      expect(total).toBeGreaterThan(30);
      await page.locator("[data-ui='button'] button").first().focus();
      for (let n = 0; n < total; n++) {
        const anillo = await page.evaluate(() => {
          const activo = document.activeElement;
          if (!activo) return null;
          const estilo = getComputedStyle(activo);
          return { tipo: estilo.outlineStyle, color: estilo.outlineColor };
        });
        expect(anillo?.tipo, `${modo}, foco ${n}`).not.toBe("none");
        expect(anillo?.color, `${modo}, foco ${n}`).toBe(rgb(ABSURDO[modo].ring));
        // In a tab bar Tab goes out to its panel.
        await page.keyboard.press("Tab");
        if (!(await page.evaluate(() => Boolean(document.activeElement?.closest("[data-ui]"))))) {
          break;
        }
      }

      // The cursor over a button of each variant.
      for (const variante of ["primary", "secondary", "ghost", "danger"]) {
        await muestra(page, "button", `[data-variant="${variante}"] button`).hover();
        await revisar(`[data-ui="button"]`, `cursor sobre ${variante}`);
      }

      for (const capa of CAPAS) {
        const abridor = page.getByRole("button", { name: capa.abrir, exact: true }).first();
        await abridor.click();
        await expect(page.getByRole(capa.rol)).toBeVisible();
        if (capa.rol === "menu") await page.keyboard.press("ArrowDown");
        await revisar(`[role="${capa.rol}"], [data-overlay]`, capa.nombre);
        await page.keyboard.press("Escape");
        await expect(page.getByRole(capa.rol)).toHaveCount(0);
        // The focus comes back an instant after closing: what follows waits for it.
        await expect(abridor).toBeFocused();
      }
      await llegarALaAyuda(page);
      await expect(page.getByRole("tooltip")).toBeVisible();
      await revisar("[data-tooltip-content]", "ayuda emergente");
    }
  });

  test(`componentes${donde}: cambiar el tema y el modo cambia todo el catálogo sin recargar`, async ({
    page,
  }) => {
    await completarPrimerArranque(page);
    await elegirDesdeLaApp(page);
    await page.evaluate(() => {
      (window as unknown as { mixtoMarca: boolean }).mixtoMarca = true;
    });
    const boton = muestra(page, "button", `[data-variant="primary"] button`);
    const antes = await boton.evaluate((e) => getComputedStyle(e).backgroundColor);
    await guardarTema(ESPACIO.direccion, ABSURDO);
    // Choosing a mode asks for the screen again: the new colors and the mode arrive.
    for (const modo of ["dark", "light"] as const) {
      await elegirModo(page, modo);
      await expect(boton).toHaveCSS("background-color", rgb(ABSURDO[modo].primary));
      expect(antes).not.toBe(rgb(ABSURDO[modo].primary));
      await expect
        .poll(async () => ajenos(await coloresPintados(page, "[data-ui]"), delModo(modo)))
        .toEqual([]);
    }
    expect(
      await page.evaluate(() => (window as unknown as { mixtoMarca?: boolean }).mixtoMarca),
    ).toBe(true);
  });

  recorridosDeTeclado(donde);
}

/** Reaches the catalog as a person: Settings, Theme and the link. */
async function elegirDesdeLaApp(page: Page): Promise<void> {
  await page.goto(`/w/${ESPACIO.direccion}/settings/appearance`);
  await page.getByText("Para quien desarrolla con Mixto Lab").click();
  await page.getByRole("link", { name: "Componentes" }).click();
  await page.waitForURL(`**${RUTA}`);
  await expect(page.getByRole("heading", { name: "Catálogo de componentes" })).toBeVisible();
}

/** The focus is inside what the locator says. */
async function focoDentro(lugar: Locator): Promise<boolean> {
  return lugar.evaluate((e) => e.contains(document.activeElement));
}

function recorridosDeTeclado(donde: string): void {
  test.describe(`componentes${donde}, solo con teclado`, () => {
    test.beforeEach(async ({ page }) => {
      await completarPrimerArranque(page);
      await abrirCatalogo(page);
    });

    test("botón: Enter y Espacio actúan; deshabilitado no recibe foco y cargando no actúa", async ({
      page,
    }) => {
      const cuenta = seccion(page, "button").getByRole("status").filter({ hasText: "actuó" });
      const principal = muestra(page, "button", `[data-variant="primary"] button`);
      await principal.focus();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Space");
      await expect(cuenta).toHaveText("Veces que actuó: 2");
      const cargando = muestra(page, "button", `[data-state="loading"] button`);
      await cargando.focus();
      await expect(cargando).toBeFocused();
      await expect(cargando).toHaveAttribute("aria-busy", "true");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Space");
      await expect(cuenta).toHaveText("Veces que actuó: 2");
      const apagado = muestra(page, "button", `[data-state="disabled"] button`);
      await apagado.evaluate((e) => (e as HTMLElement).focus());
      await expect(apagado).not.toBeFocused();
      const soloIcono = muestra(page, "button", `[data-state="icon"] button`);
      // The drawing is visible: with side padding it was left without width.
      await expect
        .poll(async () => (await soloIcono.locator("svg").boundingBox())?.width ?? 0)
        .toBeGreaterThan(10);
      await soloIcono.focus();
      await page.keyboard.press("Enter");
      await expect(cuenta).toHaveText("Veces que actuó: 3");
    });

    test("campos y selector: se escriben y eligen con teclado, y el error se anuncia", async ({
      page,
    }) => {
      const campo = muestra(page, "textField", `[data-state="rest"] input`);
      await campo.focus();
      await page.keyboard.type("Informe");
      await expect(campo).toHaveValue("Informe");
      await expect(campo).toHaveAccessibleDescription("Lo ven las personas del espacio.");
      await page.keyboard.press("Tab");
      await page.keyboard.type("Nota");
      await expect(muestra(page, "textField", "textarea")).toHaveValue("Nota");
      const conError = muestra(page, "textField", `[data-state="error"] input`);
      await expect(conError).toHaveAttribute("aria-invalid", "true");
      await expect(conError).toHaveAccessibleDescription("Falta este dato.");
      // The selector is its own (ADR 0292): a button that opens its list. That is the one tested,
      // not the browser control that stays hidden underneath keeping the value.
      const selector = muestra(page, "select", `[data-state="rest"] [role="combobox"]`);
      const guardado = muestra(page, "select", `[data-state="rest"] select`);
      await selector.focus();
      await expect(selector).toHaveText("Norte");
      await page.keyboard.press("ArrowDown");
      const opciones = page.getByRole("listbox");
      await expect(opciones).toBeVisible();
      // The list is named after the field, not after the chosen option.
      await expect(opciones).toHaveAccessibleName("Zona");
      // The arrows move through without choosing or closing; Enter chooses, closes and returns the
      // focus.
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await expect(opciones).toBeVisible();
      await expect(guardado).toHaveValue("north");
      await page.keyboard.press("Enter");
      await expect(opciones).toBeHidden();
      await expect(selector).toBeFocused();
      await expect(selector).toHaveText("Sur");
      await expect(guardado).toHaveValue("south");
      // Escape closes without choosing.
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Home");
      await page.keyboard.press("Escape");
      await expect(opciones).toBeHidden();
      await expect(selector).toBeFocused();
      await expect(guardado).toHaveValue("south");
      // A letter leads to the option that starts with it.
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("c");
      await page.keyboard.press("Enter");
      await expect(guardado).toHaveValue("center");
      await expect(
        muestra(page, "select", `[data-state="loading"] [role="combobox"]`),
      ).toBeDisabled();
    });

    test("casilla e interruptor: Espacio los marca; deshabilitado y guardando no cambian", async ({
      page,
    }) => {
      const casilla = muestra(page, "checkbox", `[data-state="rest"] input`);
      await casilla.focus();
      await page.keyboard.press("Space");
      await expect(casilla).toBeChecked();
      await page.keyboard.press("Space");
      await expect(casilla).not.toBeChecked();
      const media = muestra(page, "checkbox", `[data-state="indeterminate"] input`);
      await expect(media).toBeChecked({ indeterminate: true });
      const interruptor = muestra(page, "switch", `[data-state="rest"] input`);
      await expect(interruptor).toHaveRole("switch");
      await interruptor.focus();
      await page.keyboard.press("Space");
      await expect(interruptor).toBeChecked();
      const guardando = muestra(page, "switch", `[data-state="loading"] input`);
      await guardando.focus();
      await page.keyboard.press("Space");
      await expect(guardando).toBeFocused();
      await expect(guardando).not.toBeChecked();
    });

    test("diálogo y panel: encierran el foco, Escape los cierra y el foco vuelve", async ({
      page,
    }) => {
      for (const capa of CAPAS.filter((c) => c.rol !== "menu")) {
        const abrir = page.getByRole("button", { name: capa.abrir, exact: true });
        await abrir.focus();
        await page.keyboard.press("Enter");
        const abierta = page.getByRole(capa.rol);
        await expect(abierta).toBeVisible();
        await expect.poll(() => focoDentro(abierta), { message: capa.nombre }).toBe(true);
        // Goes around more than once: never leaves.
        for (let n = 0; n < 8; n++) {
          await page.keyboard.press("Tab");
          expect(await focoDentro(abierta), `${capa.nombre}, Tab ${n}`).toBe(true);
        }
        await page.keyboard.press("Shift+Tab");
        expect(await focoDentro(abierta), `${capa.nombre}, Shift+Tab`).toBe(true);
        await page.keyboard.press("Escape");
        await expect(abierta).toHaveCount(0);
        await expect(abrir).toBeFocused();
      }
    });

    test("el diálogo traba el desplazamiento con una etiqueta de estilo que lleva el nonce (ADR 0058)", async ({
      page,
    }) => {
      const sinNonce = () =>
        page.evaluate(() => {
          const nonce = [...document.querySelectorAll("script")].find((s) => s.nonce)?.nonce;
          const estilos = [...document.querySelectorAll("style")];
          return {
            nonce: Boolean(nonce),
            ajenos: estilos.filter((s) => s.nonce !== nonce).length,
            traba: estilos.filter((s) => s.textContent?.includes("data-scroll-locked")).length,
          };
        });
      expect(await sinNonce()).toEqual({ nonce: true, ajenos: 0, traba: 0 });
      await page.getByRole("button", { name: "Abrir diálogo" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect.poll(sinNonce).toEqual({ nonce: true, ajenos: 0, traba: 1 });
      await expect(page.locator("body")).toHaveCSS("overflow", "hidden");
    });

    test("menú: se recorre con flechas, salta lo deshabilitado y devuelve el foco", async ({
      page,
    }) => {
      const abrir = muestra(page, "menu", `[data-state="rest"] button`);
      await abrir.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("menuitem", { name: "Duplicar" })).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(page.getByRole("menuitem", { name: "Borrar" })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(abrir).toBeFocused();
      await expect(seccion(page, "menu").getByRole("status")).toHaveText("Última acción: Borrar");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(abrir).toBeFocused();
    });

    test("pestañas: flechas, Inicio y Fin, saltando la deshabilitada; Tab va al panel", async ({
      page,
    }) => {
      const tab = (name: string) => seccion(page, "tabs").getByRole("tab", { name });
      await tab("Resumen").focus();
      for (const [tecla, nombre] of [
        ["ArrowRight", "Historial"],
        ["ArrowRight", "Resumen"],
        ["ArrowLeft", "Historial"],
        ["Home", "Resumen"],
        ["End", "Historial"],
      ] as const) {
        await page.keyboard.press(tecla);
        await expect(tab(nombre), tecla).toBeFocused();
        await expect(tab(nombre), tecla).toHaveAttribute("aria-selected", "true");
      }
      await page.keyboard.press("Tab");
      const panel = seccion(page, "tabs").getByRole("tabpanel");
      await expect(panel).toBeFocused();
      await expect(panel).toHaveText("Cambios anteriores.");
    });

    test("ayuda emergente: se abre con el foco, también si el Tab tiene que desplazar, y Escape la cierra", async ({
      page,
    }) => {
      const boton = page.getByRole("button", { name: "Qué es esto" });
      // The tabs panel is left at the bottom edge, with the help button out of sight: what scrolls
      // the page is Tab itself, as when going through it with the keyboard.
      await seccion(page, "tabs")
        .getByRole("tabpanel")
        .evaluate((panel) => {
          (panel as HTMLElement).focus({ preventScroll: true });
          panel.scrollIntoView({ block: "end" });
        });
      await dosCuadros(page);
      await expect(boton).not.toBeInViewport();
      await page.keyboard.press("Tab");
      await expect(boton).toBeFocused();
      await expect(boton).toBeInViewport();
      // The scroll events already arrived: whatever stays open, stays.
      await dosCuadros(page);
      await expect(page.getByRole("tooltip")).toHaveText("Se calcula con los datos del período.");
      await expect(boton).toHaveAccessibleDescription("Se calcula con los datos del período.");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("tooltip")).toHaveCount(0);
      await expect(boton).toBeFocused();
    });

    test("aviso, tabla, paginación y reintento se operan con teclado", async ({ page }) => {
      const cerrar = page.getByRole("button", { name: "Cerrar aviso" });
      await cerrar.focus();
      await page.keyboard.press("Enter");
      const volver = page.getByRole("button", { name: "Mostrar el aviso de nuevo" });
      await volver.focus();
      await page.keyboard.press("Enter");
      await expect(cerrar).toBeVisible();

      const tabla = seccion(page, "table");
      const orden = tabla.getByRole("button", { name: "Pedidos" });
      const columna = tabla.getByRole("columnheader", { name: "Pedidos" });
      await expect(columna).toHaveAttribute("aria-sort", "none");
      await orden.focus();
      await page.keyboard.press("Enter");
      await expect(columna).toHaveAttribute("aria-sort", "ascending");
      await expect(tabla.getByRole("row").nth(1)).toContainText("Sur");
      await page.keyboard.press("Space");
      await expect(columna).toHaveAttribute("aria-sort", "descending");
      await expect(tabla.getByRole("row").nth(1)).toContainText("Centro");
      const caja = tabla.getByRole("region", { name: "Pedidos por zona" });
      await caja.focus();
      await expect(caja).toBeFocused();

      const paginas = muestra(page, "pagination", `[data-state="rest"] nav`);
      const siguiente = paginas.getByRole("button", { name: "Siguiente" });
      await siguiente.focus();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await expect(paginas).toContainText("Página 3 de 3");
      await expect(siguiente).toBeFocused();
      await expect(siguiente).toHaveAttribute("aria-disabled", "true");

      const estados = seccion(page, "dataState");
      await estados.getByRole("button", { name: "Intentar de nuevo" }).focus();
      await page.keyboard.press("Enter");
      await expect(estados).toContainText("Veces que actuó: 1");
    });
  });
}
