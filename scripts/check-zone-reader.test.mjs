import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FORMAT_MODULE, productFiles } from "./check-format.mjs";
import { ZONE_READER, zoneReaderProblems, zoneReads } from "./check-zone-reader.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const uses = (text) => zoneReads(text).map((found) => found.use);

/** The copy `dates.ts` had before, as it was. */
const OLD_COPY = `
export function calendarDayIn(timezone: string): (instant: Date) => string {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
      timeZone: timezone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      era: "short",
    });
  } catch {
    throw new AppError("internal", "The workspace time zone is not a valid IANA time zone");
  }
  return (instant) => dayOfParts(format.formatToParts(instant));
}
`;

test("in the repo only the reader and the format function read a zone", () => {
  const files = productFiles(root);
  assert.ok(files.some(([path]) => path === ZONE_READER));
  assert.ok(files.some(([path]) => path === FORMAT_MODULE));
  assert.deepEqual(zoneReaderProblems(files), []);
});

test("a fifth copy goes red, even in a file that already passes", () => {
  const files = productFiles(root).map(([path, text]) =>
    path === "packages/query/src/dates.ts" ? [path, `${text}\n${OLD_COPY}`] : [path, text],
  );
  const problems = zoneReaderProblems(files);
  assert.equal(problems.length, 2);
  for (const problem of problems) {
    assert.match(problem, /^packages\/query\/src\/dates\.ts:\d+: DateTimeFormat reads a zone/);
  }
});

test("it sees each way of asking for a zone", () => {
  assert.deepEqual(uses('new Intl.DateTimeFormat("es", { timeZone: zone })'), ["DateTimeFormat"]);
  assert.deepEqual(uses("new Intl.DateTimeFormat(undefined, options).format(x)"), [
    "DateTimeFormat",
  ]);
  assert.deepEqual(uses('Intl.DateTimeFormat("en").resolvedOptions()'), ["DateTimeFormat"]);
  assert.deepEqual(uses("Intl.DateTimeFormat({ timeZone }).resolvedOptions()"), ["DateTimeFormat"]);
  assert.deepEqual(uses("const { DateTimeFormat } = Intl;"), ["DateTimeFormat"]);
  assert.deepEqual(uses('Intl["DateTimeFormat"]'), ["DateTimeFormat"]);
  assert.deepEqual(uses("let f: Intl.DateTimeFormat;"), ["DateTimeFormat"]);
  assert.deepEqual(uses("new Intl.DateTimeFormat(\n  locale,\n  { timeZone },\n)"), [
    "DateTimeFormat",
  ]);
  assert.deepEqual(uses("Temporal.Now.zonedDateTimeISO(zone)"), ["Temporal"]);
  assert.deepEqual(zoneReads("const a = 1;\n\nnew Intl.DateTimeFormat(x)"), [
    { line: 3, use: "DateTimeFormat" },
  ]);
});

test("the device's zone is asked to the reader too", () => {
  assert.deepEqual(uses("const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;"), [
    "DateTimeFormat",
  ]);
  assert.deepEqual(uses("new Intl.DateTimeFormat( ).resolvedOptions().timeZone"), [
    "DateTimeFormat",
  ]);
});

test("it lets through the types of the parts and comments", () => {
  const harmless = [
    "let o: Intl.DateTimeFormatOptions; let p: Intl.DateTimeFormatPart[];",
    "let t: Intl.DateTimeFormatPartTypes;",
    '// new Intl.DateTimeFormat("es", { timeZone })',
    "/**\n * Temporal and DateTimeFormat in a block\n */",
  ].join("\n");
  assert.deepEqual(uses(harmless), []);
});

test("the reader, the format function and the tests can read zones", () => {
  const copy = 'new Intl.DateTimeFormat("es", { timeZone: zone });';
  const files = [
    [ZONE_READER, copy],
    [FORMAT_MODULE, copy],
    ["packages/query/src/dates.test.ts", copy],
    ["packages/query/src/fixtures/zone.ts", copy],
    ["scripts/algo.mjs", copy],
    ["packages/query/src/dates.ts", copy],
  ];
  assert.deepEqual(zoneReaderProblems(files), [
    `packages/query/src/dates.ts:1: DateTimeFormat reads a zone outside ${ZONE_READER}`,
  ]);
});
