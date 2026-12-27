import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FORMAT_MODULE, productFiles } from "./check-format.mjs";
import { ZONE_READER, zoneReaderProblems, zoneReads } from "./check-zone-reader.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const uses = (text) => zoneReads(text).map((found) => found.use);

/** La copia que tenía `dates.ts` antes, tal cual. */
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

test("en el repo solo el lector y la función de formato leen una zona", () => {
  const files = productFiles(root);
  assert.ok(files.some(([path]) => path === ZONE_READER));
  assert.ok(files.some(([path]) => path === FORMAT_MODULE));
  assert.deepEqual(zoneReaderProblems(files), []);
});

test("una quinta copia da rojo, aunque esté en un archivo que ya pasa", () => {
  const files = productFiles(root).map(([path, text]) =>
    path === "packages/query/src/dates.ts" ? [path, `${text}\n${OLD_COPY}`] : [path, text],
  );
  const problems = zoneReaderProblems(files);
  assert.equal(problems.length, 2);
  for (const problem of problems) {
    assert.match(problem, /^packages\/query\/src\/dates\.ts:\d+: DateTimeFormat lee una zona/);
  }
});

test("ve cada forma de pedir una zona", () => {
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

test("la zona del equipo también se pide al lector", () => {
  assert.deepEqual(uses("const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;"), [
    "DateTimeFormat",
  ]);
  assert.deepEqual(uses("new Intl.DateTimeFormat( ).resolvedOptions().timeZone"), [
    "DateTimeFormat",
  ]);
});

test("deja pasar los tipos de las partes y los comentarios", () => {
  const harmless = [
    "let o: Intl.DateTimeFormatOptions; let p: Intl.DateTimeFormatPart[];",
    "let t: Intl.DateTimeFormatPartTypes;",
    '// new Intl.DateTimeFormat("es", { timeZone })',
    "/**\n * Temporal y DateTimeFormat en un bloque\n */",
  ].join("\n");
  assert.deepEqual(uses(harmless), []);
});

test("el lector, la función de formato y las pruebas pueden leer zonas", () => {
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
    `packages/query/src/dates.ts:1: DateTimeFormat lee una zona fuera de ${ZONE_READER}`,
  ]);
});
