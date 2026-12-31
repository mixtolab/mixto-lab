/**
 * What arrives from the server on the public screens, before anything is downloaded (ADR 0355): the
 * form can be used and nothing says the light is on. What happens next is in
 * `e2e/public-backdrop.spec.ts`.
 */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import { PublicFrame } from "./public-frame";

const html = renderToStaticMarkup(
  <NextIntlClientProvider locale="es" messages={es} timeZone="UTC">
    <PublicFrame logo={<svg id="logo" />}>
      <form id="form" />
    </PublicFrame>
  </NextIntlClientProvider>,
);

describe("the frame of the public screens", () => {
  it("arrives with the logo and the form inside the page, and the light off", () => {
    expect(html).toContain('data-scene="waiting"');
    expect(html).toMatch(/<svg id="logo"><\/svg><main[^>]*><form id="form"><\/form><\/main>/);
  });

  it("does not offer to pause what is not moving", () => {
    expect(html).not.toContain("<button");
  });

  it("hides the drawing from whoever listens to the page", () => {
    expect(html).toMatch(/<canvas aria-hidden="true"/);
  });

  it("has its texts in both languages", () => {
    for (const texts of [es, en]) {
      expect(texts.auth.backdrop.pause).not.toBe(texts.auth.backdrop.resume);
    }
  });
});
