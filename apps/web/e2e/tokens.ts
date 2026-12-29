/**
 * El catálogo de tokens en la app, con un tema de colores absurdos: cada token tiene un color
 * propio, así que cualquier color que se pinte y no sea del tema se ve (tarea 24 de F2).
 */
import {
  colorPrimitives,
  factoryTheme,
  mixedColors,
  radiusScale,
  THEME_COLOR_TOKENS,
  THEME_MODES,
  type ThemeColors,
  type ThemeMode,
  textScale,
} from "@mixto/core";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { guardarTema, rgb } from "./temas";

/** Un color distinto por token y por modo. */
export function pintar(mode: ThemeMode): ThemeColors {
  const offset = mode === "light" ? 0 : THEME_COLOR_TOKENS.length;
  const hex = (n: number) => (n % 256).toString(16).padStart(2, "0");
  return Object.fromEntries(
    THEME_COLOR_TOKENS.map((token, i) => {
      const n = offset + i + 1;
      return [token, `#${hex(n * 47 + 13)}${hex(n * 91 + 101)}${hex(n * 29 + 211)}`];
    }),
  ) as ThemeColors;
}

export const ABSURDO = { light: pintar("light"), dark: pintar("dark") };

/** Cómo informa el navegador un `color-mix`, con los decimales justos para compararlo. */
const enSrgb = (canales: readonly number[]) =>
  `color(srgb ${canales.map((c) => c.toFixed(4)).join(" ")})`;

/** Los colores que el tema mezcla con dos de los suyos (ADR 0292): también son del tema. */
function mezclados(colores: ThemeColors): string[] {
  const canal = (hex: string, i: number) => Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return Object.values(mixedColors).map(({ from, toward, percent }) =>
    enSrgb(
      [0, 1, 2].map(
        (i) =>
          (canal(colores[from], i) * (100 - percent) + canal(colores[toward], i) * percent) /
          100 /
          255,
      ),
    ),
  );
}

export const delModo = (mode: ThemeMode) => [
  ...Object.values(ABSURDO[mode]).map(rgb),
  ...mezclados(ABSURDO[mode]),
];

/** Los colores que se pintan dentro de lo que calce con `selector`, cada uno con quién lo usa. */
export async function coloresPintados(
  page: Page,
  selector: string,
): Promise<Record<string, string>> {
  return page.evaluate((query) => {
    const found: Record<string, string> = {};
    for (const root of document.querySelectorAll(query)) {
      for (const element of [root, ...root.querySelectorAll("*")]) {
        if (element.closest("[data-primitive-swatch]") || element.closest("[hidden]")) continue;
        const style = getComputedStyle(element);
        if (style.display === "none") continue;
        const painted: string[] = [style.color, style.backgroundColor];
        for (const side of ["Top", "Right", "Bottom", "Left"] as const) {
          if (Number.parseFloat(style[`border${side}Width`]) > 0) {
            painted.push(style[`border${side}Color`]);
          }
        }
        if (style.outlineStyle !== "none") painted.push(style.outlineColor);
        // Solo las figuras pintan relleno; en lo demás es un valor heredado que no se ve.
        if (element instanceof SVGGeometryElement) painted.push(style.fill, style.stroke);
        painted.push(...(style.boxShadow.match(/rgba?\([^)]*\)/g) ?? []));
        for (const color of painted) {
          if (color === "none" || color === "rgba(0, 0, 0, 0)") continue;
          found[color] ??=
            `<${element.tagName.toLowerCase()} class="${element.getAttribute("class") ?? ""}">`;
        }
      }
    }
    return found;
  }, selector);
}

export function ajenos(found: Record<string, string>, allowed: readonly string[]): string[] {
  const set = new Set(allowed);
  const comparable = (color: string) =>
    color.startsWith("color(srgb ")
      ? enSrgb(color.slice("color(srgb ".length, -1).split(" ").map(Number))
      : color;
  return Object.entries(found)
    .filter(([color]) => !set.has(comparable(color)))
    .map(([color, element]) => `${color} en ${element}`);
}

export function recorridoDelCatalogo(donde: string, medir: (page: Page) => Promise<void>): void {
  test(`catálogo de tokens${donde}: con un tema absurdo, todo lo pintado sale del tema, en claro y en oscuro`, async ({
    page,
  }) => {
    await completarPrimerArranque(page);
    await guardarTema(ESPACIO.direccion, ABSURDO);
    await page.goto(`/w/${ESPACIO.direccion}/settings/appearance`);
    await page.getByRole("link", { name: "Ver todos los tokens" }).click();
    await page.waitForURL(`**/w/${ESPACIO.direccion}/settings/appearance/catalog`);
    await expect(page.getByRole("heading", { name: "Catálogo de tokens" })).toBeVisible();
    await medir(page);

    for (const modoPersona of THEME_MODES) {
      await page
        .context()
        .addCookies([{ name: "mixto-mode", value: modoPersona, url: page.url() }]);
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-mode", modoPersona);

      const ids: string[][] = [];
      for (const mode of THEME_MODES) {
        const panel = `section[data-mx-scope="${mode}"]`;
        await expect(page.locator(panel)).toBeVisible();
        ids.push(
          await page
            .locator(`${panel} [data-token]`)
            .evaluateAll((rows) => rows.map((r) => r.getAttribute("data-token") ?? "")),
        );
        // Cada panel pinta solo con los colores de su modo, sea cual sea el de la persona.
        const pintado = await coloresPintados(page, panel);
        expect(ajenos(pintado, delModo(mode)), `panel ${mode}`).toEqual([]);
        expect(Object.keys(pintado).length).toBeGreaterThan(20);
        // Las muestras usan las clases de verdad: su color llega por las variables.
        const muestra = (nombre: string) => page.locator(`${panel} [data-sample-item="${nombre}"]`);
        await expect(muestra("card")).toHaveCSS("background-color", rgb(ABSURDO[mode].surface));
        await expect(muestra("menu")).toHaveCSS("color", rgb(ABSURDO[mode].surfaceForeground));
        await expect(muestra("tableHeader")).toHaveCSS(
          "background-color",
          rgb(ABSURDO[mode].surface),
        );
        await expect(muestra("raised")).toHaveCSS(
          "box-shadow",
          new RegExp(rgb(ABSURDO[mode].shadow).replace(/[()]/g, "\\$&")),
        );
        await expect(muestra("heading")).toHaveCSS("font-size", `${textScale.title.size}px`);
        // El tema absurdo solo cambia colores: el radio es el de fábrica.
        await expect(muestra("radiusLarge")).toHaveCSS(
          "border-top-left-radius",
          `${factoryTheme.radius * radiusScale.large}px`,
        );
        await expect(muestra("figures")).toHaveCSS("font-variant-numeric", "tabular-nums");
      }
      expect(ids[0]?.length).toBeGreaterThan(150);
      expect(ids[1]).toEqual(ids[0]);

      // El resto de la pantalla (el armazón y las pestañas) usa el modo de la persona.
      const fuera = await coloresPintados(page, "body");
      expect(ajenos(fuera, [...delModo("light"), ...delModo("dark")]), "la pantalla").toEqual([]);
    }

    // Las muestras de la escala cruda son datos del código: se comprueban aparte.
    const crudas = await page
      .locator("[data-primitive-swatch] rect")
      .evaluateAll((rects) => rects.map((r) => r.getAttribute("fill") ?? ""));
    const esperadas = Object.values(colorPrimitives).flatMap((steps) => Object.values(steps));
    expect(crudas).toEqual([...esperadas, ...esperadas]);
  });
}
