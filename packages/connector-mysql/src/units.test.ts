/**
 * What can be tested without a server: what text runs, the permissions, the values and the error
 * classes.
 */

import { shortestFloat32 } from "@mixto/connectors";
import { describe, expect, it } from "vitest";
import { sessionSqlMode } from "./connection";
import { timedOut, toSourceError } from "./errors";
import { calculatesFormulas, namesValues } from "./formula-check";
import { MARIADB_FORMULAS } from "./formulas";
import { activeRoles, writeAccessOf } from "./grants";
import { changesSettingsByHint, firstWordOf, readsServerFiles, startsAsRead } from "./guard";
import { MARIADB_MANIFEST, MYSQL_MANIFEST } from "./manifest";
import { commonTypeOf, paramText } from "./values";

describe("los dos tipos de conexión", () => {
  it("MariaDB no se presenta como MySQL a quien escribe la consulta", () => {
    expect(MYSQL_MANIFEST.dialect.name).toBe("mysql");
    expect(MYSQL_MANIFEST.dialect.grouping.textRoundsFloats).toBe(true);
    // Both summarize and calculate formulas, each in its own way (ADR 0266, 0267 and 0270).
    const { grouping, formulas, ...shared } = MYSQL_MANIFEST.dialect;
    const { valueTypes, formulas: own, ...mariadb } = MARIADB_MANIFEST.dialect;
    expect(mariadb).toEqual({
      ...shared,
      name: "mariadb",
      grouping: {
        ...grouping,
        exactText: grouping.exactText.replace("0900_bin", "nopad_bin"),
        filteringLosesOrder: true,
      },
      exactNumbers: { whole: 27, decimals: 30 },
    });
    expect(Object.keys(own).sort()).toEqual(Object.keys(formulas).sort());
    // Only MariaDB has to say what type what it names is.
    expect(own.once).toContain("{3}");
    expect(valueTypes.text).toContain("nopad_bin");
    expect("valueTypes" in MYSQL_MANIFEST.dialect).toBe(false);
  });
});

describe("si el servidor calcula bien las fórmulas (ADR 0270)", () => {
  const good = Array.from({ length: 8 }, () => [1, "1"]);

  it("solo si todo volvió igual y en todas las filas", async () => {
    expect(await calculatesFormulas(async () => good)).toBe(true);
    expect(await calculatesFormulas(async () => [...good.slice(1), [1, 0]])).toBe(false);
    expect(await calculatesFormulas(async () => [...good.slice(1), [1, null]])).toBe(false);
    expect(await calculatesFormulas(async () => good.slice(1))).toBe(false);
  });

  it("al que le falta una función no le sirve; si no alcanzó a contestar, no se sabe", async () => {
    const missing = toSourceError(
      Object.assign(new Error("no"), { errno: 1305, sqlState: "42000" }),
    );
    expect(await calculatesFormulas(() => Promise.reject(missing))).toBe(false);
    // To an account that only reads it says it cannot run it, though what happens is that it does
    // not exist.
    const denied = toSourceError(
      Object.assign(new Error("no"), { errno: 1370, sqlState: "42000" }),
    );
    expect(denied.errorClass).toBe("permission");
    expect(await calculatesFormulas(() => Promise.reject(denied))).toBe(false);
    const late = timedOut();
    await expect(calculatesFormulas(() => Promise.reject(late))).rejects.toBe(late);
  });

  it("toda plantilla que pasa un valor por un JSON se reconoce, y ninguna otra", () => {
    for (const template of Object.values(MARIADB_FORMULAS)) {
      expect(namesValues(template)).toBe(template.includes("JSON"));
    }
    expect(namesValues(MARIADB_FORMULAS.once)).toBe(true);
    expect(namesValues("SELECT 1")).toBe(false);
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
    // With a hint-driven walk, this text would far exceed the test's cap.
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

  it("says what to change when the encryption of both does not match", () => {
    const client = (code: string) =>
      toSourceError(Object.assign(new Error("x"), { code })).help?.text.en;
    expect(client("HANDSHAKE_NO_SSL_SUPPORT")).toContain("choose «Do not encrypt»");
    expect(client("HANDSHAKE_SSL_ERROR")).toContain("choose «Encrypt without verifying»");
    const required = toSourceError(server(3159, "HY000"));
    expect(required.errorClass).toBe("configuration");
    expect(required.help?.text.en).toContain("choose «Encrypt and verify the certificate»");
    expect(toSourceError(server(1045, "28000")).help).toBeUndefined();
  });
});
