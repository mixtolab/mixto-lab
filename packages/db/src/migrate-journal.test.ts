/**
 * The comparison of the journal with the files (ADR 0061), without database: each case with what
 * drizzle read and what the database noted. The tests with a real database are in
 * `migrate.test.ts`.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { describe, expect, it } from "vitest";
import { MIGRATIONS_DIR } from "./migrate";
import {
  compareAtStart,
  compareJournal,
  type ExpectedMigration,
  expectedMigrations,
  type JournalRow,
  lastAppliedMillis,
  MigrationJournalError,
  repeatedRows,
} from "./migrate-journal";

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");

const FILES: ExpectedMigration[] = [
  { tag: "0000_uno", createdAt: "1000", millis: 1000, hash: hashOf("uno") },
  { tag: "0001_dos", createdAt: "2000", millis: 2000, hash: hashOf("dos") },
  { tag: "0002_tres", createdAt: "3000", millis: 3000, hash: hashOf("tres") },
];
const row = (file: ExpectedMigration): JournalRow => ({
  hash: file.hash,
  created_at: file.createdAt,
});

describe("a migration recorded more than once", () => {
  it("is named once, with how many times, also without a file; rows without a date do not count", () => {
    const stray = { hash: hashOf("x"), created_at: "1500" };
    const undated = { hash: hashOf("y"), created_at: null };
    const rows = [...FILES.map(row), ...FILES.slice(1, 2).map(row), stray, stray, stray];
    expect(repeatedRows([...rows, undated, undated], FILES)).toEqual([
      { kind: "repeated", tag: "0001_dos", createdAt: "2000", times: 2 },
      { kind: "repeated", tag: "", createdAt: "1500", times: 3 },
    ]);
  });

  it("says which one and what to do", () => {
    const rows = [...FILES.map(row), ...FILES.slice(0, 1).map(row)];
    const { message } = new MigrationJournalError(repeatedRows(rows, FILES));
    expect(message).toContain("0000_uno (date 1000) is recorded 2 times");
    expect(message).toContain("leave a single row with that date");
  });
});

/**
 * The fingerprint is what every migrated database holds: if drizzle computed it another way in a new
 * version, the rest of the tests would pass and no database would match any more (issue #12).
 */
describe("the fingerprint of a migration", () => {
  it("is the SHA-256 of its .sql file, byte by byte", () => {
    const migrations = readMigrationFiles({ migrationsFolder: MIGRATIONS_DIR });
    const expected = expectedMigrations(MIGRATIONS_DIR, migrations);
    expect(expected.length).toBeGreaterThan(0);
    for (const { tag, hash } of expected) {
      const bytes = readFileSync(join(MIGRATIONS_DIR, `${tag}.sql`));
      expect(hash, tag).toBe(createHash("sha256").update(bytes).digest("hex"));
    }
  });
});

describe("compareJournal", () => {
  it("no encuentra nada en una base vacía, ni en una que va por la mitad ni en una al día", () => {
    expect(compareJournal([], FILES)).toEqual([]);
    expect(compareJournal(FILES.slice(0, 2).map(row), FILES)).toEqual([]);
    expect(compareJournal(FILES.map(row), FILES)).toEqual([]);
  });

  it("una migración aplicada cuyo archivo cambió: dice cuál, la huella del archivo y la de la base", () => {
    const rows = FILES.map(row);
    rows[1] = { hash: hashOf("otro"), created_at: "2000" };
    expect(compareJournal(rows, FILES)).toEqual([
      {
        kind: "edited",
        tag: "0001_dos",
        createdAt: "2000",
        expectedHash: hashOf("dos"),
        foundHash: hashOf("otro"),
      },
    ]);
  });

  it("una fila sin archivo con esa fecha, y una sin fecha: las dos cuentan como sin archivo", () => {
    const rows = [...FILES.slice(0, 1).map(row), { hash: hashOf("x"), created_at: "1500" }];
    expect(compareJournal(rows, FILES.slice(0, 1))).toEqual([
      { kind: "unknown", createdAt: "1500", foundHash: hashOf("x") },
    ]);
    expect(compareJournal([{ hash: hashOf("y"), created_at: null }], FILES)).toEqual([
      { kind: "unknown", createdAt: null, foundHash: hashOf("y") },
    ]);
  });

  it("una base de una versión más nueva: toda migración que los archivos no tienen es una fila sin archivo", () => {
    const newer = [...FILES.map(row), { hash: hashOf("cuatro"), created_at: "4000" }];
    expect(compareJournal(newer, FILES)).toEqual([
      { kind: "unknown", createdAt: "4000", foundHash: hashOf("cuatro") },
    ]);
  });

  it("un archivo más viejo que la última aplicada y sin fila: se saltó", () => {
    const rows = [row(FILES[0] as ExpectedMigration), row(FILES[2] as ExpectedMigration)];
    expect(compareJournal(rows, FILES)).toEqual([
      { kind: "skipped", tag: "0001_dos", createdAt: "2000", expectedHash: hashOf("dos") },
    ]);
  });

  it("una migración más nueva que la última aplicada y sin fila está pendiente, no saltada", () => {
    expect(compareJournal([row(FILES[0] as ExpectedMigration)], FILES)).toEqual([]);
  });

  it("junta todo lo que no calza, para que quien opera lo vea de una vez", () => {
    const rows: JournalRow[] = [
      { hash: hashOf("cambiada"), created_at: "1000" },
      { hash: hashOf("x"), created_at: "2500" },
      row(FILES[2] as ExpectedMigration),
    ];
    expect(compareJournal(rows, FILES).map((problem) => problem.kind)).toEqual([
      "edited",
      "unknown",
      "skipped",
    ]);
  });

  it("compara la fecha exacta: 02000 no es 2000", () => {
    const problems = compareJournal([{ hash: FILES[1]?.hash ?? "", created_at: "02000" }], FILES);
    expect(problems.map((problem) => problem.kind)).toContain("unknown");
  });
});

describe("lastAppliedMillis", () => {
  it("es la mayor fecha anotada, sin contar las filas sin fecha", () => {
    expect(lastAppliedMillis([])).toBeUndefined();
    expect(lastAppliedMillis([{ hash: "x", created_at: null }])).toBeUndefined();
    expect(
      lastAppliedMillis([
        { hash: "a", created_at: "3000" },
        { hash: "b", created_at: null },
        { hash: "c", created_at: "1000" },
      ]),
    ).toBe(3000);
  });
});

describe("expectedMigrations", () => {
  it("nombra cada migración de la carpeta y trae la huella que calcula drizzle", () => {
    const migrations = readMigrationFiles({ migrationsFolder: MIGRATIONS_DIR });
    const expected = expectedMigrations(MIGRATIONS_DIR, migrations);
    expect(expected).toHaveLength(migrations.length);
    expect(expected[0]?.tag).toBe("0000_init");
    expect(expected.every((migration) => migration.tag !== "")).toBe(true);
    expect(expected.map((migration) => migration.hash)).toEqual(
      migrations.map((migration) => migration.hash),
    );
    expect(expected.map((migration) => migration.createdAt)).toEqual(
      migrations.map((migration) => String(migration.folderMillis)),
    );
  });

  it("si no puede leer los nombres, nombra por la fecha en vez de fallar", () => {
    const migrations = readMigrationFiles({ migrationsFolder: MIGRATIONS_DIR });
    const expected = expectedMigrations("/no/existe", migrations);
    expect(expected.every((migration) => migration.tag === "")).toBe(true);
  });
});

describe("MigrationJournalError", () => {
  const edited = compareJournal([{ hash: hashOf("otro"), created_at: "1000" }], FILES);

  it("dice qué migración, las dos huellas y qué hacer, y que no hay forma de saltarlo", () => {
    const error = new MigrationJournalError(edited);
    expect(error.message).toContain("0000_uno");
    expect(error.message).toContain(hashOf("uno"));
    expect(error.message).toContain(hashOf("otro"));
    expect(error.message).toContain("ADR 0048");
    expect(error.message).toContain("Nothing was applied");
    expect(error.message).toContain("no setting to skip");
    expect(error.problems).toEqual(edited);
  });

  it("para una base de una versión más nueva manda a la versión que migró o al respaldo", () => {
    const error = new MigrationJournalError(
      compareJournal([...FILES.map(row), { hash: hashOf("n"), created_at: "9000" }], FILES),
    );
    expect(error.message).toContain("restore the backup");
    expect(error.message).toContain("docs/deployment/restore.md");
    // The two guides: the server mode rollback and the serverless one.
    expect(error.message).toContain("docs/deployment/serverless.md");
  });

  it("corta la lista larga y cuenta el resto", () => {
    const many = Array.from({ length: 14 }, (_, index) => ({
      hash: hashOf(String(index)),
      created_at: String(5000 + index),
    }));
    const error = new MigrationJournalError(compareJournal(many, []));
    expect(error.message).toContain("And 4 more.");
    expect(error.problems).toHaveLength(14);
  });

  it("una huella que no tiene la forma de una huella se corta y se cita, no se pega tal cual", () => {
    const hostile = "x".repeat(500);
    const error = new MigrationJournalError(
      compareJournal([{ hash: hostile, created_at: "1000" }], FILES),
    );
    expect(error.message.length).toBeLessThan(2000);
    expect(error.message).toContain(JSON.stringify(hostile.slice(0, 80)));
    expect(error.message).not.toContain("x".repeat(100));
  });
});

/**
 * The fingerprint comes from the file bytes: the same on every machine, or a good database stops
 * matching. A clone that converts line endings (`core.autocrlf`) would leave each `.sql` with CRLF
 * and another fingerprint; `.gitattributes` prevents it (ADR 0061, "Changes from the review").
 */
describe("los bytes de las migraciones", () => {
  const sqlFiles = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith(".sql"));

  it("git saca cada migración con fin de línea LF, tenga la máquina la conversión que tenga", () => {
    expect(sqlFiles.length).toBeGreaterThan(0);
    // Git answers it with the rules of this copy: `eol: lf` beats `core.autocrlf`.
    const answer = execFileSync("git", ["check-attr", "-z", "eol", "--", ...sqlFiles], {
      cwd: MIGRATIONS_DIR,
      encoding: "utf8",
    });
    // With `-z`, each answer is three fields: file, attribute and value.
    const fields = answer.split("\0").slice(0, -1);
    const eolOf = new Map<string, string>();
    for (let i = 0; i < fields.length; i += 3) {
      eolOf.set(fields[i] ?? "", fields[i + 2] ?? "");
    }
    expect(sqlFiles.filter((file) => eolOf.get(file) !== "lf")).toEqual([]);
  });

  it("ninguna migración de esta copia trae un retorno de carro", () => {
    const withCarriageReturn = sqlFiles.filter((file) =>
      readFileSync(join(MIGRATIONS_DIR, file)).includes("\r"),
    );
    expect(withCarriageReturn).toEqual([]);
  });
});

describe("compareAtStart (la app que no migra, ADR 0065)", () => {
  it("una base al día no tiene nada; una vacía o a medias tiene pendientes", () => {
    expect(compareAtStart(FILES.map(row), FILES)).toEqual([]);
    expect(compareAtStart(FILES.slice(0, 2).map(row), FILES)).toEqual([
      { kind: "pending", tag: "0002_tres", createdAt: "3000", expectedHash: hashOf("tres") },
    ]);
    expect(compareAtStart([], FILES).map((problem) => problem.kind)).toEqual([
      "pending",
      "pending",
      "pending",
    ]);
  });

  it("`compareJournal` no devuelve pendientes jamás: es lo que `migrate` va a aplicar", () => {
    expect(compareJournal([], FILES)).toEqual([]);
    expect(compareJournal(FILES.slice(0, 1).map(row), FILES)).toEqual([]);
  });

  it("una migración saltada se cuenta una vez, como saltada, y no también como pendiente", () => {
    const rows = [row(FILES[0] as ExpectedMigration), row(FILES[2] as ExpectedMigration)];
    expect(compareAtStart(rows, FILES).map((problem) => problem.kind)).toEqual(["skipped"]);
  });

  it("suma lo que no calza y lo pendiente, y el mensaje de lo pendiente dice qué hacer", () => {
    const rows = [row(FILES[0] as ExpectedMigration), { hash: hashOf("x"), created_at: "9000" }];
    const problems = compareAtStart(rows, FILES);
    expect(problems.map((problem) => problem.kind)).toEqual(["unknown", "skipped", "skipped"]);
    const pending = compareAtStart(FILES.slice(0, 1).map(row), FILES);
    const message = new MigrationJournalError(pending).message;
    expect(message).toContain("0001_dos (date 2000)");
    expect(message).toContain("is not applied in the database yet");
    expect(message).toContain("does not apply migrations when it starts");
  });
});

describe("what the error says when a fingerprint does not match (issue #12)", () => {
  const editedWith = (hash: string) =>
    new MigrationJournalError(compareJournal([{ hash, created_at: "1000" }], FILES));

  it("points to the line endings, which change the fingerprint of every file", () => {
    expect(editedWith(hashOf("otro")).message).toContain("line endings");
    expect(new MigrationJournalError(compareAtStart([], FILES)).message).not.toContain(
      "line endings",
    );
  });

  it.each([
    ["edited", "1000"],
    ["unknown", "1500"],
  ])("cuts a huge value in place of a fingerprint, also in what is logged: %s", (kind, date) => {
    const huge = "z".repeat(100_000);
    const error = new MigrationJournalError(
      compareJournal([{ hash: huge, created_at: date }], FILES.slice(0, 1)),
    );
    expect(error.problems[0]?.kind).toBe(kind);
    expect(JSON.stringify(error.details).length).toBeLessThan(500);
    expect(error.message.length).toBeLessThan(2_000);
  });

  it("leaves a real fingerprint whole", () => {
    expect(editedWith(hashOf("otro")).problems).toMatchObject([{ foundHash: hashOf("otro") }]);
  });
});
