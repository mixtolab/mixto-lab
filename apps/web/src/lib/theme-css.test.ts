import {
  customTheme,
  durationScale,
  factoryTheme,
  THEME_COLOR_TOKENS,
  type ThemeTokens,
  themeDocument,
} from "@mixto/core";
import { describe, expect, it } from "vitest";
import { cssVar, themeCss } from "./theme-css";

const tokens = (patch: Partial<ThemeTokens> = {}): ThemeTokens => ({
  ...structuredClone(factoryTheme),
  ...patch,
});

/**
 * Las declaraciones que reciben los elementos de un selector fuera de las consultas `@media`:
 * las de todos los bloques cuya lista termina en él, en orden.
 */
function declarations(css: string, selector: string): Map<string, string> {
  const outside = css.slice(0, css.indexOf("@media"));
  const bodies = outside
    .split("}")
    .map((block) => block.split("{"))
    .filter(([head = ""]) => head === selector || head.endsWith(`,${selector}`))
    .map(([, content = ""]) => content);
  if (bodies.length === 0) throw new Error(`no block for ${selector}`);
  const body = bodies.join(";");
  return new Map(
    body
      .split(";")
      .filter(Boolean)
      .map((d) => {
        const i = d.indexOf(":");
        return [d.slice(0, i), d.slice(i + 1)] as [string, string];
      }),
  );
}

/**
 * Las cadenas de la hoja que quedan abiertas o que se tragan parte de su estructura, leídas como
 * las lee el navegador: una cadena va de una comilla a la siguiente del mismo tipo. Vacío si la
 * hoja está bien.
 */
function openStrings(css: string): string[] {
  const bad: string[] = [];
  let open: string | null = null;
  let start = 0;
  for (let i = 0; i < css.length; i += 1) {
    const char = css[i];
    if (open === null) {
      if (char === '"' || char === "'") {
        open = char;
        start = i;
      }
    } else if (char === open) {
      const text = css.slice(start, i + 1);
      if (/[;{}]/.test(text)) bad.push(text);
      open = null;
    }
  }
  if (open !== null) bad.push(css.slice(start, start + 40));
  return bad;
}

describe("tema como variables CSS", () => {
  it("nombra cada variable a partir de su color", () => {
    expect(cssVar("background")).toBe("--mx-background");
    expect(cssVar("surfaceForeground")).toBe("--mx-surface-foreground");
    expect(cssVar("chart6")).toBe("--mx-chart-6");
  });

  it("escribe todos los colores en claro y en oscuro", () => {
    const css = themeCss(tokens());
    const light = declarations(css, ":root");
    const dark = declarations(css, ':root[data-mode="dark"]');
    for (const token of THEME_COLOR_TOKENS) {
      expect(light.get(cssVar(token))).toBe(factoryTheme.light[token]);
      expect(dark.get(cssVar(token))).toBe(factoryTheme.dark[token]);
    }
    expect(light.get("--mx-radius")).toBe("6px");
    // El de los paneles es fijo: no es un múltiplo del radio base.
    expect(light.get("--mx-radius-panel")).toBe("16px");
    expect(css).toContain('@media (prefers-color-scheme: dark){:root[data-mode="system"]{');
  });

  it("el borde marcado sale del filo y de la tinta del tema, como el de la muestra", () => {
    const css = themeCss(tokens());
    expect(declarations(css, ":root").get("--mx-border-strong")).toBe(
      "color-mix(in srgb,var(--mx-border),var(--mx-foreground) 8%)",
    );
    // Lo que da esa mezcla con el tema de fábrica, contra el de la muestra: #dad7d0 y #3a3936.
    const rgb = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
    for (const [mode, sample] of [
      ["light", "#dad7d0"],
      ["dark", "#3a3936"],
    ] as const) {
      const foreground = rgb(factoryTheme[mode].foreground);
      rgb(factoryTheme[mode].border).forEach((channel, i) => {
        const mixed = channel * 0.92 + (foreground[i] ?? 0) * 0.08;
        expect(Math.abs(mixed - (rgb(sample)[i] ?? 0)), `${mode} ${i}`).toBeLessThanOrEqual(2.5);
      });
    }
  });

  it("has a quiet gray for what charts compare against, close to the sample's", () => {
    const css = themeCss(tokens());
    expect(declarations(css, ":root").get("--mx-chart-muted")).toBe(
      "color-mix(in srgb,var(--mx-chart-axis),var(--mx-foreground) 9%)",
    );
    const rgb = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
    for (const [mode, sample] of [
      ["light", "#c9c5bd"],
      ["dark", "#56544e"],
    ] as const) {
      const foreground = rgb(factoryTheme[mode].foreground);
      rgb(factoryTheme[mode].chartAxis).forEach((channel, i) => {
        const mixed = channel * 0.91 + (foreground[i] ?? 0) * 0.09;
        expect(Math.abs(mixed - (rgb(sample)[i] ?? 0)), `${mode} ${i}`).toBeLessThanOrEqual(12);
      });
    }
  });

  it("un color cambiado en el tema sale tal cual en la hoja", () => {
    const t = tokens();
    t.light.primary = "#0f766e";
    t.dark.primary = "oklch(70% 0.1 180)";
    const css = themeCss(t);
    expect(declarations(css, ":root").get("--mx-primary")).toBe("#0f766e");
    expect(declarations(css, ':root[data-mode="dark"]').get("--mx-primary")).toBe(
      "oklch(70% 0.1 180)",
    );
  });

  it("un valor que no es color se cambia por el de fábrica", () => {
    const t = tokens();
    t.light.primary = "red;}</style><script>alert(1)</script>";
    const css = themeCss(t);
    expect(declarations(css, ":root").get("--mx-primary")).toBe(factoryTheme.light.primary);
    expect(css).not.toContain("<");
    expect(css).not.toContain("script");
  });

  it("una tipografía con símbolos peligrosos se cambia por la de fábrica", () => {
    const css = themeCss(tokens({ fontSans: "x;}</style><script>alert(1)</script>" }));
    expect(declarations(css, ":root").get("--mx-font-sans")).toBe(factoryTheme.fontSans);
    expect(css).not.toContain("<");
    const ok = themeCss(tokens({ fontSans: "'Atkinson Hyperlegible', sans-serif" }));
    expect(declarations(ok, ":root").get("--mx-font-sans")).toBe(
      "'Atkinson Hyperlegible', sans-serif",
    );
  });

  it("una comilla sin cerrar en una tipografía no se come el resto de la hoja", () => {
    const css = themeCss(tokens({ fontHeading: "'Letra sin cerrar", chartFont: '"Otra' }));
    expect(declarations(css, ":root").get("--mx-font-heading")).toBe(factoryTheme.fontSans);
    expect(declarations(css, ":root").get("--mx-chart-font")).toBe(factoryTheme.fontSans);
  });

  // Revisión de la tarea 24: contar comillas no ve una cadena abierta cuando las de un tipo van
  // dentro de las del otro. Con `fontMono: "'"'` la página quedaba sin ningún color.
  describe("una tipografía mal formada no deja una cadena abierta en la hoja", () => {
    const HOSTILE = [
      "\"'\"'",
      "'\"'\"",
      "\"a'b\"c'",
      "'a\"b'c\"",
      '"uno", \'dos"tres\', "cuatro\'',
      '"Letra" \'otra',
      "serif,",
      ", serif",
      '"Letra" suelta',
      '""',
    ];
    const FONTS = ["fontSans", "fontMono", "fontHeading", "chartFont"] as const;

    it.each(FONTS.flatMap((font) => HOSTILE.map((value) => [font, value] as const)))(
      "%s = %s",
      (font, value) => {
        // Las demás letras van fijas: si siguieran a esta, el valor saldría varias veces y las
        // comillas de una aparición cerrarían las de la otra.
        const fixed = { fontSans: "serif", fontMono: "monospace", fontHeading: "serif" };
        const css = themeCss(tokens({ ...fixed, chartFont: "serif", [font]: value }));
        expect(openStrings(css)).toEqual([]);
        expect(css).not.toContain(value);
        for (const token of THEME_COLOR_TOKENS) {
          expect(declarations(css, ":root").get(cssVar(token))).toBe(factoryTheme.light[token]);
        }
      },
    );

    // El tema guardado y la hoja usan la misma regla: lo que el esquema de la versión actual
    // admite es justo lo que la hoja escribe, ni más ni menos.
    describe("el esquema del tema admite una letra si y solo si la hoja la escribe", () => {
      const WRITTEN = [
        "system-ui, sans-serif",
        "'Atkinson Hyperlegible', sans-serif",
        '-apple-system, "Segoe UI", Roboto',
        "Segoe UI",
        '"Letra, con coma"',
        '"Source Sans 3", sans-serif',
        // Una palabra clave de CSS entre comillas, o dentro de un nombre, es una letra.
        '"inherit", serif',
        "inherited",
        "revert-layers",
        "Default Sans",
        "Tipografía Ñandú, serif",
        '"明朝体", serif',
        "a".repeat(200),
      ];
      const DISCARDED = [
        ...HOSTILE,
        // La del informe de la revisión: una palabra sin comillas que empieza con número.
        "Source Sans 3, sans-serif",
        // Una palabra clave de CSS como familia entera: el navegador no la toma por letra.
        "inherit",
        "INITIAL",
        "unset, serif",
        "serif, Revert",
        "revert-layer",
        "serif , default",
        "3D",
        "",
        "a".repeat(201),
        "'Letra sin cerrar",
        "x;}</style><script>alert(1)</script>",
        "url(x)",
        "Letra\\",
        '"Letra d\'Or"',
        "a\tb",
      ];
      const VARIABLES = {
        fontSans: "--mx-font-sans",
        fontMono: "--mx-font-mono",
        fontHeading: "--mx-font-heading",
        chartFont: "--mx-chart-font",
      } as const;
      const currentSchema = themeDocument.versions[themeDocument.currentVersion];
      const cases = FONTS.flatMap((font) => [
        ...WRITTEN.map((value) => [font, value, true] as const),
        ...DISCARDED.map((value) => [font, value, false] as const),
      ]);

      it.each(cases)("%s = %j", (font, value, expected) => {
        const accepted = currentSchema?.safeParse(customTheme({ [font]: value })).success;
        const fixed = { fontSans: "serif", fontMono: "monospace", fontHeading: "serif" };
        const css = themeCss(tokens({ ...fixed, chartFont: "serif", [font]: value }));
        const written = css.includes(`${VARIABLES[font]}:${value};`);
        expect(openStrings(css)).toEqual([]);
        expect(accepted).toBe(written);
        expect(written).toBe(expected);
      });
    });
  });

  it("cada juego de colores vale para la raíz y para un elemento que fija su modo", () => {
    const css = themeCss(tokens());
    expect(css).toContain('[data-mx-scope="light"],:root{');
    expect(css).toContain('[data-mx-scope="dark"],:root[data-mode="dark"]{');
    // Las variables que apuntan a otra se declaran también en esos elementos.
    expect(css.startsWith("[data-mx-scope],:root{")).toBe(true);
    expect(declarations(css, ":root").get("--mx-table-header")).toBe("var(--mx-surface)");
  });

  it("la densidad del tema elige las medidas de componente", () => {
    expect(declarations(themeCss(tokens()), ":root").get("--mx-table-row-height")).toBe("2.75rem");
    const compact = themeCss(tokens({ density: "compact" }));
    expect(declarations(compact, ":root").get("--mx-table-row-height")).toBe("2.5rem");
  });

  it("con movimiento reducido todas las duraciones valen cero", () => {
    const css = themeCss(tokens());
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(declarations(css, ":root").get("--mx-duration-base")).toBe("150ms");
    const values = [...reduced.matchAll(/--mx-duration-[a-z]+:([^;]+);/g)].map((m) => m[1]);
    expect(values).toEqual(Object.keys(durationScale).map(() => "0ms"));
  });

  it("el radio de los paneles no sigue al radio base", () => {
    for (const radius of [0, 12]) {
      const root = declarations(themeCss(tokens({ radius })), ":root");
      expect(root.get("--mx-radius-panel")).toBe("16px");
    }
  });

  it("el radio queda acotado", () => {
    expect(declarations(themeCss(tokens({ radius: 99 })), ":root").get("--mx-radius")).toBe("32px");
    expect(declarations(themeCss(tokens({ radius: -1 })), ":root").get("--mx-radius")).toBe("0px");
  });
});
