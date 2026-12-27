import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONTROL_KEYS } from "./control-text";

/** Los textos de la app, los mismos que ve una persona. */
const controls = (language: "es" | "en"): unknown =>
  (
    JSON.parse(
      readFileSync(new URL(`../../../apps/web/messages/${language}.json`, import.meta.url), "utf8"),
    ) as { widgets: { controls: unknown } }
  ).widgets.controls;

const at = (tree: unknown, key: string): unknown =>
  key
    .split(".")
    .reduce<unknown>(
      (node, part) =>
        typeof node === "object" && node !== null ? Reflect.get(node, part) : undefined,
      tree,
    );

describe("las claves de los textos de los controles", () => {
  it("cada una que leen las funciones está en es y en en, como texto", () => {
    for (const language of ["es", "en"] as const) {
      const missing = CONTROL_KEYS.filter((key) => typeof at(controls(language), key) !== "string");
      expect(missing, language).toEqual([]);
    }
  });
});
