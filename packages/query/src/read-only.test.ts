/**
 * El filtro de solo lectura. Las consultas son inventadas.
 */
import { isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { prepareQuery } from "./compile";
import type { QueryContext } from "./context";
import { assertReadOnly, readOnlyProblems, STATEMENT_START_WORDS } from "./read-only";
import { LEX_WORK_LIMIT } from "./template";
import { declare } from "./testing/declarations";
import {
  INLINE,
  NAME_BACKSLASH,
  NAMED,
  NO_SEMICOLON,
  NUMBERED,
  POSITIONAL,
  TEXT_BACKSLASH,
  TYPED,
} from "./testing/dialects";

const DIALECTS = [NUMBERED, POSITIONAL, NAMED, INLINE];

const CONTEXT: QueryContext = {
  user: { email: "ana@ejemplo.test", groups: ["ventas"] },
  workspace: { timezone: "UTC", weekStart: 1 },
  now: new Date("2031-06-04T12:00:00Z"),
};

const codes = (sql: string, dialect = NUMBERED) =>
  readOnlyProblems(sql, dialect).map((p) =>
    p.word === undefined ? p.problem : `${p.problem}:${p.word}`,
  );

describe("lo que pasa", () => {
  const READS = [
    "select * from pedidos",
    "SELECT 1;",
    "select 1 ;  ",
    "  (select 1) union all (select 2)",
    "with t as (select 1 as n) select n from t",
    "values (1), (2)",
    "select 'insert into x' as nota",
    "select 1 -- delete todo\n",
    "select 1 /* update; drop */",
    "select p.update, p.delete from pedidos p",
    "select @into, :lock from t",
    "select replace(nombre, 'a', 'b') from clientes",
    "select actualizado, borrado, insertado from t",
    "select * from t where nota = 'a;b'",
    "select 'it''s' from t",
    // Las palabras de los candados de filas, fuera de su cláusula o donde no son código.
    "select share, key, nowait from t",
    "select t.share, s.for share from t, s",
    "select sum(share) as share from t group by share order by share",
    "select substring(nombre from 1 for 3) share from t",
    "select 'for share' as a, 'for key share nowait' as b, 'for update' as c from t",
    "select 1 -- for key share\n",
    "select 1 /* for no key update skip locked */",
    "select 1 /* for share */ from t -- for update of t\n",
  ];
  for (const sql of READS) {
    it(JSON.stringify(sql), () => {
      for (const dialect of DIALECTS) expect(codes(sql, dialect)).toEqual([]);
    });
  }

  it("un nombre citado no es una palabra", () => {
    expect(codes('select "delete" from t', NUMBERED)).toEqual([]);
    expect(codes("select `delete` from t", POSITIONAL)).toEqual([]);
    expect(codes("select [delete] from t", NAMED)).toEqual([]);
  });

  it("un nombre citado no es una cláusula de candados", () => {
    expect(codes('select "for share", "for key share" from t', NUMBERED)).toEqual([]);
    expect(codes('select "for" share from t', NUMBERED)).toEqual([]);
    expect(codes('select * from t for "share"', NUMBERED)).toEqual([]);
    expect(codes("select `for share`, `for key share` from t", POSITIONAL)).toEqual([]);
    expect(codes("select [for share], [for key share] from t", NAMED)).toEqual([]);
  });
});

describe("lo que se rechaza", () => {
  it("lo que no empieza leyendo", () => {
    expect(codes("delete from pedidos")).toEqual(["not_a_read:delete", "write_word:delete"]);
    expect(codes("drop table pedidos")).toEqual(["not_a_read:drop"]);
    expect(codes("explain analyze select 1")).toEqual(["not_a_read:explain"]);
    expect(codes("")).toEqual(["not_a_read"]);
    expect(codes("-- nada")).toEqual(["not_a_read"]);
    expect(codes('"select" 1')).toEqual(["not_a_read:1"]);
  });

  it("más de una sentencia", () => {
    expect(codes("select 1; drop table pedidos")).toEqual(["multiple_statements"]);
    expect(codes("select 1;;select 2")).toEqual(["multiple_statements"]);
    expect(codes("select 1; -- nada más\n")).toEqual([]);
  });

  it("una lectura que escribe", () => {
    expect(codes("with x as (delete from t returning *) select * from x")).toEqual([
      "write_word:delete",
    ]);
    expect(codes("select * into copia from pedidos")).toEqual(["write_word:into"]);
    expect(codes("select * from pedidos for update")).toEqual(["write_word:update"]);
    expect(codes("select * from t lock in share mode")).toEqual(["write_word:lock"]);
    expect(codes("WITH x AS (select 1) INSERT INTO t select * from x")).toEqual([
      "write_word:INSERT",
      "write_word:INTO",
    ]);
  });

  describe("una lectura que toma candados de filas", () => {
    const CLAUSES: [string, string][] = [
      ["for update", "write_word:update"],
      ["for no key update", "write_word:update"],
      ["for share", "write_word:share"],
      ["for key share", "write_word:share"],
    ];
    const SUFFIXES = ["", " nowait", " skip locked", " of pedidos", " of pedidos, c nowait"];

    for (const [clause, problem] of CLAUSES) {
      it(clause, () => {
        for (const dialect of DIALECTS) {
          for (const suffix of SUFFIXES) {
            const sql = `select * from pedidos, clientes c ${clause}${suffix}`;
            expect(codes(sql, dialect), sql).toEqual([problem]);
          }
          // Dentro de una subconsulta y de un `with`.
          for (const sql of [
            `select * from (select * from pedidos ${clause}) p`,
            `select * from pedidos where id in (select id from clientes ${clause} skip locked)`,
            `with p as (select * from pedidos ${clause} nowait) select * from p`,
            `with p as materialized (select * from pedidos ${clause}) select * from p`,
            `(select 1 from pedidos ${clause}) union all (select 2)`,
          ]) {
            expect(codes(sql, dialect), sql).toEqual([problem]);
          }
        }
      });
    }

    it("con mayúsculas, saltos de línea y comentarios al medio", () => {
      expect(codes("SELECT * FROM pedidos FOR KEY SHARE")).toEqual(["write_word:SHARE"]);
      expect(codes("select * from pedidos For\n\tShare")).toEqual(["write_word:Share"]);
      expect(codes("select * from pedidos for /* candado */ share")).toEqual(["write_word:share"]);
      expect(codes("select * from pedidos for -- uno\n key -- otro\n share")).toEqual([
        "write_word:share",
      ]);
      // Un carácter de control al medio cuenta como espacio: hay fuentes que lo leen así.
      expect(codes("select * from pedidos for\x01share")).toEqual(["write_word:share"]);
      expect(codes("select * from pedidos for\x1fkey\x0bshare")).toEqual(["write_word:share"]);
    });

    it("pegada a un número, y dentro de lo que una fuente lee como consulta", () => {
      expect(codes("select * from t where a = 1for share")).toEqual(["write_word:share"]);
      expect(codes("select * from t where a = 1.for key share")).toEqual(["write_word:share"]);
      expect(codes("select * from t where a = 1e5for share")).toEqual(["write_word:share"]);
      expect(codes("select * from t for /*! share */")).toEqual(["write_word:share"]);
      expect(codes("select * from t /*!50000 for key share */")).toEqual(["write_word:share"]);
    });

    it("lo que cuesta: `share` como columna justo después de `for` hay que calificarla o citarla", () => {
      expect(codes("select substring(nombre from 1 for share) from t")).toEqual([
        "write_word:share",
      ]);
      expect(codes("select substring(nombre from 1 for t.share) from t")).toEqual([]);
      expect(codes('select substring(nombre from 1 for "share") from t')).toEqual([]);
    });
  });

  it("un número pegado a una palabra que escribe", () => {
    // Hay fuentes que leen el número y después la palabra: `1into` es `1 into`.
    expect(codes("select 1into copia")).toEqual(["write_word:1into"]);
    expect(codes("select 1e5into copia")).toEqual(["write_word:1e5into"]);
    expect(codes("select 1.into copia")).toEqual(["write_word:into"]);
    expect(codes("select 1.5into copia")).toEqual(["write_word:5into"]);
    expect(codes("select * from t where a = 1.for update")).toEqual(["write_word:update"]);
    expect(codes("with x as (select 1)select 2INTO copia")).toEqual(["write_word:2INTO"]);
    // Un nombre que termina en dígito sigue siendo un nombre.
    expect(codes("select t1.into, t1.update from t1")).toEqual([]);
    expect(codes('select "t".into, a.b.lock from t')).toEqual([]);
    expect(codes("select 10, 1.5, 2e3, x1into from t")).toEqual([]);
  });

  it("lo que una fuente lee como comentario y otra como consulta", () => {
    // Para unas fuentes es un comentario; para otras, consulta.
    expect(codes("select 1 /*! ; drop table t */")).toContain("multiple_statements");
    expect(codes("select 1 /*!50000 into outfile 'x' */")).toEqual(["write_word:into"]);
    expect(codes("select 1 # \n; delete from t")).toContain("multiple_statements");
    expect(codes("select 1 --x\n into t")).toEqual(["write_word:into"]);
    // `--` pegado no es comentario en todas las fuentes: se rechaza, y con espacio pasa.
    expect(codes("select 1 --delete\n")).toEqual(["write_word:delete"]);
    expect(codes("select 1 -- delete\n")).toEqual([]);
    // Un texto que cierra distinto según las barras invertidas.
    expect(codes("select 'a\\' ; delete from t; --'")).toContain("multiple_statements");
  });

  it("no repite el mismo problema", () => {
    expect(codes("select 1 /* a */ /* b */ ; delete ; delete")).toEqual([
      "multiple_statements",
      "write_word:delete",
    ]);
  });

  it("corta la palabra larga y no lee lo que no alcanza", () => {
    const long = `a${"x".repeat(200)}`;
    const [problem] = readOnlyProblems(long, NUMBERED);
    expect(problem?.word).toHaveLength(64);
    // Cada variante dobla las lecturas: con todas, un texto largo no se lee entero.
    const triggers = "\\ # -- \r /*! $ ''' q' ` ";
    const huge = `select ${triggers}${" ".repeat(LEX_WORK_LIMIT / 512)}`;
    expect(codes(huge)).toEqual(["too_complex"]);
  });
});

describe("el error", () => {
  it("dice cada problema, y nunca un valor", () => {
    const declarations = [declare.text("nombre")];
    for (const dialect of [NUMBERED, INLINE]) {
      const prepared = prepareQuery({
        text: "select * from t where nombre = {{nombre}}; delete from t",
        declarations,
        input: { nombre: "secreto-que-no-sale-77" },
        context: CONTEXT,
        dialect,
        literal: (param) => `'${String(param.value)}'`,
      });
      try {
        assertReadOnly(prepared.skeleton, dialect);
        expect.unreachable();
      } catch (error) {
        expect(isAppError(error) && error.details.reason).toBe("not_read_only");
        expect(isAppError(error) && error.details.problems).toEqual([
          { problem: "multiple_statements" },
          { problem: "write_word", word: "delete" },
        ]);
        expect(JSON.stringify(error)).not.toContain("secreto");
      }
    }
  });

  it("una conversión escrita junto a un parámetro pasa (la que pide un valor sin lugar que le dé tipo)", () => {
    const prepared = prepareQuery({
      text: "select * from t where {{desde}}::int < {{hasta}}::int",
      declarations: [declare.number("desde"), declare.number("hasta")],
      input: { desde: 10, hasta: 9 },
      context: CONTEXT,
      dialect: NUMBERED,
    });
    // El motor deja un espacio después de cada marca; `$1 ::int` sigue siendo la conversión.
    expect(prepared.sql).toBe("select * from t where $1 ::int < $2 ::int");
    expect(() => assertReadOnly(prepared.skeleton, NUMBERED)).not.toThrow();
  });

  it("la marca con su tipo pasa, y deja de hacer falta la conversión a mano", () => {
    const prepared = prepareQuery({
      text: "select * from t where {{desde}} < {{hasta}}",
      declarations: [declare.number("desde"), declare.number("hasta")],
      input: { desde: 10, hasta: 9 },
      context: CONTEXT,
      dialect: TYPED,
    });
    expect(prepared.sql).toBe("select * from t where CAST($1 AS numeric) < CAST($2 AS numeric)");
    expect(prepared.skeleton).toBe(prepared.sql);
    expect(() => assertReadOnly(prepared.skeleton, TYPED)).not.toThrow();
    // Quien ya la había escrito a mano sigue pasando: convierte lo que ya tiene tipo.
    const byHand = prepareQuery({
      text: "select * from t where {{desde}}::int < {{hasta}}::int",
      declarations: [declare.number("desde"), declare.number("hasta")],
      input: { desde: 10, hasta: 9 },
      context: CONTEXT,
      dialect: TYPED,
    });
    expect(byHand.sql).toBe(
      "select * from t where CAST($1 AS numeric) ::int < CAST($2 AS numeric) ::int",
    );
    expect(() => assertReadOnly(byHand.skeleton, TYPED)).not.toThrow();
  });

  it("un valor no cambia lo que ve el filtro", () => {
    const prepared = prepareQuery({
      text: "select * from t where nombre = {{nombre}}",
      declarations: [declare.text("nombre")],
      input: { nombre: "x'; delete from t; --" },
      context: CONTEXT,
      dialect: INLINE,
      literal: (param) => `'${String(param.value).replaceAll("'", "''")}'`,
    });
    expect(prepared.skeleton).toBe("select * from t where nombre = 0");
    expect(() => assertReadOnly(prepared.skeleton, INLINE)).not.toThrow();
  });
});

describe("el filtro lee los textos con el escape que declara el dialecto", () => {
  it("lo que la fuente lee como consulta no pasa por texto", () => {
    // La barra escapa en los textos y no en los nombres. La fuente lee: el texto `x'`, el nombre
    // `a\` y, después, `delete from t`. Con cualquier otro reparto de escapes, el `delete` queda
    // dentro de un texto o de un nombre sin cerrar.
    const sql = `select 'x\\'' , "a\\" delete from t`;
    expect(codes(sql, TEXT_BACKSLASH)).toContain("write_word:delete");
    // Y al revés: barra en los nombres, comilla repetida en los textos.
    const reversed = "select 'x\\' , `a\\`` delete from t";
    expect(codes(reversed, NAME_BACKSLASH)).toContain("write_word:delete");
  });

  it("un texto con su comilla escapada sigue siendo un texto", () => {
    expect(codes("select 'O\\'Brien' as cliente from t", TEXT_BACKSLASH)).toEqual([]);
    expect(codes("select 'O''Brien' as cliente from t", NAME_BACKSLASH)).toEqual([]);
    expect(codes("select 'no'' delete' as nota from t", NAME_BACKSLASH)).toEqual([]);
    expect(codes("select 'no'' delete' as nota from t", NUMBERED)).toEqual([]);
  });

  it("con una barra antes de la comilla, basta que una lectura vea la palabra para rechazar", () => {
    // El costo de siempre del filtro: si alguna fuente pudiera leerlo como consulta, no pasa.
    expect(codes("select 'no\\' delete' as nota from t", TEXT_BACKSLASH)).toEqual([
      "write_word:delete",
    ]);
  });
});

describe("un texto con escapes que sigue en la línea siguiente", () => {
  // Hay fuentes en que un texto sigue en el trozo entre comillas de la línea siguiente, y ese
  // trozo se lee igual que el primero: detrás de `E'x'`, en `'\''` la barra escapa la comilla,
  // aunque en un texto suelto no lo haga. Leído trozo por trozo, lo que la fuente ve como
  // consulta quedaba dentro de un texto en todas las lecturas.
  it("lo que la fuente lee como consulta no pasa por texto", () => {
    const head = "select E'x'\n'\\'' as a, 'a\\' as b";
    expect(codes(`${head}; delete from t --'`)).toEqual(
      expect.arrayContaining(["multiple_statements", "write_word:delete"]),
    );
    expect(codes(`${head} into t2`)).toContain("write_word:into");
    expect(codes(`${head} into t2 --'`)).toContain("write_word:into");
  });

  it("entre los dos trozos caben espacios, saltos de línea y comentarios de línea", () => {
    for (const gap of ["\n", "\r", "\r\n", " \t\n  ", " -- nota\n", "\n-- nota\n\n -- otra\n"]) {
      const sql = `select E'x'${gap}'\\'' as a, 'a\\' as b into t2`;
      expect(codes(sql), JSON.stringify(gap)).toContain("write_word:into");
    }
  });

  it("el texto puede seguir en más de un trozo", () => {
    const sql = "select E'x'\n'y'\n'\\'' as a, 'a\\' as b into t2";
    expect(codes(sql)).toContain("write_word:into");
  });

  it("vale también con la `e` minúscula y con el dialecto de una fuente sin parámetros", () => {
    const sql = "select e'x'\n'\\'' as a, 'a\\' as b into t2";
    expect(codes(sql)).toContain("write_word:into");
    expect(codes(sql, INLINE)).toContain("write_word:into");
  });

  it("un texto que sigue en otra línea, sin nada que una lectura vea como consulta, pasa", () => {
    expect(codes("select E'x'\n'y' as a, 'b' as c from t")).toEqual([]);
    expect(codes("select 'x'\n'delete' as nota from t")).toEqual([]);
  });
});

describe("una fuente que separa sentencias sin punto y coma", () => {
  it("rechaza una segunda sentencia escrita detrás de una lectura", () => {
    // Lo que dejó anotado el ADR 0031: en una fuente así esto son dos sentencias.
    expect(codes("select 1 drop table t", NO_SEMICOLON)).toEqual(["multiple_statements:drop"]);
    expect(codes("select 1\ndrop table t", NO_SEMICOLON)).toEqual(["multiple_statements:drop"]);
    expect(codes("select 1 exec sp_borrar", NO_SEMICOLON)).toEqual(["multiple_statements:exec"]);
    expect(codes("select 1 EXECUTE sp_borrar", NO_SEMICOLON)).toEqual([
      "multiple_statements:EXECUTE",
    ]);
    expect(codes("select * from t truncate table t", NO_SEMICOLON)).toEqual([
      "multiple_statements:truncate",
    ]);
    expect(codes("select 1 create table x (n int)", NO_SEMICOLON)).toEqual([
      "multiple_statements:create",
    ]);
    expect(codes("select 1 grant select on t to public", NO_SEMICOLON)).toEqual([
      "multiple_statements:grant",
    ]);
    expect(codes("select 1 use otra", NO_SEMICOLON)).toEqual(["multiple_statements:use"]);
    // Las palabras que escriben siguen siendo palabras que escriben.
    expect(codes("select 1 delete from t", NO_SEMICOLON)).toEqual(["write_word:delete"]);
  });

  it("cada palabra que abre una sentencia se rechaza", () => {
    for (const word of STATEMENT_START_WORDS) {
      expect(codes(`select 1 ${word} algo`, NO_SEMICOLON), word).toEqual([
        `multiple_statements:${word}`,
      ]);
      // Pegada a un número cuenta igual: hay fuentes que leen el número y después la palabra.
      expect(codes(`select 1${word} algo`, NO_SEMICOLON), word).toEqual([
        `multiple_statements:1${word}`,
      ]);
      expect(codes(`select 1.${word} algo`, NO_SEMICOLON), word).toEqual([
        `multiple_statements:${word}`,
      ]);
    }
  });

  it("la busca en toda la sentencia, y nunca en un texto, un nombre ni un comentario", () => {
    expect(codes("select * from (select 1 drop table t) x", NO_SEMICOLON)).toEqual([
      "multiple_statements:drop",
    ]);
    expect(codes("with a as (select 1) select * from a exec p", NO_SEMICOLON)).toEqual([
      "multiple_statements:exec",
    ]);
    const READS = [
      "select 'drop table t' as nota",
      "select [drop], [set], [use] from t",
      "select t.[open], t.[close] from precios t",
      "select p.set, p.use, p.drop from t p",
      "select 1 -- drop table t\n",
      "select 1 /* exec p */",
      "select @use, @set from t",
      "select top 5 * from t order by n offset 0 rows fetch next 5 rows only",
      "select case when n > 0 then 1 else 0 end as positivo from t",
      "select replace(nombre, 'a', 'b'), iif(n > 0, 1, 0) from t",
      "select dropped, settings, used, creates, callback from t",
    ];
    for (const sql of READS) expect(codes(sql, NO_SEMICOLON), sql).toEqual([]);
  });

  it("donde hace falta el punto y coma, esas palabras son nombres como cualquiera", () => {
    for (const dialect of DIALECTS) {
      expect(codes("select set, use, open, close from t", dialect)).toEqual([]);
      expect(codes("select 1 drop table t", dialect)).toEqual([]);
    }
    // Ahí la segunda sentencia necesita su punto y coma, y eso ya se rechaza.
    expect(codes("select 1; drop table t", NUMBERED)).toEqual(["multiple_statements"]);
  });

  it("el punto y coma se rechaza igual en una fuente que no lo pide", () => {
    expect(codes("select 1; select 2", NO_SEMICOLON)).toEqual(["multiple_statements"]);
    expect(codes("select 1; drop table t", NO_SEMICOLON)).toEqual([
      "multiple_statements",
      "multiple_statements:drop",
    ]);
  });

  it("corta la consulta entera, con la palabra en el error", () => {
    try {
      assertReadOnly("select 1 drop table t", NO_SEMICOLON);
      expect.unreachable();
    } catch (error) {
      expect(isAppError(error) && error.details.reason).toBe("not_read_only");
      expect(isAppError(error) && error.details.problems).toEqual([
        { problem: "multiple_statements", word: "drop" },
      ]);
    }
  });
});

describe("las funciones que llegan al servidor (ADR 0234)", () => {
  const REFUSED: readonly (readonly [string, string])[] = [
    ["select pg_read_file('/etc/passwd')", "server_access:pg_read_file"],
    ["select PG_Read_Binary_File('x')", "server_access:PG_Read_Binary_File"],
    ["select pg_catalog.\"pg_read_file\"('x')", "server_access:pg_read_file"],
    ["select pg_catalog /* a */ . pg_stat_file('x')", "server_access:pg_stat_file"],
    ["select ('x'::text).pg_read_file", "server_access:pg_read_file"],
    ["select * from pg_ls_waldir()", "server_access:pg_ls_waldir"],
    ["select * from pg_hba_file_rules", "server_access:pg_hba_file_rules"],
    ["select * from pg_file_settings", "server_access:pg_file_settings"],
    ["select lo_export(1, '/tmp/x')", "server_access:lo_export"],
    ["select 1lo_import('x')", "server_access:1lo_import"],
    ["select * from dblink('host=x', 'select 1') as t(a int)", "server_access:dblink"],
    ["select dblink_exec('host=x', 'select 1')", "server_access:dblink_exec"],
    [
      "select query_to_xml('select pg_' || 'read_file(1)', true, true, '')",
      "server_access:query_to_xml",
    ],
    ["select * from ts_stat('select 1')", "server_access:ts_stat"],
    // Dentro de un texto o un comentario tampoco: no hace falta distinguirlos.
    ["select 'pg_read_file' as nombre", "server_access:pg_read_file"],
    ["select 1 -- lo_export", "server_access:lo_export"],
  ];

  it.each(REFUSED)("rechaza %s", (sql, expected) => {
    expect(codes(sql)).toContain(expected);
  });

  it("rechaza un nombre escrito con códigos, que las escondería", () => {
    expect(codes("select U&\"pg\\005Fread\\005Ffile\"('x')")).toContain('server_access:U&"');
    expect(codes('select u&"d\\0061ta" from t')).toContain('server_access:U&"');
  });

  it("también en una consulta preparada, con el valor aparte", () => {
    const { skeleton } = prepareQuery({
      text: "select query_to_xml({{consulta}}, true, true, '')",
      declarations: [declare.text("consulta")],
      input: { consulta: "select pg_read_file('x')" },
      context: CONTEXT,
      dialect: NUMBERED,
    });
    expect(() => assertReadOnly(skeleton, NUMBERED)).toThrow(/only reads/);
  });

  it.each([
    "select solo_importe, modelo_importacion, hello_export from ventas",
    "select pg_lsn, pg_tables_list, mi_pg_read_file from t",
    "select tipo_dblink, dblinks from t",
    'select u & 1, "a&b" from t',
  ])("deja pasar %s", (sql) => {
    expect(codes(sql)).toEqual([]);
  });
});
