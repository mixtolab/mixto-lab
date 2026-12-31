/**
 * Every reason the tools refuse a call with is said in words in Settings → Agents, in each
 * language. A new one without its words would show there as a code.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SOURCE_ERROR_CLASSES } from "@mixto/connectors";
import { ERROR_CODES } from "@mixto/core";
import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";

const SERVER = join(import.meta.dirname, "..");
const TOOLS = join(SERVER, "../../../../packages/tools/src");

const sources = [
  join(TOOLS, "run.ts"),
  join(SERVER, "agent-data.ts"),
  ...["agent-door", "agent-tools"].flatMap((folder) =>
    readdirSync(join(SERVER, folder), { recursive: true, encoding: "utf8" })
      .filter((file) => /(?<!\.test)\.ts$/.test(file) && !file.startsWith("testing"))
      .map((file) => join(SERVER, folder, file)),
  ),
].map((file) => readFileSync(file, "utf8"));

// The reasons written as such, those `explained` has a text for, and the fallbacks of a reply.
const written = sources.flatMap((text) => [
  ...[...text.matchAll(/(?:reason: |refused\((?="agent_))"([a-z_]+)"/g)].map(
    (found) => found[1] ?? "",
  ),
  ...[...text.matchAll(/^ {2}([a-z_]+): \{\n {4}message:/gm)].map((found) => found[1] ?? ""),
]);
const REASONS = [...new Set([...written, ...Object.keys(ERROR_CODES), ...SOURCE_ERROR_CLASSES])];

describe.each([
  ["en", en],
  ["es", es],
])("the reasons of a refused call in %s", (_, messages) => {
  const said: Readonly<Record<string, string>> = messages.settings.agents.reasons;

  it("finds the reasons of the tools", () => {
    expect(written).toEqual(
      expect.arrayContaining(["missing_scope", "invalid_input", "saved_copy_missing"]),
    );
  });

  it("has words for each one", () => {
    expect(REASONS.filter((reason) => !said[reason])).toEqual([]);
  });
});
