/** What the desktop app says about a newer version is read as text, whatever comes (ADR 0319). */
import { describe, expect, it } from "vitest";
import { readAppUpdate } from "./app-update";

const news = {
  en: [{ title: "Tables", text: "choose the order of the rows" }],
  es: [{ title: "Tablas", text: "elige el orden de las filas" }],
};
const said = { version: "0.3.0", current: "0.2.0", percent: null, news };

describe("the newer version of the app", () => {
  it("is read with the news in the language of the person", () => {
    expect(readAppUpdate(said, "es")).toEqual({
      version: "0.3.0",
      current: "0.2.0",
      percent: null,
      news: news.es,
    });
    expect(readAppUpdate(said, "en")?.news).toEqual(news.en);
  });

  it("is nothing in a browser, nor when the app has nothing to say", () => {
    for (const none of [undefined, null, "0.3.0", {}, { version: 3, current: "0.2.0" }]) {
      expect(readAppUpdate(none, "es")).toBeNull();
    }
  });

  it("says how much has arrived, always between 0 and 100", () => {
    const at = (percent: unknown) => readAppUpdate({ ...said, percent }, "es")?.percent;
    expect([at(0), at(45), at(140), at(-3), at(null)]).toEqual([0, 45, 100, 0, null]);
  });

  it("is shown without news before showing what is not text", () => {
    const newsOf = (some: unknown) => readAppUpdate({ ...said, news: some }, "es")?.news;
    expect(newsOf(undefined)).toEqual([]);
    expect(newsOf({ en: news.en })).toEqual([]);
    expect(
      newsOf({ es: [{ title: 1, text: "x" }, null, { title: "Tablas", text: "orden" }] }),
    ).toEqual([{ title: "Tablas", text: "orden" }]);
    expect(
      newsOf({ es: Array.from({ length: 9 }, () => ({ title: "a", text: "b" })) }),
    ).toHaveLength(4);
  });
});
