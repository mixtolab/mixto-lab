/**
 * The privacy policy says what the product does. If one of these fails, the product changed: correct
 * the policy in both languages, with its date, and publish it before the version that brings the change.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { DOWNLOAD } from "../src/pages";
import { ROOT } from "../src/root";

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

it("signing in with Google asks for the basic data of the account and nothing else", () => {
  const scopes = read("apps/web/src/server/auth/sign-in-providers.ts");
  expect(scopes).toContain('google: "openid email profile"');
});

it("the Mac app looks for versions only on GitHub", () => {
  const { plugins } = JSON.parse(read("apps/desktop/src-tauri/tauri.conf.json"));
  const hosts = plugins.updater.endpoints.map((address: string) => new URL(address).host);
  expect(hosts).toEqual(["github.com"]);
});

it("the download is the one the repository offers", () => {
  expect(read("README.md")).toContain(DOWNLOAD);
});
