/**
 * The key inventory (`docs/security/key-inventory.md`) names each variable the configuration reads,
 * and each secret with its algorithm, its place and its rotation (ADR 0113).
 *
 * None of this is a hand-copied list: the variables come from the `config.ts` schema itself and
 * from its text, and which are secret, from how that file declares them (`SECRET_VARIABLES`, which
 * comes from `markSecret`, `secret` and `optionalSecret`). The variable name is only a second net:
 * one that is named like a secret and is not declared gives red. So does adding a secret variable
 * to the configuration without naming it in the inventory.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { configSchema, markSecret, SECRET_VARIABLES, secretVariablesOf } from "./config";

const CONFIG_SOURCE = readFileSync(new URL("./config.ts", import.meta.url), "utf8");
const INVENTORY = readFileSync(
  new URL("../../../docs/security/key-inventory.md", import.meta.url),
  "utf8",
);

const SECRETS_HEADING = "## Configuration secrets";
const PLAIN_HEADING = "## Configuration variables that are not secret";
/** The columns of the secrets table, after the name: algorithm, place and rotation. */
const SECRET_COLUMNS = 3;

/** An environment variable name: upper case with at least one underscore, like `S3_REGION`. */
const VARIABLE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

/**
 * Names that say the variable holds a secret: one of these words, or `KEY` as the last word
 * (`MASTER_KEY`, `MASTER_KEY_READ_ONLY`; not `S3_ACCESS_KEY_ID`, which only identifies).
 */
const SECRET_NAME = /(SECRET|PASSWORD|PASSPHRASE|TOKEN|CREDENTIAL)|(^|_)KEY(_READ_ONLY)?$/;

/** The variables the configuration reads: those of its schema and any its text names. */
function variablesRead(source: string, schemaKeys: readonly string[]): string[] {
  const found = new Set<string>(schemaKeys);
  for (const match of source.matchAll(/\benv\.([A-Z][A-Z0-9_]*)/g)) found.add(match[1] ?? "");
  for (const match of source.matchAll(/\benv\["([A-Z][A-Z0-9_]*)"\]/g)) found.add(match[1] ?? "");
  for (const match of source.matchAll(/"([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)"/g)) {
    found.add(match[1] ?? "");
  }
  return [...found].filter((name) => VARIABLE.test(name)).sort();
}

function sectionOf(markdown: string, heading: string): string | null {
  const start = markdown.indexOf(`${heading}\n`);
  if (start < 0) return null;
  const rest = markdown.slice(start + heading.length);
  const end = rest.search(/\n## /);
  return end < 0 ? rest : rest.slice(0, end);
}

interface SecretRow {
  name: string;
  columns: string[];
}

function secretRows(section: string): SecretRow[] {
  const rows: SecretRow[] = [];
  for (const line of section.split("\n")) {
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    const name = /^`([^`]+)`$/.exec(cells[0] ?? "")?.[1];
    if (name !== undefined) rows.push({ name, columns: cells.slice(1) });
  }
  return rows;
}

function plainNames(section: string): string[] {
  // Only the variable names: the section text also names files between quotes.
  return [...section.matchAll(/`([^`]+)`/g)]
    .map((match) => match[1] ?? "")
    .filter((name) => VARIABLE.test(name));
}

export interface InventoryInput {
  /** The variables the configuration reads. */
  read: readonly string[];
  /** Those the configuration declares as secret (`SECRET_VARIABLES`). */
  declaredSecret: readonly string[];
  /** The inventory text. */
  inventory: string;
}

/** What is wrong between the configuration and the inventory. Empty if everything matches. */
export function inventoryProblems({ read, declaredSecret, inventory }: InventoryInput): string[] {
  const problems: string[] = [];
  const secretSection = sectionOf(inventory, SECRETS_HEADING);
  const plainSection = sectionOf(inventory, PLAIN_HEADING);
  if (secretSection === null) problems.push(`falta la sección "${SECRETS_HEADING}"`);
  if (plainSection === null) problems.push(`falta la sección "${PLAIN_HEADING}"`);
  if (secretSection === null || plainSection === null) return problems;

  const rows = secretRows(secretSection);
  const secrets = new Set(rows.map((row) => row.name));
  const plain = new Set(plainNames(plainSection));
  const all = new Set(read);

  for (const row of rows) {
    const empty = row.columns.slice(0, SECRET_COLUMNS).filter((cell) => cell === "").length;
    if (row.columns.length < SECRET_COLUMNS || empty > 0) {
      problems.push(`${row.name}: el inventario no dice su algoritmo, dónde vive y cómo se rota`);
    }
  }
  for (const name of read) {
    const declared = declaredSecret.includes(name);
    const byName = SECRET_NAME.test(name);
    if (secrets.has(name) && plain.has(name)) {
      problems.push(`${name}: está en las dos secciones del inventario`);
      continue;
    }
    if ((declared || byName) && !secrets.has(name)) {
      problems.push(
        `${name}: es un secreto y no está en "${SECRETS_HEADING}" (con su algoritmo, dónde vive y cómo se rota)`,
      );
    }
    if (byName && !declared) {
      problems.push(
        `${name}: su nombre dice que es un secreto y config.ts no la declara con markSecret`,
      );
    }
    if (secrets.has(name) && !declared) {
      problems.push(
        `${name}: el inventario la trata como secreto y config.ts no la declara con markSecret`,
      );
    }
    if (!secrets.has(name) && !plain.has(name) && !declared && !byName) {
      problems.push(`${name}: la configuración lo lee y el inventario no lo nombra`);
    }
  }
  for (const name of [...secrets, ...plain]) {
    if (!all.has(name))
      problems.push(`${name}: el inventario lo nombra y la configuración ya no lo lee`);
  }
  return problems;
}

const SCHEMA_KEYS = Object.keys(configSchema.shape);

describe("el inventario de llaves", () => {
  it("nombra cada variable que lee la configuración, y cada secreto con su algoritmo, lugar y rotación", () => {
    const problems = inventoryProblems({
      read: variablesRead(CONFIG_SOURCE, SCHEMA_KEYS),
      declaredSecret: SECRET_VARIABLES,
      inventory: INVENTORY,
    });
    expect(problems).toEqual([]);
  });

  it("lee lo que la configuración declara secreto, no una lista propia", () => {
    // Including the addresses that carry a password inside, which the name does not give away.
    expect(SECRET_VARIABLES).toEqual(
      expect.arrayContaining([
        "AUTH_SECRET",
        "TICK_SECRET",
        "MASTER_KEY",
        "MASTER_KEY_READ_ONLY",
        "OIDC_CLIENT_SECRET",
        "SMTP_PASSWORD",
        "S3_SECRET_ACCESS_KEY",
        "DATABASE_URL",
        "REDIS_URL",
      ]),
    );
    // The mark is still in the schema `reset-link` builds with `pick`.
    const picked = configSchema.pick({ DATABASE_URL: true, APP_URL: true });
    expect(picked.shape.DATABASE_URL.meta()?.secret).toBe(true);
    expect(picked.shape.APP_URL.meta()?.secret).toBeUndefined();
    expect(SECRET_VARIABLES).not.toContain("APP_URL");
    expect(SECRET_VARIABLES).not.toContain("S3_ACCESS_KEY_ID");
    // The name is a second net: everything that claims to be secret is declared.
    const read = variablesRead(CONFIG_SOURCE, SCHEMA_KEYS);
    for (const name of read.filter((variable) => SECRET_NAME.test(variable))) {
      expect(SECRET_VARIABLES).toContain(name);
    }
    // The inventory names, at least, what requirement SC-05 asked for.
    const section = secretRows(sectionOf(INVENTORY, SECRETS_HEADING) ?? "").map((row) => row.name);
    expect(section).toEqual(
      expect.arrayContaining([
        "MASTER_KEY",
        "AUTH_SECRET",
        "TICK_SECRET",
        "OIDC_CLIENT_SECRET",
        "SMTP_PASSWORD",
        "S3_SECRET_ACCESS_KEY",
      ]),
    );
    expect(INVENTORY).toContain("Passwords of the store's read roles");
  });
});

describe("la regla del inventario, con cada falla armada a propósito", () => {
  const base = (): InventoryInput => ({
    read: variablesRead(CONFIG_SOURCE, SCHEMA_KEYS),
    declaredSecret: SECRET_VARIABLES,
    inventory: INVENTORY,
  });

  it("una variable secreta nueva en la configuración, sin nombrar, da rojo", () => {
    const read = [...base().read, "NUEVA_API_TOKEN"];
    const declaredSecret = [...SECRET_VARIABLES, "NUEVA_API_TOKEN"];
    expect(inventoryProblems({ ...base(), read, declaredSecret })).toEqual([
      expect.stringContaining("NUEVA_API_TOKEN: es un secreto y no está en"),
    ]);
  });

  it("una variable declarada secreta, aunque su nombre no lo diga, da rojo", () => {
    const read = [...base().read, "SEMILLA_DE_FIRMA"];
    const declaredSecret = [...SECRET_VARIABLES, "SEMILLA_DE_FIRMA"];
    expect(inventoryProblems({ ...base(), read, declaredSecret })).toEqual([
      expect.stringContaining("SEMILLA_DE_FIRMA: es un secreto y no está en"),
    ]);
  });

  it("una variable que se llama como un secreto y no está declarada da rojo, con o sin inventario", () => {
    const read = [...base().read, "NUEVA_API_TOKEN"];
    const problems = inventoryProblems({ ...base(), read });
    expect(problems).toContain(
      "NUEVA_API_TOKEN: su nombre dice que es un secreto y config.ts no la declara con markSecret",
    );
    const named = INVENTORY.replace(
      "## Configuration variables that are not secret",
      "## Configuration secrets (another)\n\n## Configuration variables that are not secret",
    ).replace("- `APP_URL`", "- `APP_URL`, `NUEVA_API_TOKEN`");
    expect(inventoryProblems({ ...base(), read, inventory: named })).toContain(
      "NUEVA_API_TOKEN: su nombre dice que es un secreto y config.ts no la declara con markSecret",
    );
  });

  it("una dirección con clave dentro que el inventario trata como secreto y la configuración no declara, da rojo", () => {
    for (const name of ["DATABASE_URL", "REDIS_URL"]) {
      const declaredSecret = SECRET_VARIABLES.filter((variable) => variable !== name);
      expect(inventoryProblems({ ...base(), declaredSecret })).toEqual([
        `${name}: el inventario la trata como secreto y config.ts no la declara con markSecret`,
      ]);
    }
  });

  it("una dirección nueva con clave, declarada y sin nombrar en el inventario, da rojo", () => {
    const read = [...base().read, "OTRA_BASE_URL"];
    const declaredSecret = [...SECRET_VARIABLES, "OTRA_BASE_URL"];
    expect(inventoryProblems({ ...base(), read, declaredSecret })).toEqual([
      expect.stringContaining("OTRA_BASE_URL: es un secreto y no está en"),
    ]);
  });

  it("una variable leída en el texto de la configuración fuera de su esquema también cuenta", () => {
    const source = `${CONFIG_SOURCE}\n  if (env.OTRA_LLAVE_DE_PRUEBA_KEY) problems.length;\n`;
    const read = variablesRead(source, SCHEMA_KEYS);
    expect(read).toContain("OTRA_LLAVE_DE_PRUEBA_KEY");
    expect(inventoryProblems({ ...base(), read })).toEqual(
      expect.arrayContaining([expect.stringContaining("OTRA_LLAVE_DE_PRUEBA_KEY: es un secreto")]),
    );
  });

  it("una variable no secreta nueva también tiene que nombrarse", () => {
    const read = [...base().read, "NUEVO_PLAZO_SECONDS"];
    expect(inventoryProblems({ ...base(), read })).toEqual([
      "NUEVO_PLAZO_SECONDS: la configuración lo lee y el inventario no lo nombra",
    ]);
  });

  it("un secreto puesto entre las variables sin secreto da rojo", () => {
    const inventory = INVENTORY.replace("- `APP_URL`", "- `APP_URL`, `TICK_SECRET`");
    expect(inventoryProblems({ ...base(), inventory })).toEqual([
      "TICK_SECRET: está en las dos secciones del inventario",
    ]);
    const moved = INVENTORY.replace(/^\| `TICK_SECRET`.*\n/m, "").replace(
      "- `APP_URL`",
      "- `APP_URL`, `TICK_SECRET`",
    );
    expect(inventoryProblems({ ...base(), inventory: moved })).toEqual([
      expect.stringContaining("TICK_SECRET: es un secreto y no está en"),
    ]);
  });

  it("un secreto sin su algoritmo, su lugar o su rotación da rojo", () => {
    const inventory = INVENTORY.replace(
      /^(\| `SMTP_PASSWORD`\s*\|)[^|]*\|/m,
      "$1                                                  |",
    );
    expect(inventoryProblems({ ...base(), inventory })).toEqual([
      "SMTP_PASSWORD: el inventario no dice su algoritmo, dónde vive y cómo se rota",
    ]);
  });

  it("un nombre del inventario que la configuración ya no lee da rojo", () => {
    const inventory = INVENTORY.replace("- `APP_URL`", "- `APP_URL`, `VARIABLE_QUE_YA_NO_EXISTE`");
    expect(inventoryProblems({ ...base(), inventory })).toEqual([
      "VARIABLE_QUE_YA_NO_EXISTE: el inventario lo nombra y la configuración ya no lo lee",
    ]);
  });

  it("un inventario sin sus secciones da rojo", () => {
    expect(inventoryProblems({ ...base(), inventory: "# vacío\n" })).toHaveLength(2);
  });
});

// ── What the review found (ADR 0113, "Changes from the review") ─────────────────────

describe("la marca de secreto", () => {
  it("se lee aunque después de marcar se encadene transform, optional, default o partial", () => {
    const trim = (value: string | undefined) => value?.trim();
    const schema = z.object({
      CON_REFINE_URL: markSecret(z.string()).refine((value) => value !== ""),
      CON_TRANSFORM_URL: markSecret(z.string()).transform(trim),
      CON_OPTIONAL_URL: markSecret(z.string()).optional(),
      CON_DEFAULT_URL: markSecret(z.string()).default("x"),
      CON_TODO_URL: markSecret(z.string())
        .optional()
        .transform(trim)
        .refine((value) => value !== ""),
      MARCADA_AL_FINAL_URL: markSecret(z.string().optional().transform(trim)),
      SIN_MARCA_URL: z.string().optional().transform(trim),
      SIN_MARCA_SECONDS: z.coerce.number().default(3),
    });
    expect(secretVariablesOf(schema)).toEqual([
      "CON_REFINE_URL",
      "CON_TRANSFORM_URL",
      "CON_OPTIONAL_URL",
      "CON_DEFAULT_URL",
      "CON_TODO_URL",
      "MARCADA_AL_FINAL_URL",
    ]);
    // A schema derived from the configuration's keeps the same secrets.
    expect(secretVariablesOf(configSchema.partial())).toEqual(SECRET_VARIABLES);
    expect(secretVariablesOf(configSchema)).toEqual(SECRET_VARIABLES);
  });

  it("no alcanza a las variables de la configuración que no la llevan", () => {
    // Those that share the `optionalString` mold with a secret do not inherit its mark.
    for (const name of ["OIDC_CLIENT_ID", "OIDC_NAME", "SMTP_USER", "MAIL_FROM", "S3_ENDPOINT"]) {
      expect(SECRET_VARIABLES).not.toContain(name);
    }
  });
});

describe("retirar la llave vieja", () => {
  const rotation = INVENTORY.slice(INVENTORY.indexOf("## Rotating the master key"));

  it("se decide mirando la base, no la falta de una fila de auditoría", () => {
    // The query that says what is left with each key, and that of the queued queries.
    expect(rotation).toContain("from connection_secret");
    expect(rotation).toContain("from query_job");
    // A workspace without a row may have secrets with the old key (the batch did not reach it, or
    // its own only fail): the inventory cannot say it had nothing to change.
    expect(rotation).not.toMatch(/nothing to (change|reseal|rotate)/);
  });

  it("el inventario nombra cada lugar donde vive algo sellado con la llave maestra", () => {
    const stored = INVENTORY.slice(
      INVENTORY.indexOf("## Derived keys and stored secrets"),
      INVENTORY.indexOf("## Rotating the master key"),
    );
    for (const place of ["connection_secret", "app_setting", "query_job"]) {
      expect(stored).toContain(place);
    }
  });
});
