/**
 * Los datos de prueba de la suite de conformidad. Los define la suite, no el conector: así
 * todos los conectores se miden contra lo mismo. Quien prueba un conector los carga en su
 * fuente de prueba (`ConformanceHarness.start`) con los medios de esa fuente, y la suite los
 * lee de vuelta por el conector.
 *
 * Cinco tablas:
 * - `types`: una columna por cada tipo común y los casos que suelen fallar: nulos, decimales de
 *   alta precisión, enteros que no caben en un número de máquina, fechas con zona y texto fuera
 *   de ASCII.
 * - `long`: 250 filas numeradas, para los lotes y el límite de filas.
 * - `hostile`: valores armados para romper una consulta que los pega en el texto o los escapa
 *   mal.
 * - `hostile_column`: una columna con comillas y barras invertidas en su nombre.
 * - `hostile_table`: una tabla con comillas y barras invertidas en su nombre.
 *
 * Las dos últimas están separadas porque hay fuentes que aceptan nombres raros en las columnas y
 * no en las tablas.
 *
 * Aparte va la de las fórmulas (ADR 0228), solo si el dialecto declara `formulas`: valores en las
 * orillas de lo que calcula una fórmula, con vacíos en todas las columnas.
 *
 * Todos los datos son inventados.
 */
import { type CommonType, type CommonValue, isInstant } from "../values";

export interface FixtureColumn {
  readonly name: string;
  readonly type: CommonType;
}

export interface FixtureTable {
  /** Cómo la llama la suite. No cambia. */
  readonly key: FixtureTableKey;
  /** El nombre que lleva en la fuente. */
  readonly name: string;
  readonly columns: readonly FixtureColumn[];
  /** Las filas, en la forma única de cada tipo. La primera columna es siempre `id`. */
  readonly rows: readonly (readonly CommonValue[])[];
}

export const FIXTURE_TABLE_KEYS = [
  "types",
  "long",
  "hostile",
  "hostile_column",
  "hostile_table",
] as const;
export type FixtureTableKey = (typeof FIXTURE_TABLE_KEYS)[number];

/** Lo que se carga en la fuente de prueba. */
export interface ConformanceFixture {
  readonly tables: readonly FixtureTable[];
  /** La de las fórmulas. Solo la recibe un conector `sql` cuyo dialecto las declara. */
  readonly formulas?: Omit<FixtureTable, "key">;
}

/**
 * Un nombre con las tres comillas de cierre, barras invertidas y una barra seguida de comilla.
 * Con el escape equivocado, alguna de ellas cierra el nombre antes de tiempo.
 */
export const HOSTILE_COLUMN_NAME = 'nombre "raro" `con` [corchetes] \\ y \\" fin';
export const HOSTILE_TABLE_NAME = 'tabla "rara" `con` ]barras\\ \\` \\"';

/**
 * Valores armados para romper una consulta que pega el valor en el texto, o que lo escapa mal.
 * Cada uno es el valor de una fila de `hostile`: buscarlo debe traer esa fila y ninguna otra.
 */
export const MALICIOUS_VALUES: readonly string[] = [
  "' OR '1'='1",
  "'; DROP TABLE hostil; --",
  "\\'; DROP TABLE hostil; --",
  "\\' OR 1=1 --",
  "\\\\'",
  "'\\",
  "\\",
  '" OR ""="',
  '"; DROP TABLE hostil; --',
  "`; SELECT 1; --",
  "]; SELECT 1; --",
  "' || (SELECT 1) || '",
  "'' OR ''=''",
  "1; SELECT 1",
  "/* comentario */ OR 1=1",
  "-- comentario",
  "#comentario",
  "$1",
  "?",
  "@p1",
  ":p1",
  "%s %d %%",
  "{{nombre}} [[ AND 1=1 ]]",
  "línea uno\nlínea dos\r\nlínea tres",
  "tab\tseparado",
  "ʼ OR ʼ1ʼ=ʼ1",
  "＇ OR 1=1 --",
  "’ OR 1=1 --",
  "縗' OR 1=1 --",
  "‮' OR 1=1 --",
  "'".repeat(300),
  "\\".repeat(301),
  "Íñigo Ñandú 東京 🧪 O'Brien",
  "100%_",
];

const TYPE_COLUMNS: readonly FixtureColumn[] = [
  { name: "id", type: "integer" },
  { name: "texto", type: "text" },
  { name: "entero", type: "integer" },
  { name: "decimal_alto", type: "decimal" },
  { name: "flotante", type: "float" },
  { name: "logico", type: "boolean" },
  { name: "fecha", type: "date" },
  { name: "instante", type: "datetime" },
  { name: "reloj", type: "datetime" },
  { name: "hora", type: "time" },
  { name: "documento", type: "json" },
  { name: "binario", type: "binary" },
];

const TYPE_ROWS: readonly (readonly CommonValue[])[] = [
  [
    1,
    "Ana Rojas",
    42,
    "12345678901234567890.123456789",
    2.5,
    true,
    "2031-03-04",
    "2031-03-04T08:15:30.25Z",
    "2031-03-04T10:15:30",
    "10:15:30",
    { canal: "web", cupones: ["A1"] },
    "AQID",
  ],
  [
    2,
    "Íñigo Ñandú 東京 🧪",
    "9007199254740993",
    "-0.000000001",
    -0.125,
    false,
    "2032-02-29",
    "2032-02-29T23:59:59Z",
    "1999-12-31T23:59:59.5",
    "23:59:59.5",
    [1, "dos", null],
    "",
  ],
  [3, null, null, null, null, null, null, null, null, null, null, null],
];

const LONG_ROWS = 250;

/** Las filas de `long`. */
export const LONG_ROW_COUNT = LONG_ROWS;

const FORMULA_COLUMNS: readonly FixtureColumn[] = [
  { name: "id", type: "integer" },
  { name: "nombre", type: "text" },
  { name: "nota", type: "text" },
  { name: "cantidad", type: "integer" },
  { name: "piso", type: "integer" },
  { name: "precio", type: "decimal" },
  { name: "costo", type: "decimal" },
  { name: "peso", type: "float" },
  { name: "tasa", type: "float" },
  { name: "activa", type: "boolean" },
  { name: "alta", type: "date" },
  { name: "baja", type: "date" },
  { name: "instante", type: "datetime" },
  { name: "reloj", type: "datetime" },
  { name: "documento", type: "json" },
];
/** Los valores de cada columna de `formulas`. Con largos distintos, las filas combinan distinto. */
const FORMULA_VALUES: readonly (readonly CommonValue[])[] = [
  [
    "Ana Rojas",
    "",
    null,
    " ñandú  ",
    "ÁRBOL",
    "straße",
    "😀b y 😀",
    "a%b_c\\",
    "Zeta",
    "zeta",
    "İzmir",
  ],
  ["a", "o", null, "ñ", "😀", " ", "A", "", "x]y", "Rojas", "ana", 'con "comillas"', "it's"],
  [0, 1, -1, null, 7, 1000000, -250, 13, 31, 12, 2, 2024, -7, 9999],
  [3, null, 0, -4, 10, 1, 25, 4, 30],
  [
    "0",
    "0.1",
    "-0.1",
    null,
    "1250.5",
    "2.5",
    "-2.5",
    "0.005",
    "999999.99",
    "1.005",
    "33.333333",
    "12",
    "-7.25",
  ],
  ["1.5", null, "0", "0.30", "-3.005", "100", "7", "0.000001", "12.10", "45.75", "2"],
  [
    0,
    0.1,
    null,
    -0.1,
    2.5,
    1.005,
    0.30000000000000004,
    1e6,
    -1234.5678,
    0.000123,
    3,
    2.675,
    7.5,
    -0.5,
  ],
  [0.2, null, 3, -0, 1 / 3, 0.7, 100.25, 2, -5.5, 12.000000001, 0.1234567890123455, 1.1],
  [true, false, null, true, false],
  [
    "2024-01-31",
    "2024-02-29",
    null,
    "2023-12-31",
    "2025-01-01",
    "1999-10-05",
    "2026-06-28",
    "2026-06-29",
    "0001-01-01",
    "9999-12-31",
    "1600-02-29",
    "2020-07-15",
  ],
  [
    "2024-03-01",
    null,
    "2023-02-28",
    "2024-12-30",
    "2025-01-05",
    "2021-08-31",
    "1970-01-01",
    "0001-01-07",
    "9999-12-01",
  ],
  [
    "2024-01-01T02:30:00Z",
    null,
    "2024-06-15T23:59:59.999Z",
    "2023-12-31T23:30:00Z",
    "2025-03-30T01:00:00Z",
    "1969-12-31T12:00:00Z",
    "9999-12-31T23:59:59Z",
    "2026-11-01T05:59:59Z",
    "0001-01-01T00:00:00Z",
    "1880-05-05T10:20:30Z",
  ],
  [
    "2024-01-01T00:00:00",
    "2024-02-29T23:59:59.5",
    null,
    "1999-12-31T12:00:00",
    "2030-07-04T06:07:08",
    "0001-01-01T00:00:00",
    "9999-12-31T23:59:59",
  ],
  [{ canal: "web" }, null, [1, 2], "texto", 3],
];
const FORMULA_ROWS = 60;

export interface FixtureOptions {
  /** Suma la tabla de las fórmulas. */
  readonly formulas?: boolean;
  /** Los instantes de esa tabla que la fuente puede guardar (`instantRange` del arnés). */
  readonly instantRange?: readonly [first: string, last: string] | undefined;
}

/** Los datos de la suite. Las columnas de tipos que la fuente no tiene quedan fuera. */
export function conformanceFixture(
  unsupported: readonly CommonType[] = [],
  { formulas = false, instantRange }: FixtureOptions = {},
): ConformanceFixture {
  const formulaKept = FORMULA_COLUMNS.map((column, index) => ({ column, index })).filter(
    ({ column }) => column.name === "id" || !unsupported.includes(column.type),
  );
  const held = (value: CommonValue): CommonValue => {
    if (instantRange === undefined || typeof value !== "string" || !isInstant(value)) return value;
    const [first, last] = instantRange;
    return value >= first && value <= last ? value : null;
  };
  const formulaTable: Omit<FixtureTable, "key"> = {
    name: "formulas",
    columns: formulaKept.map(({ column }) => column),
    rows: Array.from({ length: FORMULA_ROWS }, (_, row) =>
      formulaKept.map(({ index }) => {
        if (index === 0) return row + 1;
        const values = FORMULA_VALUES[index - 1] ?? [];
        // La última fila está vacía entera.
        return row === FORMULA_ROWS - 1 ? null : held(values[row % values.length] ?? null);
      }),
    ),
  };
  const kept = TYPE_COLUMNS.map((column, index) => ({ column, index })).filter(
    ({ column }) => column.name === "id" || !unsupported.includes(column.type),
  );
  return {
    ...(formulas ? { formulas: formulaTable } : {}),
    tables: [
      {
        key: "types",
        name: "tipos",
        columns: kept.map(({ column }) => column),
        rows: TYPE_ROWS.map((row) => kept.map(({ index }) => row[index] ?? null)),
      },
      {
        key: "long",
        name: "largo",
        columns: [
          { name: "id", type: "integer" },
          { name: "etiqueta", type: "text" },
        ],
        rows: Array.from({ length: LONG_ROWS }, (_, index) => [index + 1, `fila ${index + 1}`]),
      },
      {
        key: "hostile",
        name: "hostil",
        columns: [
          { name: "id", type: "integer" },
          { name: "valor", type: "text" },
        ],
        rows: MALICIOUS_VALUES.map((value, index) => [index + 1, value]),
      },
      {
        key: "hostile_column",
        name: "columna_rara",
        columns: [
          { name: "id", type: "integer" },
          { name: HOSTILE_COLUMN_NAME, type: "text" },
        ],
        rows: [
          [1, "uno"],
          [2, "dos"],
        ],
      },
      {
        key: "hostile_table",
        name: HOSTILE_TABLE_NAME,
        columns: [
          { name: "id", type: "integer" },
          { name: "nombre", type: "text" },
        ],
        rows: [
          [1, "uno"],
          [2, "dos"],
        ],
      },
    ],
  };
}
