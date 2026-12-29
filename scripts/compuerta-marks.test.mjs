// What counts as a mark that skips, isolates or leaves a test pending (ADR 0119). The marks are built
// from parts, as in the rule: this file is a test and the gate reads it.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addsSkipMark } from "./compuerta/estatica.mjs";

const p = (...parts) => parts.join("");
const ISOLATES = p("f", "it");
const SKIPS_IF = p("s", "kip", "If");

describe("the gate's skip marks", () => {
  it("a call that isolates or skips a test is a mark", () => {
    for (const line of [
      `${ISOLATES}("add", () => {});`,
      `  ${ISOLATES} ("add", () => {});`,
      `${ISOLATES}.each([1, 2])("add %d", () => {});`,
      `it.${SKIPS_IF}(slow)("add", () => {});`,
      `${p("x", "it")}("add", () => {});`,
      `${p("f", "describe")}("add", () => {});`,
      `describe.${p("run", "If")}(fast)("add", () => {});`,
      `it.${SKIPS_IF}?.(slow)("add", () => {});`,
      `it.${SKIPS_IF}!(slow)("add", () => {});`,
      `${ISOLATES}<Context>("add", () => {});`,
      `${ISOLATES}.each\`a\`("add", () => {});`,
      `${ISOLATES}\`suma\`;`,
      `it["${SKIPS_IF}"](slow)("add", () => {});`,
      `describe['${p("run", "If")}'](fast)("add", () => {});`,
    ]) {
      assert.equal(addsSkipMark(line), true, line);
    }
  });

  it("the same word inside a hyphenated name or a sentence is not a mark", () => {
    for (const line of [
      `const grid = "grid-cols-[repeat(auto-${ISOLATES},minmax(10rem,1fr))]";`,
      `expect(kind).toContain("auto-${ISOLATES}");`,
      `const width = "w-${ISOLATES}";`,
      `const height = "${ISOLATES}-content";`,
      `it("the figure does ${ISOLATES} in its cell", () => {});`,
      `const ${ISOLATES}s = measure(cell);`,
      `const pro${ISOLATES}able = 1;`,
      `const setting = re${ISOLATES}(data);`,
      `const size = out${ISOLATES}.size;`,
      `const selector = ".w-${ISOLATES}.hidden";`,
    ]) {
      assert.equal(addsSkipMark(line), false, line);
    }
  });

  it("the other forms are still marks", () => {
    for (const line of [
      `it.${p("s", "kip")}("add", () => {});`,
      `it.${p("on", "ly")}("add", () => {});`,
      `it.${p("to", "do")}("add");`,
      `it["${p("s", "kip")}"]("add", () => {});`,
      `it("add", { ${p("s", "kip")}: true }, () => {});`,
    ]) {
      assert.equal(addsSkipMark(line), true, line);
    }
  });

  it("a title or a quoted text that names a mark is not one", () => {
    const PENDING = p("to", "do");
    const ONLY = p("on", "ly");
    for (const line of [
      `it("has of ${PENDING}: accepted and rejected", () => {});`,
      `  const text = 'of ${PENDING}: a little';`,
      `it("uses it.${ONLY} in the text", () => {});`,
      `const code = 'it["${SKIPS_IF}"](slow)';`,
      `const note = "{ ${p("s", "kip")}: true } / and </p>";`,
      `it("with \\"quotes\\" and ${PENDING}: something", () => {});`,
    ]) {
      assert.equal(addsSkipMark(line), false, line);
    }
  });

  it("when in doubt about where a text starts, the mark is still seen", () => {
    const PENDING = p("to", "do");
    const SKIP_MARK = p("s", "kip");
    for (const [line, where] of [
      [`it("add", { ${PENDING}: true }, () => {});`],
      [`it("of ${PENDING}: a little", { ${PENDING}: "missing" }, () => {});`],
      [`if (x) /'/.test(x); it.${SKIP_MARK}("a'")`],
      [`const p = <p>don't</p>; it.${SKIP_MARK}("it's", f);`, { filePath: "a.test.tsx" }],
      [`x(); //\u2028it.${SKIP_MARK}("b", f);`],
      [`don't \${it.${SKIP_MARK}("a")} won't`],
      [`' + it.${SKIP_MARK}("a") + '`, { previousLine: "const s = 'goes on \\" }],
      [`' */ it.${SKIP_MARK}("a"); /* '`],
      // What is not a quoted string stays as it was: templates, regexes, comments.
      [`const t = \`of ${PENDING}: a little\`;`],
      [`add(); // still ${PENDING}: check`],
    ]) {
      assert.equal(addsSkipMark(line, where), true, line);
    }
  });
});
