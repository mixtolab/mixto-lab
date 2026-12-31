/** What a version says it brings, and the languages the app declares (ADR 0319). */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LANGUAGES, newsOf, skippedIn } from "./news.mjs";

const here = (path) => new URL(path, import.meta.url);
const item = { title: "Tables", text: "choose the order of the rows" };

describe("the news of a version", () => {
  it("are complete for every version that is written down", () => {
    const all = JSON.parse(readFileSync(here("../news.json"), "utf8"));
    expect(Object.keys(all).length).toBeGreaterThan(0);
    for (const version of Object.keys(all)) {
      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(Object.keys(newsOf(version)).toSorted()).toEqual(LANGUAGES);
    }
  });

  it("go one number after the other, or say why they go up by more", () => {
    expect(skippedIn(JSON.parse(readFileSync(here("../news.json"), "utf8")))).toEqual([]);
    expect(skippedIn({ "0.4.10": {}, "0.4.9": {} }, {})).toEqual([]);
    expect(skippedIn({ "0.5.0": {}, "0.4.1": {} }, {})).toEqual(["0.5.0"]);
    expect(skippedIn({ "0.5.0": {}, "0.4.1": {} }, { "0.5.0": " " })).toEqual(["0.5.0"]);
    expect(skippedIn({ "0.5.0": {}, "0.4.1": {} }, { "0.5.0": "connect again" })).toEqual([]);
    expect(skippedIn({ "1.0.0": {}, "0.9.3": {} }, { "1.0.0": "not a preview" })).toEqual([]);
  });

  it("do not skip a number even with a reason", () => {
    const reasons = { "0.4.3": "a reason", "0.6.0": "a reason" };
    expect(skippedIn({ "0.4.3": {}, "0.4.1": {} }, reasons)).toEqual(["0.4.3"]);
    expect(skippedIn({ "0.6.0": {}, "0.4.1": {} }, reasons)).toEqual(["0.6.0"]);
  });

  it("stop a version that does not say what it brings, or says it in one language only", () => {
    expect(() => newsOf("9.9.9", {})).toThrow("does not say what 9.9.9 brings");
    expect(() => newsOf("toString", {})).toThrow("does not say");
    expect(() => newsOf("1.0.0", { "1.0.0": { en: [], es: [] } })).toThrow("from 1 to 4");
    expect(() => newsOf("1.0.0", { "1.0.0": { en: [item] } })).toThrow("the same in es");
    expect(() => newsOf("1.0.0", { "1.0.0": { en: [item], es: [item, item] } })).toThrow("in es");
  });

  it("do not let through what does not fit in the box", () => {
    const long = { ...item, title: "x".repeat(25) };
    expect(() => newsOf("1.0.0", { "1.0.0": { en: [long], es: [item] } })).toThrow("en: title");
    const empty = { ...item, text: " " };
    expect(() => newsOf("1.0.0", { "1.0.0": { en: [item], es: [empty] } })).toThrow("es: text");
  });
});

describe("the languages of the app", () => {
  const messages = readdirSync(here("../../web/messages")).map((file) => file.replace(".json", ""));

  it("are the ones the pages have: macOS asks for them only in those", () => {
    const plist = readFileSync(here("../src-tauri/Info.plist"), "utf8");
    const declared = [...plist.matchAll(/<string>(\w+)<\/string>/g)].map(
      ([, language]) => language,
    );
    expect(declared.toSorted()).toEqual(messages.toSorted());
    expect(LANGUAGES).toEqual(messages.toSorted());
  });
});
