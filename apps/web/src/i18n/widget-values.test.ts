/**
 * A text of the widgets that carries a value is asked for with it. Each widget that says a shared
 * text is in its own package, and the types do not see what a text needs: giving one a value broke
 * another widget that said it without.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";

const PACKAGES = join(import.meta.dirname, "../../../../packages");
const DECLARED = /const (\w+) = useTranslations\("([\w.-]+)"\)/g;

const textAt = (path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>(
      (found, key) =>
        typeof found === "object" && found !== null && Object.hasOwn(found, key)
          ? (found as Record<string, unknown>)[key]
          : undefined,
      en,
    );

/** The texts that are asked for with nothing else, and need something else. */
function bareIn(source: string): string[] {
  return [...source.matchAll(DECLARED)].flatMap(([, name, space]) =>
    [...source.matchAll(new RegExp(`(?<![\\w.])${name}\\("([\\w.-]+)"\\)`, "g"))]
      .map(([, key]) => `${space}.${key}`)
      .filter((path) => /\{\w+/.test(String(textAt(path) ?? ""))),
  );
}

describe("the values of the texts of the widgets", () => {
  it("finds one that is asked for without what it needs", () => {
    const source = (call: string) => `const f = useTranslations("widgets.figures");\n${call}`;
    expect(bareIn(source('f("partial")'))).toEqual(["widgets.figures.partial"]);
    expect(bareIn(source('f("partial", { value, base })'))).toEqual([]);
    expect(bareIn(source('f("open")'))).toEqual([]);
  });

  it("are given wherever each text is said", () => {
    const files = readdirSync(PACKAGES)
      .filter((name) => name.startsWith("widget"))
      .flatMap((name) => {
        const src = join(PACKAGES, name, "src");
        return readdirSync(src, { recursive: true, encoding: "utf8" })
          .filter((file) => file.endsWith(".tsx") && !file.includes(".test."))
          .map((file) => join(src, file));
      });
    expect(files.length).toBeGreaterThan(20);
    const bare = files.flatMap((file) =>
      bareIn(readFileSync(file, "utf8")).map(
        (path) => `${file.slice(PACKAGES.length + 1)}: ${path}`,
      ),
    );
    expect(bare).toEqual([]);
  });
});
