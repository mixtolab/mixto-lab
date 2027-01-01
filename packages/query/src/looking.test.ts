import type { SqlDialect } from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import { keepLooked, lookedRows, type RowLook } from "./looking";
import { NAMED, NUMBERED, POSITIONAL } from "./testing/dialects";

const grouping = { exactText: `CAST({x} AS text) COLLATE "C"` };
/** One whose texts are the same only letter by letter, and one that merges capitals. */
const exact: SqlDialect = { ...NUMBERED, grouping, writtenText: { exact: true } };
const merges: SqlDialect = {
  ...NAMED,
  grouping: { exactText: "CAST({x} AS nvarchar(max)) COLLATE bin" },
  writtenText: { prefix: "N" },
  parameterTypes: { boolean: "bit", date: "date", instant: "datetime2", time: "time" },
};

const sky: RowLook = { kind: "values", column: "sky", type: "text", values: ["Rain"] };
const warm: RowLook = { kind: "stretch", column: "heat", type: "decimal", from: 10, to: 12.5 };
const july: RowLook = {
  kind: "stretch",
  column: "day",
  type: "date",
  from: "2026-07-01",
  to: "2026-08-01",
};
const plain = { sql: "select * from readings", params: [] };
const keep = (text: string, looks: readonly RowLook[], dialect = exact) =>
  keepLooked(text, dialect, looks);

describe("the rows that are looked at, asked of the source", () => {
  it("go around the query with their values apart, and bring its same columns", () => {
    const { sql, params } = lookedRows(plain, exact, null, [sky, warm]);
    expect(sql).toMatch(/^SELECT d\.\*\nFROM \(\nselect \* from readings\n\) AS d\nWHERE /);
    expect(sql).not.toContain("Rain");
    expect(params.map(({ value }) => value)).toEqual(["Rain", "10", "12.5"]);
  });

  it("compare whole numbers of any size, and a value that is not one is refused", () => {
    const code: RowLook = { ...warm, type: "integer", from: 120000000000000000, to: null };
    expect(lookedRows(plain, exact, null, [code]).params).toMatchObject([
      { type: "decimal", value: "120000000000000000" },
    ]);
    const wrong: RowLook[] = [
      { ...code, from: "many" },
      { ...warm, type: "float", from: "much" },
      { ...july, from: "2026-02-31" },
    ];
    for (const look of wrong) {
      for (const use of [
        () => lookedRows(plain, exact, null, [look]),
        () => keep("select 1", [look]),
      ])
        expect(use).toThrow(expect.objectContaining({ code: "validation_failed" }));
    }
  });

  it("leave out where a stretch ends, and say nothing of an end that is not there", () => {
    expect(lookedRows(plain, exact, null, [july]).sql).toMatch(/"day" >= \$1.*"day" < \$2/s);
    expect(lookedRows(plain, exact, null, [{ ...july, to: null }]).params).toHaveLength(1);
  });

  it("are not chosen by a column that does not reach whoever asks", () => {
    const access = {
      rows: { kind: "all" as const },
      masked: ["sky"],
      hidden: ["heat"],
      required: [],
      compared: [],
    };
    const asked = (look: RowLook) => () => lookedRows(plain, exact, access, [look]);
    expect(asked(sky)).toThrow();
    expect(asked(warm)).toThrow();
    expect(asked(july)).not.toThrow();
  });

  it("are not asked of a source that does not say how to do it the same", () => {
    expect(() => lookedRows(plain, NUMBERED, null, [sky])).toThrow();
  });
});

describe("the rows that are looked at, written in the query", () => {
  it("go at the end of a whole table, and one after the other", () => {
    const once = keep("select * from readings;\n", [sky]);
    expect(once).toBe(`select * from readings\nwhere "sky" = 'Rain'`);
    expect(keep(once ?? "", [warm])).toBe(
      `select * from readings\nwhere "sky" = 'Rain'\n  and "heat" >= 10 and "heat" < 12.5`,
    );
    expect(keep('SELECT * FROM "my data"."a b" -- all of it', [sky])).toBe(
      `SELECT * FROM "my data"."a b" -- all of it\nwhere "sky" = 'Rain'`,
    );
  });

  it("go around what is not a whole table as it is", () => {
    for (const text of [
      "select sky, heat from readings",
      "select * from readings limit 5",
      "select * from readings where heat > 3 or sky is null",
      "select * from readings, stations",
      "select * from readings r",
      "with a as (select 1) select * from a",
      "select * from readings where day >= {{since}}",
    ]) {
      expect(keep(text, [sky])).toBe(`select d.*\nfrom (\n${text}\n) as d\nwhere "sky" = 'Rain'`);
    }
  });

  it("say the same rows where the source takes two texts as equal", () => {
    const written = keep("select * from readings", [sky], merges);
    expect(written).toBe(
      "select * from readings\nwhere CAST([sky] AS nvarchar(max)) COLLATE bin = N'Rain'",
    );
  });

  it("write each type as the source reads it", () => {
    const looks: RowLook[] = [
      july,
      { kind: "values", column: "wet", type: "boolean", values: ["true", "false"] },
      { kind: "stretch", column: "at", type: "datetime", from: "2026-07-01T04:00:00Z", to: null },
      { kind: "stretch", column: "hour", type: "time", from: "08:00:00", to: "09:00:00" },
    ];
    const named = { ...exact, parameterTypes: { boolean: "boolean" } };
    const dry: RowLook = { kind: "values", column: "wet", type: "boolean", values: ["false"] };
    expect(keep("select * from r", [dry], named)).toContain('"wet" = false');
    const typed = keep("select * from r", looks, merges);
    expect(typed).toContain("[day] >= CAST('2026-07-01' AS date)");
    expect(typed).toContain("[wet] in (cast('1' as bit), cast('0' as bit))");
    expect(typed).toContain("CAST('2026-07-01T04:00:00Z' AS datetime2)");
    expect(typed).toContain("[hour] >= cast(N'08:00:00' as time)");
    // Without declared types, the source gives them that of the column.
    const bare = keep("select * from r", looks, exact);
    expect(bare).toContain(`"day" >= '2026-07-01' and "day" < '2026-08-01'`);
    expect(bare).toContain(`"wet" in (true, false)`);
  });

  it("write a text with quotes, lines and bars whole, or nothing", () => {
    const odd = (value: string): RowLook => ({ ...sky, values: [value] }) as RowLook;
    expect(keep("select * from r", [odd("it's")])).toContain("'it''s'");
    const slashes = { ...POSITIONAL, writtenText: { exact: true as const } };
    expect(keep("select * from r", [odd("a\\b's\nc")], slashes)).toContain("'a\\\\b\\'s\\nc'");
    // In a query, this is a parameter: it cannot be left inside a text.
    expect(keep("select * from r", [odd("{{name}}")])).toBeNull();
  });

  it("are for a person to write where a query inside another is not promised to work", () => {
    expect(keep("select * from r", [sky], POSITIONAL)).toBe(
      "select * from r\nwhere `sky` = 'Rain'",
    );
    expect(keep("select a from r", [sky], POSITIONAL)).toBeNull();
  });
});
