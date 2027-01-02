/** The site is whole, and it asks nobody else for anything: its policy says so (ADR 0402). */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildSite } from "../src/build-site";
import { logoPaths } from "../src/logo";
import { pages, SITE } from "../src/pages";
import { ROOT } from "../src/root";
import { en } from "../src/words/en";
import { es } from "../src/words/es";

const out = mkdtempSync(join(tmpdir(), "mixto-site-"));
beforeAll(() => buildSite(out));
afterAll(() => rmSync(out, { recursive: true, force: true }));

const all = pages();
/** The ones with an address of their own: all but the one of an address that does not exist. */
const addressed = all.filter(({ path }) => path !== "404.html");
const found = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[1] ?? "");

/** What the browser asks for on its own on opening the page. */
const loaded = (html: string) => [
  ...found(html, / (?:src|srcset|data-moving)="([^"]*)"/g),
  ...found(html, /<link rel="(?:stylesheet|preload|icon|apple-touch-icon)"[^>]* href="([^"]*)"/g),
];

describe.each(all)("$path", ({ html }) => {
  it("loads only files of the site, and they are there", () => {
    const files = loaded(html);
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((file) => !/^\/[^/]/.test(file))).toEqual([]);
    expect(files.filter((file) => !existsSync(join(out, file)))).toEqual([]);
  });

  it("links to pages and places that exist", () => {
    const links = found(html, /<a [^>]*href="([^"]*)"/g);
    const pagesMissing = links
      .filter((link) => link.startsWith("/"))
      .filter((link) => !existsSync(join(out, link, "index.html")));
    const placesMissing = links
      .filter((link) => link.startsWith("#"))
      .filter((link) => !html.includes(` id="${link.slice(1)}"`));
    expect([...pagesMissing, ...placesMissing]).toEqual([]);
  });

  it("has nothing that its own security policy would block", () => {
    expect(html).not.toMatch(/ style="| on[a-z]+="|<style|<script(?![^>]* src=)/);
  });

  it("has one title, and a text for each picture", () => {
    expect(found(html, /<(h1)[ >]/g)).toHaveLength(1);
    expect(found(html, /(<img(?![^>]* alt="[^"]+)[^>]*>)/g)).toEqual([]);
  });
});

it("the styles and the code ask nobody else for anything", () => {
  const written = readdirSync(out).filter((name) => /\.(css|js)$/.test(name));
  expect(written.length).toBeGreaterThan(1);
  for (const name of written) {
    expect(readFileSync(join(out, name), "utf8"), name).not.toMatch(/https?:|url\(["']?\/\//);
  }
});

it("each page says its address and the one it has in the other language", () => {
  const head = addressed.map(({ path, html }) => ({
    address: `${SITE}${path.replace("index.html", "")}`,
    canonical: found(html, /rel="canonical" href="([^"]*)"/g),
    twins: found(html, /rel="alternate" hreflang="[a-z]+" href="([^"]*)"/g),
  }));
  for (const { address, canonical, twins } of head) {
    expect(canonical).toEqual([address]);
    const twin = head.find((other) => other.address === twins[1]);
    expect(twins[0]).toBe(address);
    expect(twin?.twins).toEqual([...twins].reverse());
  }
});

it("both languages say the same things", () => {
  const outline = (words: typeof en) => ({
    sections: words.privacy.sections.map(({ body, list }) => [body?.length, list?.length]),
    links: found(JSON.stringify(words.privacy), /\]\((https?:[^)]+)\)/g).map(
      (link) => new URL(link).host,
    ),
    goesOut: words.data.out.length,
    points: words.agent.points.length,
    sources: words.steps.connect.sources.length,
  });
  expect(outline(es)).toEqual(outline(en));
});

it("the logo is the one of the brand, each path filled by its own rule", () => {
  const brand = readFileSync(join(ROOT, "docs/brand/logo/svg/mixtolab-logo-black.svg"), "utf8");
  const rules = (svg: string) =>
    (svg.match(/<path [^>]*>/g) ?? []).map((path) => path.includes('fill-rule="evenodd"'));
  expect(rules(logoPaths)).toEqual(rules(brand));
  expect(rules(brand)).toEqual([true, false]);
  expect(logoPaths).not.toContain(' fill="');
});

describe("what the host is told", () => {
  const headers = readFileSync(join(import.meta.dirname, "../public/_headers"), "utf8");

  it("not to change the pages: it would add its visit counter", () => {
    expect(headers).toMatch(/^ {2}Cache-Control: .*\bno-transform\b/m);
  });

  it("to let the pages load only what is theirs", () => {
    const policy = headers.match(/Content-Security-Policy: (.*)/)?.[1] ?? "";
    const allowed = policy.split("; ").map((rule) => rule.split(" ").slice(1).join(" "));
    expect(policy).toMatch(/^default-src 'none'; /);
    expect(new Set(allowed)).toEqual(new Set(["'none'", "'self'"]));
  });
});
