/**
 * Lo que se puede probar sin un servidor: qué texto se ejecuta, los permisos, los valores y las
 * clases de error.
 */
import { describe, expect, it } from "vitest";
import { sessionSqlMode } from "./connection";
import { toSourceError } from "./errors";
import { activeRoles, writeAccessOf } from "./grants";
import { changesSettingsByHint, firstWordOf, readsServerFiles, startsAsRead } from "./guard";
import { MARIADB_MANIFEST, MYSQL_MANIFEST } from "./manifest";
import { commonTypeOf, paramText, shortestFloat32 } from "./values";

describe("los dos tipos de conexión", () => {
  it("MariaDB no se presenta como MySQL a quien escribe la consulta", () => {
    expect(MYSQL_MANIFEST.dialect.name).toBe("mysql");
    expect(MYSQL_MANIFEST.dialect.grouping.textRoundsFloats).toBe(true);
    // Solo MySQL calcula fórmulas (ADR 0266). Las dos resumen, cada una a su modo (ADR 0267).
    const { grouping, formulas, exactNumbers, ...shared } = MYSQL_MANIFEST.dialect;
    expect(MARIADB_MANIFEST.dialect).toEqual({
      ...shared,
      name: "mariadb",
      grouping: {
        ...grouping,
        exactText: grouping.exactText.replace("0900_bin", "nopad_bin"),
        filteringLosesOrder: true,
      },
    });
    for (const only of Object.keys({ formulas, exactNumbers })) {
      expect(only in MARIADB_MANIFEST.dialect).toBe(false);
    }
  });
});

describe("la primera palabra de una consulta", () => {
  it.each([
    ["  select 1", "select"],
    ["-- nota\nSELECT 1", "select"],
    ["# nota\r\n  with a as (select 1) select 1", "with"],
    ["/* una */ /* otra */show tables", "show"],
    ["((select 1))", "("],
    ["/*+ nota */ select 1", "select"],
    ["--x\nselect 1", undefined],
    ["/*! delete from t */", undefined],
    ["/*M!100100 delete from t */", undefined],
    ["/* sin cerrar", undefined],
    ["", undefined],
  ])("de %j es %j", (sql, word) => {
    expect(firstWordOf(sql)).toBe(word);
  });

  it("solo las lecturas se ejecutan", () => {
    expect(startsAsRead("table t")).toBe(true);
    expect(startsAsRead("analyze table t")).toBe(false);
    expect(startsAsRead("set statement sql_mode='' for select 1")).toBe(false);
    expect(startsAsRead("selecta 1")).toBe(false);
  });

  it("reconoce la indicación SET_VAR", () => {
    expect(changesSettingsByHint("select /*+ set_var(time_zone='+03:00') */ 1")).toBe(true);
    expect(changesSettingsByHint("select /*+\n BKA(t) SET_VAR (x=1) */ 1")).toBe(true);
    expect(changesSettingsByHint("select /*+ BKA(t) */ 1 /* SET_VAR */")).toBe(false);
    expect(changesSettingsByHint("select /*+ a */ 1, /*+ set_var(x=1)")).toBe(true);
    expect(changesSettingsByHint("select /*+*/ 1, 'SET_VAR'")).toBe(false);
  });

  it("un texto lleno de indicaciones sin cerrar se mira de un solo recorrido", () => {
    // Con un recorrido por indicación, este texto pasaría con mucho el tope de la prueba.
    expect(changesSettingsByHint("/*+".repeat(500_000))).toBe(false);
  });

  it("reconoce LOAD_FILE, esté como esté escrito", () => {
    expect(readsServerFiles("select Load_File ('/etc/hosts')")).toBe(true);
    expect(readsServerFiles("select `LOAD_FILE`('/etc/hosts')")).toBe(true);
    expect(readsServerFiles("select /*!load_file*/('/etc/hosts')")).toBe(true);
    expect(readsServerFiles("select load, file from t")).toBe(false);
  });
});

describe("el modo del servidor", () => {
  it("se conserva, sin lo que cambia cómo se lee la consulta", () => {
    expect(
      sessionSqlMode(
        "REAL_AS_FLOAT,PIPES_AS_CONCAT,ANSI_QUOTES,IGNORE_SPACE,ONLY_FULL_GROUP_BY,ANSI,NO_BACKSLASH_ESCAPES",
      ),
    ).toBe("REAL_AS_FLOAT,PIPES_AS_CONCAT,IGNORE_SPACE,ONLY_FULL_GROUP_BY");
    expect(sessionSqlMode("")).toBe("");
    expect(sessionSqlMode("A'; drop")).toBe("");
  });
});

describe("si la credencial puede escribir", () => {
  const none = new Set<string>();
  it.each([
    [
      ["GRANT USAGE ON *.* TO `u`@`%`", "GRANT SELECT, SHOW VIEW ON `b`.* TO `u`@`%`"],
      "not_detected",
    ],
    [["GRANT SELECT (`a`, `b`) ON `b`.`t` TO `u`@`%`"], "not_detected"],
    [["GRANT SELECT, INSERT (`a`) ON `b`.`t` TO `u`@`%`"], "detected"],
    [["GRANT ALL PRIVILEGES ON *.* TO `u`@`%` WITH GRANT OPTION"], "detected"],
    [["GRANT SELECT ON `b`.* TO `u`@`%` WITH GRANT OPTION"], "detected"],
    [["GRANT EXECUTE ON PROCEDURE `b`.`p` TO `u`@`%`"], "detected"],
    [["GRANT PROXY ON ``@`` TO `u`@`%`"], "detected"],
    [["GRANT `lector`@`%` TO `u`@`%`"], "unknown"],
    [["GRANT `lector` TO `u`@`%`", "SET DEFAULT ROLE `lector` FOR `u`@`%`"], "unknown"],
    [["REVOKE INSERT ON `b`.* FROM `u`@`%`"], "unknown"],
  ])("%j es %s", (grants, expected) => {
    expect(writeAccessOf(grants, none)).toBe(expected);
  });

  it("un rol activo no deja nada sin mirar", () => {
    const grants = ["GRANT `lector`@`%` TO `u`@`%`", "GRANT SELECT ON `b`.* TO `u`@`%`"];
    expect(writeAccessOf(grants, activeRoles("`lector`@`%`"))).toBe("not_detected");
    expect(writeAccessOf(grants, activeRoles("lector"))).toBe("not_detected");
    expect(writeAccessOf(grants, activeRoles("NONE"))).toBe("unknown");
    expect(activeRoles(null).size).toBe(0);
  });
});

describe("los valores", () => {
  const field = (
    columnType: number,
    more: { characterSet?: number; columnLength?: number } = {},
  ) => ({
    name: "c",
    columnType,
    characterSet: 45,
    columnLength: 10,
    ...more,
  });

  it("el texto en bytes es binario y el resto texto", () => {
    expect(commonTypeOf(field(253))).toBe("text");
    expect(commonTypeOf(field(253, { characterSet: 63 }))).toBe("binary");
    expect(commonTypeOf(field(16, { columnLength: 1 }))).toBe("boolean");
    expect(commonTypeOf(field(11))).toBe("text");
    expect(commonTypeOf({ ...field(252), extendedFormat: "json" })).toBe("json");
  });

  it("un FLOAT vuelve con las cifras que tenía", () => {
    for (const value of [1.1, -0.125, 123456.7, 3.4e38, 0]) {
      expect(shortestFloat32(Math.fround(value))).toBe(value);
    }
  });

  it("un instante se manda como hora de UTC", () => {
    expect(paramText({ name: "p1", type: "datetime", value: "2031-03-04T08:15:30.25Z" })).toBe(
      "2031-03-04 08:15:30.25",
    );
    expect(paramText({ name: "p1", type: "boolean", value: false })).toBe("0");
    expect(paramText({ name: "p1", type: "integer", value: "18446744073709551615" })).toBe(
      "18446744073709551615",
    );
  });
});

describe("las clases de error", () => {
  const server = (errno: number, sqlState: string) =>
    Object.assign(new Error("secreto en el mensaje de la fuente"), { errno, sqlState });

  it.each([
    [server(1045, "28000"), "authentication"],
    [server(1142, "42000"), "permission"],
    [server(1792, "25006"), "permission"],
    [server(1049, "42000"), "configuration"],
    [server(3024, "HY000"), "timeout"],
    [server(1969, "70100"), "timeout"],
    [server(1040, "08004"), "limit_exceeded"],
    [server(1064, "42000"), "syntax"],
    [server(1267, "HY000"), "syntax"],
    [server(1213, "40001"), "unavailable"],
    [Object.assign(new Error("x"), { code: "ECONNREFUSED" }), "unavailable"],
    [Object.assign(new Error("x"), { code: "ETIMEDOUT" }), "timeout"],
    [Object.assign(new Error("x"), { code: "HANDSHAKE_SSL_ERROR" }), "configuration"],
    [new Error("algo"), "unavailable"],
  ])("%o es %s", (error, errorClass) => {
    const converted = toSourceError(error);
    expect(converted.errorClass).toBe(errorClass);
    expect(converted.message).not.toContain("secreto");
  });
});
