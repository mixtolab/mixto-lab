/**
 * Un tema de colores absurdos: cada token tiene un color distinto y ninguno coincide con uno de
 * fábrica ni con los de las librerías. Lo que no cambie con él no sale del tema.
 */
import {
  customTheme,
  factoryTheme,
  resolveStoredTheme,
  type ThemeTokens,
  themeDocument,
} from "@mixto/core";

export function absurdTheme(): ThemeTokens {
  let next = 0;
  const paint = (colors: ThemeTokens["light"]) =>
    Object.fromEntries(
      Object.keys(colors).map((token) => {
        next += 1;
        const hex = (n: number) => (n % 256).toString(16).padStart(2, "0");
        return [token, `#${hex(next * 47 + 13)}${hex(next * 91 + 101)}${hex(next * 29 + 211)}`];
      }),
    ) as ThemeTokens["light"];
  const stored = themeDocument.serialize(
    customTheme({
      ...factoryTheme,
      light: paint(factoryTheme.light),
      dark: paint(factoryTheme.dark),
    }),
  );
  return resolveStoredTheme(themeDocument.parse(stored).value);
}
