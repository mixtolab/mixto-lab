/**
 * The published factory themes and the saved themes made on top of them (ADR 0276): if the factory
 * one changes, a theme with changes looks the same until someone accepts the new one.
 *
 * To publish a factory theme: add its number to `FACTORY_THEMES`, leave the previous one written
 * with literals, raise `CURRENT_FACTORY_THEME` and freeze it with
 * `UPDATE_SCHEMAS=1 pnpm --filter @mixto/core test`. It never overwrites an existing copy.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  COLOR_FOLLOWS,
  CURRENT_FACTORY_THEME,
  customTheme,
  FACTORY_THEMES,
  type FactoryThemeNumber,
  FONT_FOLLOWS,
  factoryTheme,
  isFactoryThemeNumber,
  onCurrentFactoryTheme,
  readStoredTheme,
  resolveStoredTheme,
  resolveTheme,
  THEME_COLOR_TOKENS,
  THEME_MODES,
  type ThemeOverrides,
  themeDocument,
} from "./theme";
import { isReadable, TEXT_BACKGROUND_PAIRS, themeContrast } from "./theme-contrast";

const FROZEN = fileURLToPath(new URL("../factory-themes", import.meta.url));
const numbers = Object.keys(FACTORY_THEMES).map(Number).filter(isFactoryThemeNumber);

/** All that decides how a theme made on that one looks: its values and who follows whom. */
const published = (number: FactoryThemeNumber): unknown =>
  JSON.parse(
    JSON.stringify({
      ...FACTORY_THEMES[number],
      follows: { colors: COLOR_FOLLOWS, fonts: FONT_FOLLOWS },
    }),
  );

describe("los temas de fábrica publicados", () => {
  it.each(numbers)("el %i es igual a su copia congelada", (number) => {
    const path = join(FROZEN, `v${number}.json`);
    if (!existsSync(path) && process.env.UPDATE_SCHEMAS === "1") {
      writeFileSync(path, `${JSON.stringify(published(number), null, 2)}\n`);
    }
    expect(existsSync(path), "has no frozen copy: run UPDATE_SCHEMAS=1 to freeze it").toBe(true);
    // `toMatchObject`: a color added to the theme later is not in the earlier copies.
    expect(
      published(number),
      "a published factory theme never changes: add a new number instead",
    ).toMatchObject(JSON.parse(readFileSync(path, "utf8")));
  });

  it("no sobra ninguna copia y el de hoy es el más nuevo", () => {
    expect(readdirSync(FROZEN).sort()).toEqual(numbers.map((n) => `v${n}.json`).sort());
    expect(CURRENT_FACTORY_THEME).toBe(Math.max(...numbers));
    expect(resolveTheme({}, CURRENT_FACTORY_THEME)).toEqual(factoryTheme);
  });
});

/** What was saved before version 5, taken to today's. */
const stored = (schemaVersion: number, overrides: ThemeOverrides = {}) =>
  themeDocument.parse({ schemaVersion, ...overrides }).value;

/** The pairs of a theme that cannot be read, like `light primaryForeground/primary`. */
const unreadable = (theme: ReturnType<typeof stored>) =>
  themeContrast(resolveStoredTheme(theme))
    .filter((pair) => !isReadable(pair))
    .map((pair) => `${pair.mode} ${pair.text}/${pair.background}`);

/** The factory theme really changed twice: whoever saved with an earlier one opens today's app. */
describe("al cambiar el tema de fábrica", () => {
  const before = [2, 3] as const;

  it.each(before)("un tema sin cambios hecho sobre el %i pasa al de hoy", (base) => {
    expect(resolveStoredTheme(stored(base))).toEqual(factoryTheme);
    expect(onCurrentFactoryTheme(stored(base))).toBeNull();
  });

  it.each(before)("un tema con cambios que se leen, sobre el %i, se ve igual", (base) => {
    const overrides = { light: { primary: "#0f5f59" }, radius: 12 };
    const theme = stored(base, overrides);
    expect(theme).toEqual(customTheme(overrides, base));
    expect(resolveStoredTheme(theme)).toEqual(resolveTheme(overrides, base));
    expect(unreadable(theme)).toEqual([]);

    // On accepting the new one, what is theirs stays and the rest is today's.
    const accepted = onCurrentFactoryTheme(theme);
    expect(accepted).toEqual(customTheme(overrides));
    expect(accepted && resolveStoredTheme(accepted)).toEqual(resolveTheme(overrides));
    expect(accepted && unreadable(accepted)).toEqual([]);
  });

  it.each(before)(
    "uno que sobre el nuevo no se lee, hecho sobre el %i, se sigue leyendo",
    (base) => {
      // A grey text chosen for an almost black primary button. Today's is indigo.
      const overrides = { light: { primaryForeground: "#a8a29a" } };
      const theme = stored(base, overrides);
      expect(resolveStoredTheme(theme)).toEqual(resolveTheme(overrides, base));
      expect(unreadable(theme)).toEqual([]);

      // It only stops being readable if someone accepts the new one, and before that one can know
      // what would happen.
      const accepted = onCurrentFactoryTheme(theme);
      expect(accepted && unreadable(accepted)).toEqual(["light primaryForeground/primary"]);
    },
  );

  it("aceptar deja el tema sobre el de hoy: no hay nada más que aceptar", () => {
    const accepted = onCurrentFactoryTheme(stored(2, { radius: 12 }));
    expect(accepted && onCurrentFactoryTheme(accepted)).toBeNull();
    expect(onCurrentFactoryTheme(stored(4, { radius: 12 }))).toBeNull();
  });

  it("no ofrece un tema nuevo que se vería igual", () => {
    const { light, dark, ...settings } = resolveTheme();
    const everything = customTheme({ ...settings, light, dark }, 2);
    expect(onCurrentFactoryTheme(everything)).toBeNull();
  });
});

describe("la conversión de la versión 4 a la 5", () => {
  /** The same document as version 4 left it, which drew everything on top of factory 4. */
  const asV4 = (version: number, overrides: ThemeOverrides): ThemeOverrides => {
    let data: unknown = overrides;
    for (let n = version; n < 4; n += 1) data = themeDocument.upgrades[n]?.(data);
    return data as ThemeOverrides;
  };

  /** A fixed sequence of numbers: the cases are many and always the same. */
  const sequence = (seed: number) => {
    let state = seed;
    return (limit: number) => {
      state = (state * 48271) % 2147483647;
      return state % limit;
    };
  };

  it.each([2, 3, 4] as const)(
    "un tema de la versión %i se ve igual, cambie lo que cambie",
    (version) => {
      const next = sequence(version * 7919);
      const known = THEME_COLOR_TOKENS.filter(
        (token) =>
          themeDocument.versions[version]?.safeParse({ light: { [token]: "#fff" } }).success,
      );
      for (let i = 0; i < 400; i += 1) {
        const overrides: ThemeOverrides = {};
        for (const mode of THEME_MODES) {
          const colors: NonNullable<ThemeOverrides["light"]> = {};
          for (let n = next(8); n > 0; n -= 1) {
            const token = known[next(known.length)];
            // Sometimes the value of another factory theme: the one that could confuse the
            // conversion.
            const other = resolveTheme({}, numbers[next(numbers.length)])[mode];
            const random = `#${next(0x1000000).toString(16).padStart(6, "0")}`;
            if (token) colors[token] = next(2) === 0 ? other[token] : random;
          }
          if (next(4) > 0) overrides[mode] = colors;
        }
        if (next(3) === 0) overrides.radius = [2, 6, 8, 12][next(4)];
        if (next(3) === 0) overrides.fontSans = ["serif", factoryTheme.fontSans][next(2)];
        if (next(4) === 0) overrides.chartFont = "monospace";
        const theme = stored(version, overrides);
        const seen = resolveTheme(asV4(version, overrides), 4);
        expect(resolveStoredTheme(theme), JSON.stringify(overrides)).toEqual(seen);
      }
    },
  );

  it("un tema tocado que quedó igual a uno de fábrica anterior no pasa al de hoy", () => {
    // Someone wrote the radius Tinta already had: it is a change, and its look was Tinta's.
    const theme = stored(2, { radius: FACTORY_THEMES[2].radius });
    expect(theme).toEqual({ custom: { base: 2 } });
    expect(resolveStoredTheme(theme)).toEqual(resolveTheme({}, 2));
  });
});

describe("lectura de la versión 5", () => {
  it("una base que esta app no conoce se avisa, y los cambios se ven sobre el de hoy", () => {
    for (const base of [1, CURRENT_FACTORY_THEME + 1]) {
      const raw = { schemaVersion: 5, custom: { base, radius: 12 } };
      const read = readStoredTheme(raw);
      expect(read.ignored).toEqual(["base"]);
      expect(read.error).not.toBeNull();
      expect(resolveStoredTheme(read.theme)).toEqual(resolveTheme({ radius: 12 }));
    }
    expect(() => resolveStoredTheme({ custom: { base: 99 } })).toThrow(/unknown factory theme/);
  });

  it("no se puede guardar un cambio sin decir su base", () => {
    const schema = themeDocument.versions[5];
    expect(schema?.safeParse({ custom: { radius: 12 } }).success).toBe(false);
    expect(schema?.safeParse({ radius: 12 }).success).toBe(false);
    expect(schema?.safeParse({}).success).toBe(true);
  });

  it("lo que sobra o está mal se deja fuera solo a él", () => {
    const read = readStoredTheme({
      schemaVersion: 5,
      extra: 1,
      custom: { base: 3, light: { primary: "#0f766e", sparkle: "#fff" }, radius: 999 },
    });
    expect(read.theme).toEqual(customTheme({ light: { primary: "#0f766e" } }, 3));
    expect(read.ignored.sort()).toEqual(["extra", "light.sparkle", "radius"]);
    expect(readStoredTheme({ schemaVersion: 5, custom: "roto" })).toMatchObject({
      theme: {},
      ignored: ["custom"],
    });
    expect(readStoredTheme({ schemaVersion: 5, custom: { radius: 3 } })).toMatchObject({
      theme: customTheme({ radius: 3 }),
      ignored: ["base"],
    });
  });
});

describe("el contraste de un tema", () => {
  it("mide cada par en los dos modos, y uno que no se puede medir no se da por bueno", () => {
    expect(themeContrast(factoryTheme)).toHaveLength(TEXT_BACKGROUND_PAIRS.length * 2);
    expect(themeContrast(factoryTheme).every(isReadable)).toBe(true);
    const glass = themeContrast(resolveTheme({ light: { background: "#ffffff80" } }));
    expect(glass[0]).toMatchObject({ mode: "light", background: "background", ratio: null });
    expect(glass.filter((pair) => !isReadable(pair)).length).toBeGreaterThan(0);
  });
});
