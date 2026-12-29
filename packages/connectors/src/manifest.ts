/**
 * El manifiesto: lo que un conector declara de sí mismo. Es un dato llano, sin funciones: se
 * puede mandar por la API tal cual, y la interfaz y el motor lo leen sin preguntar nunca de qué
 * fuente se trata.
 *
 * - Identidad: `id`, `version`, nombre y descripción en cada idioma, ícono.
 * - `family`: cómo se consulta la fuente. `sql`: la fuente ejecuta la consulta. `tabular` y
 *   `api`: la fuente entrega filas y la consulta corre después, sobre el almacén propio.
 * - `config`: los campos de la conexión, con cuáles son secretos.
 * - `dialect` (solo `sql`): cómo se citan los nombres y cómo se escapan, cómo se escapan los
 *   textos, qué separa dos sentencias, cómo se escriben los parámetros (y con qué nombre de tipo)
 *   y cómo se limita un resultado.
 * - `resource` (solo `tabular` y `api`): los campos que definen qué se lee, y si el contenido
 *   lo sube una persona: con qué extensiones, y cuáles de ellas son texto y en qué codificaciones.
 * - `capabilities`: lo que el conector sabe hacer. El motor usa solo lo declarado.
 * - `requirements`: lo que exige de la instalación.
 * - `settingsVersion`: la versión de lo que se guarda de este conector (datos de la conexión y
 *   opciones de un recurso). Cambiar esos campos exige subirla y entregar la conversión.
 */
import { AppError } from "@mixto/core";
import { z } from "zod";
import {
  type ConnectorField,
  type FieldValuesOf,
  fieldListProblems,
  fieldListSchema,
  type ResourceField,
} from "./fields";
import { hasControlCharacters, type LocalizedText, localizedTextSchema } from "./text";
import {
  isTextEncoding,
  TEXT_ENCODINGS,
  type TextEncoding,
  unknownEncodingProblem,
} from "./uploads";
import { isInstant } from "./values";

/**
 * Versión de este contrato. Un conector dice para cuál fue escrito.
 *
 * La 2 (ADR 0066) pide a todo dialecto dos datos más, sin valor por defecto: cómo escapa los
 * textos (`stringEscape`) y qué separa dos sentencias (`statementSeparator`).
 *
 * La 3 (ADR 0100) pide a toda subida (`resource.upload`) que diga, sin valor por defecto, cuáles
 * de sus extensiones son texto y en qué codificaciones (`text`).
 */
export const CONNECTOR_CONTRACT_VERSION = 3;

export const CONNECTOR_FAMILIES = ["sql", "tabular", "api"] as const;
export type ConnectorFamily = (typeof CONNECTOR_FAMILIES)[number];

/**
 * Lo que un conector puede saber hacer:
 * - `catalog`: listar los recursos de la fuente con sus columnas.
 * - `estimate`: decir cuánto costaría una consulta sin ejecutarla.
 * - `cancel`: al cancelar, la consulta se detiene también en la fuente.
 * - `streaming`: entrega las filas a medida que llegan, sin tener el resultado entero en
 *   memoria.
 * - `read_only_session`: aunque la credencial pueda escribir, la sesión rechaza, sin ejecutarla,
 *   toda sentencia que no sea de lectura. Quien decide qué es una lectura es la fuente: o abre la
 *   sesión en modo de solo lectura, o clasifica cada sentencia antes de ejecutarla y el conector
 *   rechaza la que no es lectura (y la que la fuente no clasificó). Un filtro del conector que
 *   lee el texto de la consulta no cuenta: no se declara por eso.
 * - `async_jobs`: lanza una consulta y la recoge después, incluso desde otra sesión.
 */
export const CAPABILITIES = [
  "catalog",
  "estimate",
  "cancel",
  "streaming",
  "read_only_session",
  "async_jobs",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** Capacidades que solo existen cuando la fuente ejecuta la consulta. */
export const SQL_ONLY_CAPABILITIES: readonly Capability[] = [
  "estimate",
  "read_only_session",
  "async_jobs",
];

/**
 * Lo que un conector puede exigir de la instalación:
 * - `outbound_network`: salir a la red.
 * - `native_binaries`: correr programas compilados para la máquina.
 * - `local_disk`: un disco donde escribir archivos temporales.
 * - `local_files`: leer archivos del servidor donde corre la instalación. Es el de una fuente
 *   local, que no sale a la red: un archivo o una base embebida en el mismo servidor.
 */
export const REQUIREMENTS = [
  "outbound_network",
  "native_binaries",
  "local_disk",
  "local_files",
] as const;
export type Requirement = (typeof REQUIREMENTS)[number];

// ── Dialecto ───────────────────────────────────────────────────────────────────────────

export const IDENTIFIER_QUOTES = ["double_quote", "backtick", "bracket"] as const;
export type IdentifierQuote = (typeof IDENTIFIER_QUOTES)[number];

/**
 * Cómo se escribe, dentro de un nombre citado, la comilla que lo cierra:
 * - `doubled`: se repite (`""`). Para esta fuente la barra invertida es un carácter más.
 * - `backslash`: se le antepone una barra invertida, y la barra invertida también se escapa.
 *   Es el de toda fuente que lea la barra invertida como escape dentro de un nombre citado,
 *   aunque además acepte la comilla repetida.
 *
 * Se declara mirando la documentación de la fuente, no por parecido con otra: con el estilo
 * equivocado, un nombre armado a propósito cierra las comillas y sigue como consulta.
 */
export const IDENTIFIER_ESCAPES = ["doubled", "backslash"] as const;
export type IdentifierEscape = (typeof IDENTIFIER_ESCAPES)[number];

/**
 * Cómo se escribe, dentro de un texto entre comillas simples, la comilla que lo cierra:
 * - `doubled`: se repite (`''`). Para esta fuente la barra invertida es un carácter más.
 * - `backslash`: se le antepone una barra invertida, y la barra invertida también se escapa.
 *   Es el de toda fuente que lea la barra invertida como escape dentro de un texto, aunque además
 *   acepte la comilla repetida.
 *
 * No tiene por qué ser el mismo de los nombres (`identifierEscape`): hay fuentes que repiten la
 * comilla en los nombres y leen la barra invertida en los textos. Se declara mirando la
 * documentación de la fuente. Con él leen la consulta el analizador y el filtro de solo lectura:
 * con el estilo equivocado, lo que la fuente lee como consulta ellos lo leen como texto.
 */
export const STRING_ESCAPES = ["doubled", "backslash"] as const;
export type StringEscape = (typeof STRING_ESCAPES)[number];

/**
 * Qué separa dos sentencias en la fuente:
 * - `semicolon`: hace falta un punto y coma. Dos sentencias seguidas sin él son un error.
 * - `optional`: basta un espacio o un salto de línea. En una fuente así el filtro de solo lectura
 *   rechaza además las palabras que abren una sentencia (`drop`, `create`, `exec`...).
 *
 * Se declara mirando la documentación de la fuente: con `semicolon` en una fuente que no lo pide,
 * una segunda sentencia pasa el filtro escrita detrás de una lectura.
 */
export const STATEMENT_SEPARATORS = ["semicolon", "optional"] as const;
export type StatementSeparator = (typeof STATEMENT_SEPARATORS)[number];

/**
 * Cómo recibe la fuente los valores de una consulta. El motor nunca pega un valor en el texto:
 * - `numbered`: marcas con número, `$1`, `$2`.
 * - `positional`: una marca `?` por valor, en orden.
 * - `named`: marcas con nombre, `@p1`.
 * - `inline`: la fuente no tiene parámetros. El conector entrega `literal`, su función de
 *   escape, y el motor escribe con ella cada valor.
 */
export type ParameterStyle =
  | { readonly style: "numbered"; readonly prefix: string }
  | { readonly style: "positional" }
  | { readonly style: "named"; readonly prefix: string }
  | { readonly style: "inline" };

/**
 * Los tipos de un parámetro que pueden llevar el nombre de su tipo en la fuente. Son los tipos
 * de un parámetro menos el texto, que nunca lo lleva (así se sigue pudiendo comparar con una
 * columna de otro tipo que se escribe como texto, como un identificador). `datetime` se parte en
 * dos, porque en la fuente suelen ser dos tipos: `instant` es el que termina en `Z` (un instante,
 * en UTC) y `datetime`, la hora de reloj sin zona.
 */
export const PARAMETER_TYPE_KEYS = [
  "integer",
  "decimal",
  "float",
  "boolean",
  "date",
  "datetime",
  "instant",
  "time",
] as const;
export type ParameterTypeKey = (typeof PARAMETER_TYPE_KEYS)[number];

/**
 * Cómo se llama en la fuente el tipo de cada parámetro: `{ integer: "bigint" }`. Con el nombre
 * declarado, la marca va con su tipo, en la forma estándar: `CAST($1 AS bigint)`. Así un
 * parámetro es del tipo que se declaró aunque no tenga al lado una columna que se lo dé
 * (`{{a}} < {{b}}`, `select {{n}}`).
 *
 * Lo declara la fuente que recibe los valores como texto y adivina su tipo por el lugar. La que
 * recibe el tipo por su protocolo no declara nada. El tipo que falte va con la marca sola.
 */
export type ParameterTypes = { readonly [K in ParameterTypeKey]?: string };

/**
 * Cómo se le pide a la fuente un resultado más corto:
 * - `limit`: con `LIMIT n` al final.
 * - `fetch_first`: con `FETCH FIRST n ROWS ONLY` al final.
 * - `top`: con `TOP (n)` después de `SELECT`.
 * - `none`: no se reescribe la consulta.
 * En todos los casos el motor igual deja de leer cuando llega al límite.
 */
export const ROW_LIMIT_STYLES = ["limit", "fetch_first", "top", "none"] as const;
export type RowLimitStyle = (typeof ROW_LIMIT_STYLES)[number];

export interface SqlDialect {
  /** Nombre de la variante de SQL, para quien escribe la consulta: una persona o el agente. */
  readonly name: string;
  readonly identifierQuote: IdentifierQuote;
  readonly identifierEscape: IdentifierEscape;
  readonly stringEscape: StringEscape;
  readonly statementSeparator: StatementSeparator;
  readonly parameters: ParameterStyle;
  /** Solo con marcas de parámetro: un dialecto `inline` escribe el valor con `literal`. */
  readonly parameterTypes?: ParameterTypes;
  readonly rowLimit: RowLimitStyle;
  /**
   * Cuántos valores admite la fuente en una consulta (ADR 0287). Opcional: sin él, los del motor. Va el
   * número que de verdad se puede usar, descontando los que gaste el protocolo. Con uno de más, una
   * consulta grande la rechaza la fuente en vez de avisarse antes. Solo con marcas de parámetro.
   */
  readonly maxParameters?: number;
  /**
   * Cómo agrupa la fuente una consulta del autor envuelta en otra (ADR 0226). Opcional: un
   * dialecto que no lo declara no agrupa en la fuente, y un resultado que pasa el tope de filas
   * no se puede resumir. Declararlo promete que la fuente acepta esa consulta como subconsulta,
   * con `order by` y `with` incluidos; que sin un `order by` final (y sin `limit`, `offset`, `fetch`,
   * `top` ni `distinct on`) entrega las mismas filas; que `exactText` compara letra por letra; y
   * que tiene `replace`, funciones de ventana y `union all` sin `from`.
   */
  readonly grouping?: SourceGrouping;
  /**
   * Cómo escribe la fuente las operaciones de una fórmula (ADR 0228, punto 9). Opcional: sin él,
   * las fórmulas se calculan sobre la copia o en el servidor. Pide `grouping`.
   */
  readonly formulas?: SourceFormulas;
  /**
   * Hasta dónde guarda la fuente un número exacto (ADR 0266). Opcional: sin él, guarda lo que haga
   * falta. Con él, una cuenta de una fórmula que no cabe hace fallar la consulta, nunca da otra cifra:
   * si declara `formulas`, tienen que estar también `fits`, `multiply` y `short_float`.
   */
  readonly exactNumbers?: ExactNumbers;
  /**
   * Cuántos `SELECT` admite la fuente uno dentro de otro, sin contar el de afuera (ADR 0266). Opcional: sin
   * él, los que haga falta. Con él, una fórmula que pide más (`formula_not_in_source`) o una consulta para
   * resumir que los pasa (`too_nested`, contada entera) no se manda.
   */
  readonly nestedSelects?: number;
  /**
   * El tipo de una columna que guarda cada valor de una fórmula (ADR 0270). Solo si la plantilla `once` lo
   * escribe, con `{3}`: hay fuentes que no saben nombrar un valor sin decir de qué tipo es.
   */
  readonly valueTypes?: ValueTypes;
}

/** De qué puede ser un valor de una fórmula. `integer` es un `whole`: los demás enteros van en `decimal`. */
export const FORMULA_VALUE_TYPES = [
  "integer",
  "decimal",
  "float",
  "boolean",
  "text",
  "date",
  "datetime",
] as const;
export type FormulaValueType = (typeof FORMULA_VALUE_TYPES)[number];
export type ValueTypes = Readonly<Record<FormulaValueType, string>>;

export interface ExactNumbers {
  /** Cuántas cifras enteras. */
  readonly whole: number;
  readonly decimals: number;
}

export interface SourceGrouping {
  /**
   * La expresión que da el texto de un valor, comparado letra por letra: sin juntar mayúsculas,
   * tildes ni espacios. `{x}` es la columna, y puede ir más de una vez. Tiene que dar el mismo
   * texto que el conector entrega para ese valor, y nulo para un nulo. Con ella se agrupa, se
   * filtra por texto y se aplican los permisos por fila, así que una que junte dos textos
   * distintos mostraría filas de más.
   */
  readonly exactText: string;
  /**
   * La fuente no sabe escribir un número aproximado (`float`) como lo entrega el conector: su
   * texto lo redondea. Entonces el motor lee esas columnas tal cual, para listarlas y agrupar, y
   * no suma, promedia, saca el menor o el mayor ni filtra por valor sobre ellas en la fuente.
   */
  readonly textRoundsFloats?: boolean;
  /**
   * `ROW_NUMBER() OVER ()` sobre una subconsulta no sigue siempre su `order by` (MySQL, con una
   * unión de tablas). Entonces, si la consulta pide un orden, no se entrega en la fuente nada que
   * dependa de él: las primeras filas ni los grupos sin orden propio.
   */
  readonly losesQueryOrder?: boolean;
  /**
   * Filtrar una subconsulta por fuera también pierde su `order by` (MariaDB). Entonces, si la consulta
   * pide un orden, los permisos por fila de la primera lectura los aplica la app y no la fuente.
   * Pide `losesQueryOrder`.
   */
  readonly filteringLosesOrder?: boolean;

  // ── Lo que una fuente hace distinto de las demás (ADR 0288). Sin ellos, hace lo de siempre. ──

  /**
   * Dentro de otra consulta la fuente no acepta `with`, un `option (…)` final ni un `order by` que no
   * corte filas. El motor sube el `with`, baja el `option` y quita el orden o le pone `offset 0 rows`.
   * Pide marcas con número o nombre: con `?`, mover el texto cambiaría a qué valor le toca cada una.
   */
  readonly plainSubqueries?: true;
  /**
   * Al comparar, la fuente junta textos distintos aunque `exactText` diga cómo compararlos (ignora los
   * espacios del final). Una expresión de `{x}`, el texto ya exacto, que solo es igual para textos
   * iguales, y nula para un nulo. Con ella se comparan, y se agrupa además por ella.
   */
  readonly distinctText?: string;
  /**
   * Lo mismo para los bytes, si la fuente ignora los ceros del final. Pruébala agrupando muchas filas
   * desordenadas: si la fuente cree que respeta el orden de los bytes, parte los grupos.
   */
  readonly distinctBinary?: string;
  /**
   * La fuente no guarda nada que el conector entregue como nulo (`NaN`, infinitos, fechas fuera de los
   * años 0001 a 9999), y todo lo que entrega como número se compara con un número. Entonces esas
   * columnas se leen tal cual.
   */
  readonly plainValues?: true;
  /**
   * Hay columnas de fecha y hora cuya fracción de segundo la fuente compara con otra precisión que la
   * que entrega. Entonces no se filtra en la fuente por una hora con fracción de segundo.
   */
  readonly roundsClock?: true;
  /** Lo que va en el `order by` de `ROW_NUMBER() OVER (…)` si la fuente exige uno y no se pide ninguno. */
  readonly rowNumberOrder?: string;
  /** La función que cuenta sin desbordarse, si `COUNT` se desborda. */
  readonly countFunction?: string;
  /** El tipo en que se suman los enteros, si la fuente suma en el de la columna y se desborda. */
  readonly integerTotals?: string;
}

/**
 * Las operaciones de una fórmula que cada fuente escribe a su modo, y cuántos huecos lleva cada
 * una. Lo demás (`+ - *`, comparar, `CASE WHEN`, `COALESCE`, `IN`, `AND`, `OR`, `NOT`, `IS NULL`,
 * `ABS`, `TRIM(BOTH … FROM …)`) se escribe igual en todas.
 *
 * Toda operación da vacío si le falta un argumento, y con los mismos datos da lo mismo que el
 * cálculo del servidor (`@mixto/core/formula`): lo prueba la conformidad, con fórmulas al azar.
 */
export const FORMULA_OPERATIONS = {
  // ── Obligatorias ──
  /** Un entero o un decimal, a un número exacto que no pierde cifras ni decimales. */
  exact: 1,
  /** Cualquier número, a uno aproximado de doble precisión. */
  float: 1,
  /**
   * Uno aproximado, al exacto de sus 15 cifras. Un empate va a la cifra par. Si la fuente tiene tope
   * (`exactNumbers`), a uno muy chico se le corta en el último decimal, alejándolo del cero.
   */
  fifteen: 1,
  /** Un texto que llega como parámetro, con su tipo. */
  text: 1,
  /** Dos aproximados; vacío si el divisor es cero. */
  divide: 2,
  /**
   * `{1}` calculado con `{0}` puesto una sola vez, como la columna `v` de la tabla `{2}`. La fuente
   * no puede volver a copiar `{0}` adentro: anidado, lo copiaría sin fin. Puede escribir además `{3}`, el
   * tipo de `{0}` (`valueTypes`).
   */
  once: 3,
  /**
   * La consulta `{0}` de forma que nada de afuera se calcule sobre las filas que su `WHERE` deja
   * fuera: un error de una fórmula delataría una fila que quien pregunta no puede ver.
   */
  barrier: 1,

  // ── Los límites de la fuente (`exactNumbers`). Sin ellos no hacen falta. ──
  /** El mismo número exacto si cabe; si no, la consulta falla. */
  fits: 1,
  /** El producto de dos exactos. Falla si entre los dos tienen más decimales de los que caben. */
  multiply: 2,
  /**
   * Uno aproximado, al aproximado que se escribe con esas 15 cifras. Con él se comparan: el exacto de
   * uno muy chico no cabe.
   */
  short_float: 1,

  /**
   * Una columna lógica, igual que sale una comparación. Solo si en la fuente no son lo mismo. El
   * resultado puede llegar como 1 y 0.
   */
  condition: 1,
  /**
   * Una condición, al valor lógico que se puede entregar, guardar y comparar: verdadero, falso o vacío.
   * Solo si en la fuente una condición no es un valor (ADR 0291). Pide `condition`, que es la vuelta.
   */
  flag: 1,

  // ── Número. Los de aquí son exactos; `{1}` de `round` es un entero escrito, con signo. ──
  /** La mitad se aleja del cero. */
  round: 2,
  floor: 1,
  ceiling: 1,
  /** Sin sus decimales. */
  truncate: 1,
  /** Uno exacto sin decimales y de no más de mil millones, al entero que piden las de abajo. */
  whole: 1,

  // ── Texto. Se cuenta en letras (puntos de código) y se compara letra por letra. ──
  concat: 2,
  /** Sin los espacios de los dos lados, y solo los espacios. Sin ella, `TRIM(BOTH ' ' FROM {0})`. */
  trim: 1,
  length: 1,
  /** `{1}` es cero o más. */
  left: 2,
  right: 2,
  /** Desde la letra `{1}`, que es 1 o más, `{2}` letras. */
  mid: 3,
  upper: 1,
  lower: 1,
  contains: 2,
  starts_with: 2,
  /** `{1}` nunca es un texto sin letras. */
  replace: 3,
  /**
   * Un texto que no se puede dar: la consulta entera falla. `{0}` es su largo. Tiene que fallar al
   * calcular la fila, y no al preparar la consulta.
   */
  too_long: 1,

  // ── Fecha. `{0}` es una fecha, salvo donde dice otra cosa. ──
  /** La hora de reloj de un instante en la zona `{1}`, un texto. Vacía fuera de 0001 a 9999. */
  instant_clock: 2,
  /** El día de una hora de reloj. */
  clock_date: 1,
  /** La hora, de 0 a 23, de una hora de reloj. */
  clock_hour: 1,
  year: 1,
  quarter: 1,
  month: 1,
  day: 1,
  /** De 1 a 7. `{1}` es cuántos días correr: 0 si la semana parte el lunes, 1 si parte el domingo. */
  weekday: 2,
  /** Año, mes y día, exactos. Vacía si no son enteros o esa fecha no existe entre 0001 y 9999. */
  make_date: 3,
  /** `{1}`, igual que en `weekday`. Vacío si cae antes del año 0001. */
  week_start: 2,
  month_start: 1,
  quarter_start: 1,
  year_start: 1,
  /** `{1}` es un `whole` de hasta cuatro millones, con signo. Vacía fuera de 0001 a 9999. */
  add_days: 2,
  /**
   * `{1}` es un `whole` de hasta ciento veinte mil, con signo. Un 31 se recorta al fin de mes.
   * Vacía fuera de los años 0001 a 9999.
   */
  add_months: 2,
  /** De la primera a la segunda: días, y comienzos de semana, mes, trimestre y año. */
  diff_days: 2,
  /** `{2}`, igual que en `weekday`. */
  diff_weeks: 3,
  diff_months: 2,
  diff_quarters: 2,
  diff_years: 2,
} as const;
export type FormulaOperation = keyof typeof FORMULA_OPERATIONS;

/** Las que faltan si la fuente dice hasta dónde guarda un número exacto. */
const LIMITED_FORMULA_OPERATIONS = [
  "fits",
  "multiply",
  "short_float",
] as const satisfies readonly FormulaOperation[];

export const REQUIRED_FORMULA_OPERATIONS = [
  "exact",
  "float",
  "fifteen",
  "text",
  "divide",
  "once",
  "barrier",
] as const satisfies readonly FormulaOperation[];

/**
 * Una plantilla por operación, con sus huecos numerados: `"divide": "({0} / NULLIF({1}, 0))"`. Un
 * hueco puede ir más de una vez. La que falte no se calcula en esta fuente.
 */
export type SourceFormulas = Readonly<
  Record<(typeof REQUIRED_FORMULA_OPERATIONS)[number], string>
> &
  Readonly<Partial<Record<FormulaOperation, string>>>;

// ── Recurso ────────────────────────────────────────────────────────────────────────────

/** Una extensión que el conector lee como texto, y en qué codificaciones puede venir. */
export interface UploadTextDeclaration {
  /** Una de las extensiones aceptadas (`extensions`). */
  readonly extension: string;
  /**
   * Las codificaciones en que puede venir, con su nombre de `TEXT_ENCODINGS`: al menos una, sin
   * repetir. Son las que el conector sabe leer, no una lista de buenos deseos: la plataforma acepta
   * un archivo que sea texto en cualquiera de ellas.
   */
  readonly encodings: readonly TextEncoding[];
}

/** El contenido lo sube una persona (un archivo). */
export interface UploadDeclaration {
  /** Las extensiones aceptadas, sin punto y en minúsculas. */
  readonly extensions: readonly string[];
  /**
   * Cuáles de esas extensiones son texto, y en qué codificaciones. Al completar una subida de una
   * de ellas, la plataforma revisa que el comienzo sea texto en alguna de esas codificaciones, y
   * si no lo es la rechaza (`not_text`) sin llamar al conector. Una extensión aceptada que no está
   * aquí no es texto (un libro de cálculo, que es un zip): la plataforma no revisa si es texto, y
   * lo que trae queda a cargo del conector. No tiene valor por defecto: `[]` dice que ninguna es
   * texto.
   */
  readonly text: readonly UploadTextDeclaration[];
}

export interface ResourceDeclaration {
  /** Los campos que definen qué se lee y cómo: una ruta, un separador, una hoja. */
  readonly fields: readonly ResourceField[];
  /** El contenido lo sube una persona. Sin esto, el conector va a buscar el contenido a su fuente. */
  readonly upload?: UploadDeclaration;
}

// ── Manifiesto ─────────────────────────────────────────────────────────────────────────

interface ManifestBase {
  /** Versión del contrato para la que fue escrito. */
  readonly contract: typeof CONNECTOR_CONTRACT_VERSION;
  /** Nombre estable del conector. Queda guardado en cada conexión: no se cambia. */
  readonly id: string;
  /** Versión del conector, con tres números: `1.4.0`. */
  readonly version: string;
  readonly name: LocalizedText;
  readonly description?: LocalizedText;
  /**
   * Un dibujo SVG, como texto. La interfaz lo muestra solo como imagen, nunca lo inserta como
   * parte de la página, así lo que traiga dentro no se ejecuta.
   *
   * With `currentColor` it is only a shape, and the theme paints it. With its own colors, they are
   * kept, and they have to be visible on a light and on a dark background (ADR 0294).
   */
  readonly icon?: string;
  readonly settingsVersion: number;
  readonly config: { readonly fields: readonly ConnectorField[] };
  readonly capabilities: readonly Capability[];
  readonly requirements: readonly Requirement[];
  /**
   * El conector no lee ni consulta con una credencial que puede escribir, ni con una que no pudo
   * comprobar (ADR 0286). Opcional. Lo declara quien no tiene otra forma de garantizar que no se
   * escribe. Con él, una prueba de conexión que no termina en `not_detected` dice que con esa
   * credencial no se va a consultar. No va junto con `read_only_session`, que promete lo contrario:
   * consultar sin escribir aunque la credencial pueda.
   */
  readonly requiresReadOnlyCredential?: true;
}

export interface SqlManifest extends ManifestBase {
  readonly family: "sql";
  readonly dialect: SqlDialect;
}

export interface RowsManifest extends ManifestBase {
  readonly family: "tabular" | "api";
  readonly resource: ResourceDeclaration;
}

export type ConnectorManifest = SqlManifest | RowsManifest;

/** Los datos de la conexión ya validados, con el tipo de cada campo. */
export type ConfigOf<M extends ConnectorManifest> = FieldValuesOf<M["config"]["fields"]>;

/** Las opciones de un recurso ya validadas, con el tipo de cada campo. */
export type ResourceOptionsOf<M extends ConnectorManifest> = M extends {
  readonly resource: { readonly fields: infer F extends readonly ConnectorField[] };
}
  ? FieldValuesOf<F>
  : Record<string, never>;

// ── El esquema ─────────────────────────────────────────────────────────────────────────

const ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
const MAX_ICON_LENGTH = 32_000;

const manifestBase = {
  contract: z.literal(CONNECTOR_CONTRACT_VERSION),
  id: z.string().max(40).regex(ID),
  version: z.string().regex(VERSION),
  name: localizedTextSchema,
  description: localizedTextSchema.optional(),
  icon: z
    .string()
    .max(MAX_ICON_LENGTH)
    .regex(/^<svg[\s>]/)
    .optional(),
  settingsVersion: z.int().min(1).max(1000),
  config: z.strictObject({ fields: fieldListSchema }),
  capabilities: z.array(z.enum(CAPABILITIES)).max(CAPABILITIES.length),
  requirements: z.array(z.enum(REQUIREMENTS)).max(REQUIREMENTS.length),
  requiresReadOnlyCredential: z.literal(true).optional(),
};

/**
 * El nombre de un tipo en la fuente: de una a cinco palabras y, si quiere, su tamaño entre
 * paréntesis (`bigint`, `double precision`, `numeric(38, 9)`). Va escrito en la consulta, así
 * que no admite nada más: ni comillas, ni signos, ni comentarios.
 */
const SOURCE_TYPE_NAME =
  /^[A-Za-z][A-Za-z0-9_]*(?: [A-Za-z][A-Za-z0-9_]*){0,4}(?:\(\d{1,4}(?:, ?\d{1,4})?\))?$/;
const sourceTypeNameSchema = z.string().max(60).regex(SOURCE_TYPE_NAME);

/** El de una columna, que además puede decir cómo se comparan sus letras (`… collate …`). */
const storedTypeSchema = z
  .string()
  .max(120)
  .regex(/^[A-Za-z][A-Za-z0-9_]*(?:\(\d{1,4}(?:, ?\d{1,4})?\))?(?: [A-Za-z][A-Za-z0-9_]*){0,8}$/);

/** Una expresión con `{x}`, sin nada que abra otra sentencia o un comentario. */
const EXACT_TEXT_TEMPLATE = /^(?!.*(?:;|--|\/\*)).*\{x\}.*$/;
const exactTemplateSchema = z
  .string()
  .max(200)
  .regex(EXACT_TEXT_TEMPLATE, { error: "must use {x} and hold a single expression" });

/** Una plantilla de fórmula: todos sus huecos, ninguno de más, y una sola expresión. */
const formulaTemplate = (slots: number, optional = 0) =>
  z
    .string()
    .max(2000)
    .refine(
      (text) => {
        if (/;|--|\/\*/.test(text)) return false;
        // Lo que va entre comillas es texto de la fuente: puede llevar llaves, pero no un hueco.
        const quoted = /'[^']*'/g;
        if ((text.match(quoted) ?? []).some((words) => /\{\d\}/.test(words))) return false;
        const code = text.replaceAll(quoted, "''");
        const used = new Set([...code.matchAll(/\{([^}]*)\}/g)].map((match) => match[1]));
        return (
          Array.from({ length: slots }, (_, slot) => String(slot)).every((slot) =>
            used.has(slot),
          ) && [...used].every((slot) => /^\d$/.test(slot ?? "") && Number(slot) < slots + optional)
        );
      },
      { error: "must use each of its slots and hold a single expression" },
    );
const formulasSchema = z.strictObject(
  Object.fromEntries(
    Object.entries(FORMULA_OPERATIONS).map(([operation, slots]) => {
      const required = REQUIRED_FORMULA_OPERATIONS.some((name) => name === operation);
      const template = formulaTemplate(slots, operation === "once" ? 1 : 0);
      return [operation, required ? template : template.optional()];
    }),
  ),
) as unknown as z.ZodType<SourceFormulas>;

const dialectSchema = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),
  identifierQuote: z.enum(IDENTIFIER_QUOTES),
  identifierEscape: z.enum(IDENTIFIER_ESCAPES),
  stringEscape: z.enum(STRING_ESCAPES),
  statementSeparator: z.enum(STATEMENT_SEPARATORS),
  parameters: z.discriminatedUnion("style", [
    z.strictObject({ style: z.literal("numbered"), prefix: z.string().regex(/^[$:@]$/) }),
    z.strictObject({ style: z.literal("positional") }),
    z.strictObject({ style: z.literal("named"), prefix: z.string().regex(/^[$:@]$/) }),
    z.strictObject({ style: z.literal("inline") }),
  ]),
  parameterTypes: z
    .strictObject({
      integer: sourceTypeNameSchema.optional(),
      decimal: sourceTypeNameSchema.optional(),
      float: sourceTypeNameSchema.optional(),
      boolean: sourceTypeNameSchema.optional(),
      date: sourceTypeNameSchema.optional(),
      datetime: sourceTypeNameSchema.optional(),
      instant: sourceTypeNameSchema.optional(),
      time: sourceTypeNameSchema.optional(),
    })
    .optional(),
  rowLimit: z.enum(ROW_LIMIT_STYLES),
  maxParameters: z.int().min(1).max(1_000_000).optional(),
  grouping: z
    .strictObject({
      exactText: exactTemplateSchema,
      textRoundsFloats: z.boolean().optional(),
      losesQueryOrder: z.boolean().optional(),
      filteringLosesOrder: z.boolean().optional(),
      plainSubqueries: z.literal(true).optional(),
      distinctText: exactTemplateSchema.optional(),
      distinctBinary: exactTemplateSchema.optional(),
      plainValues: z.literal(true).optional(),
      roundsClock: z.literal(true).optional(),
      rowNumberOrder: z
        .string()
        .max(60)
        .regex(/^(?!.*(?:;|--|\/\*)).+$/)
        .optional(),
      countFunction: z
        .string()
        .regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/)
        .optional(),
      integerTotals: sourceTypeNameSchema.optional(),
    })
    .optional(),
  formulas: formulasSchema.optional(),
  exactNumbers: z
    .strictObject({ whole: z.int().min(1).max(1000), decimals: z.int().min(0).max(1000) })
    .optional(),
  nestedSelects: z.int().min(1).max(10_000).optional(),
  valueTypes: z
    .strictObject({
      integer: storedTypeSchema,
      decimal: storedTypeSchema,
      float: storedTypeSchema,
      boolean: storedTypeSchema,
      text: storedTypeSchema,
      date: storedTypeSchema,
      datetime: storedTypeSchema,
    })
    .optional(),
});

const EXTENSION = /^[a-z0-9]{1,10}$/;
const MAX_UPLOAD_EXTENSIONS = 20;

/** El mensaje de un dato que falta, para que diga qué hay que escribir. */
const missing = (what: string) => (issue: { readonly input: unknown }) =>
  issue.input === undefined ? `missing: ${what}` : undefined;

const uploadTextSchema = z.strictObject({
  extension: z.string().regex(EXTENSION),
  // Que cada una sea de `TEXT_ENCODINGS` lo revisa `coherenceProblems`, con un mensaje que dice
  // cuál escribir.
  encodings: z
    .array(z.string().max(40), {
      error: missing("the encodings this text extension can come in (see TEXT_ENCODINGS)"),
    })
    .min(1, { error: "a text extension needs at least one encoding (see TEXT_ENCODINGS)" })
    .max(TEXT_ENCODINGS.length),
});

const resourceSchema = z.strictObject({
  fields: fieldListSchema,
  upload: z
    .strictObject({
      extensions: z.array(z.string().regex(EXTENSION)).min(1).max(MAX_UPLOAD_EXTENSIONS),
      text: z
        .array(uploadTextSchema, {
          error: missing("which extensions are text, and in which encodings ([] if none is)"),
        })
        .max(MAX_UPLOAD_EXTENSIONS),
    })
    .optional(),
});

export const manifestSchema = z.discriminatedUnion("family", [
  z.strictObject({ ...manifestBase, family: z.literal("sql"), dialect: dialectSchema }),
  z.strictObject({
    ...manifestBase,
    family: z.enum(["tabular", "api"]),
    resource: resourceSchema,
  }),
]);

function hasRepeats(items: readonly string[]): boolean {
  return new Set(items).size !== items.length;
}

/** Lo que el esquema no ve: reglas entre partes del manifiesto. */
function coherenceProblems(manifest: ConnectorManifest): ManifestProblem[] {
  const problems: ManifestProblem[] = [];
  const add = (path: string, problem: string) => problems.push({ path, problem });
  if (hasRepeats(manifest.capabilities)) add("capabilities", "repeats a capability");
  if (hasRepeats(manifest.requirements)) add("requirements", "repeats a requirement");
  for (const problem of fieldListProblems(manifest.config.fields)) add("config.fields", problem);
  if (manifest.requiresReadOnlyCredential && manifest.capabilities.includes("read_only_session")) {
    add(
      "requiresReadOnlyCredential",
      "read_only_session already refuses to write with any credential: declare only one",
    );
  }
  if (manifest.family === "sql") {
    const {
      parameters,
      parameterTypes,
      maxParameters,
      grouping,
      formulas,
      exactNumbers,
      valueTypes,
    } = manifest.dialect;
    if (parameters.style === "inline" && parameterTypes !== undefined) {
      add("dialect.parameterTypes", "only applies to a dialect with parameter markers");
    }
    if (parameters.style === "inline" && maxParameters !== undefined) {
      add("dialect.maxParameters", "only applies to a dialect with parameter markers");
    }
    if (parameters.style === "inline" && grouping !== undefined) {
      add("dialect.grouping", "only applies to a dialect with parameter markers");
    }
    if (grouping?.filteringLosesOrder === true && grouping.losesQueryOrder !== true) {
      add("dialect.grouping", "filteringLosesOrder needs losesQueryOrder");
    }
    if (grouping?.plainSubqueries === true && parameters.style === "positional") {
      add("dialect.grouping", "plainSubqueries needs numbered or named parameter markers");
    }
    if (formulas?.flag !== undefined && formulas.condition === undefined) {
      add("dialect.formulas", "flag needs condition, its way back");
    }
    if (formulas !== undefined && grouping === undefined) {
      add("dialect.formulas", "needs grouping: a formula compares text letter by letter");
    }
    const writesType = formulas?.once.includes("{3}") === true;
    if (writesType && valueTypes === undefined) {
      add("dialect.valueTypes", "missing: formulas.once writes the type of a value ({3})");
    }
    if (!writesType && valueTypes !== undefined) {
      add("dialect.valueTypes", "only applies if formulas.once writes the type of a value ({3})");
    }
    if (formulas !== undefined && exactNumbers !== undefined) {
      for (const operation of LIMITED_FORMULA_OPERATIONS) {
        if (formulas[operation] !== undefined) continue;
        add(`dialect.formulas.${operation}`, "missing: exactNumbers says the source has a limit");
      }
    }
    return problems;
  }
  for (const capability of manifest.capabilities) {
    if (SQL_ONLY_CAPABILITIES.includes(capability)) {
      add("capabilities", `"${capability}" only applies to the sql family`);
    }
  }
  for (const problem of fieldListProblems(manifest.resource.fields))
    add("resource.fields", problem);
  // El esquema acepta cualquier campo; que aquí no haya secretos es regla del manifiesto.
  const resourceFields: readonly ConnectorField[] = manifest.resource.fields;
  for (const field of resourceFields) {
    if (field.kind === "secret") {
      add("resource.fields", `"${field.key}" is a secret: secrets go in the connection`);
    }
    if (field.kind === "select" && field.options.some((option) => option.unencrypted)) {
      add("resource.fields", `"${field.key}" says how to encrypt: that goes in the connection`);
    }
    if (field.kind === "text" && field.format !== undefined) {
      add("resource.fields", `"${field.key}" is an address: addresses go in the connection`);
    }
  }
  const { upload } = manifest.resource;
  if (upload !== undefined) {
    if (hasRepeats(upload.extensions)) add("resource.upload.extensions", "repeats an extension");
    for (const problem of uploadTextProblems(upload)) problems.push(problem);
  }
  return problems;
}

/** Lo que no tiene sentido en la declaración de cuáles extensiones son texto. */
function uploadTextProblems(upload: UploadDeclaration): ManifestProblem[] {
  const problems: ManifestProblem[] = [];
  const add = (path: string, problem: string) => problems.push({ path, problem });
  const seen = new Set<string>();
  upload.text.forEach((entry, index) => {
    const at = `resource.upload.text.${index}`;
    if (!upload.extensions.includes(entry.extension)) {
      add(`${at}.extension`, `"${entry.extension}" is not one of resource.upload.extensions`);
    }
    if (seen.has(entry.extension)) {
      add(`${at}.extension`, `"${entry.extension}" is declared as text more than once`);
    }
    seen.add(entry.extension);
    // El esquema solo comprobó que son textos: aquí se mira que la plataforma los conozca.
    const encodings: readonly string[] = entry.encodings;
    encodings.forEach((name, position) => {
      if (!isTextEncoding(name)) add(`${at}.encodings.${position}`, unknownEncodingProblem(name));
    });
    if (hasRepeats(encodings)) add(`${at}.encodings`, "repeats an encoding");
  });
  return problems;
}

export interface ManifestProblem {
  /** Dónde está el problema, como `config.fields.0.key`. */
  readonly path: string;
  readonly problem: string;
}

/** Quita las claves sin valor: un campo opcional que no viene, no existe. */
function withoutUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutUndefined);
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (inner !== undefined) out[key] = withoutUndefined(inner);
  }
  return out;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

/**
 * Revisa un manifiesto y devuelve una copia que nadie puede cambiar. Lanza un error que nombra
 * cada problema y dónde está.
 */
export function parseManifest(input: unknown): ConnectorManifest {
  const result = manifestSchema.safeParse(input);
  let manifest: ConnectorManifest | undefined;
  let problems: ManifestProblem[];
  if (result.success) {
    // El esquema ya comprobó la forma. La copia sale llana y sin claves vacías.
    manifest = withoutUndefined(result.data) as ConnectorManifest;
    problems = coherenceProblems(manifest);
  } else {
    problems = result.error.issues.map((issue) => ({
      path: issue.path.join("."),
      problem: issue.message,
    }));
  }
  if (manifest === undefined || problems.length > 0) {
    const lines = problems.map((p) => `  - ${p.path === "" ? "(manifest)" : p.path}: ${p.problem}`);
    throw new AppError("validation_failed", `Invalid connector manifest:\n${lines.join("\n")}`, {
      details: { reason: "invalid_manifest", problems },
    });
  }
  return deepFreeze(manifest);
}

// ── Ayudas ─────────────────────────────────────────────────────────────────────────────

/** Lo que el conector exige y la instalación no ofrece. Vacío si se puede usar. */
export function missingRequirements(
  manifest: ConnectorManifest,
  offered: readonly Requirement[],
): Requirement[] {
  return manifest.requirements.filter((requirement) => !offered.includes(requirement));
}

/** Un nombre con caracteres de control no es un nombre: no se cita, se rechaza. */
function assertName(name: string): void {
  if (name.length === 0 || name.length > 1000 || hasControlCharacters(name)) {
    throw new AppError("validation_failed", "An identifier must be 1 to 1000 visible characters", {
      details: { reason: "invalid_identifier" },
    });
  }
}

/** La comilla que abre y la que cierra un nombre, en cada estilo. */
const QUOTE_MARKS = {
  double_quote: ['"', '"'],
  backtick: ["`", "`"],
  bracket: ["[", "]"],
} as const satisfies Record<IdentifierQuote, readonly [string, string]>;

/**
 * Cita un nombre de la fuente (tabla, columna) como lo pide el dialecto. Lo que el nombre
 * traiga dentro queda encerrado: nunca cierra las comillas.
 */
export function quoteIdentifier(dialect: SqlDialect, name: string): string {
  assertName(name);
  const [open, close] = QUOTE_MARKS[dialect.identifierQuote];
  switch (dialect.identifierEscape) {
    case "doubled":
      return `${open}${name.replaceAll(close, close + close)}${close}`;
    case "backslash":
      // Primero la barra: si no, la que se antepone a la comilla se escaparía de nuevo.
      return `${open}${name.replaceAll("\\", "\\\\").replaceAll(close, `\\${close}`)}${close}`;
  }
}

/** El nombre completo de un recurso del catálogo, citado tramo por tramo. */
export function qualifiedName(dialect: SqlDialect, path: readonly string[]): string {
  if (path.length === 0) {
    throw new AppError("validation_failed", "A resource path needs at least one segment", {
      details: { reason: "invalid_identifier" },
    });
  }
  return path.map((segment) => quoteIdentifier(dialect, segment)).join(".");
}

const PARAM_NAME = /^[a-z][a-z0-9_]{0,62}$/;

export function isParamName(value: unknown): value is string {
  return typeof value === "string" && PARAM_NAME.test(value);
}

/** Lo que la marca necesita saber de su parámetro. Todo `QueryParam` lo trae. */
export interface PlaceholderParam {
  /** Nombre puesto por el motor (`p1`, `p2`). */
  readonly name: string;
  /** Su tipo común. */
  readonly type: string;
  /** Su valor: en un `datetime`, dice si es un instante o una hora de reloj. */
  readonly value: unknown;
}

/**
 * Con qué nombre de tipo se busca la marca de un parámetro, o `undefined` si va sin tipo: el
 * texto, y lo que no es un tipo de parámetro. Un `datetime` nulo no dice cuál de los dos es: va
 * como hora de reloj.
 */
export function parameterTypeKey(type: string, value: unknown): ParameterTypeKey | undefined {
  if (type === "datetime") {
    return typeof value === "string" && isInstant(value) ? "instant" : "datetime";
  }
  return PARAMETER_TYPE_KEYS.find((key) => key === type && key !== "instant");
}

/** La marca sola, en el estilo del dialecto. */
function bareMarker(parameters: ParameterStyle, position: number, name: string): string {
  switch (parameters.style) {
    case "numbered":
      return `${parameters.prefix}${position}`;
    case "positional":
      return "?";
    case "named":
      return `${parameters.prefix}${name}`;
    case "inline":
      throw new AppError("internal", "This dialect has no placeholders: values are written inline");
  }
}

/**
 * La marca que va en el texto de la consulta para el parámetro número `position` (desde 1). Si
 * el dialecto declara el nombre de su tipo en la fuente (`parameterTypes`), va con él, en la
 * forma estándar: `CAST($1 AS bigint)`. Con el estilo `inline` no hay marcas: el valor lo escribe
 * `literal`.
 *
 * `typed: false` pide la marca sola aunque el dialecto declare el tipo. Es para un valor que va
 * siempre junto a una columna que le da tipo: cada elemento de una lista (`id in ({{ids}})`).
 */
export function placeholder(
  dialect: SqlDialect,
  position: number,
  param: PlaceholderParam,
  options: { readonly typed?: boolean } = {},
): string {
  if (!Number.isSafeInteger(position) || position < 1 || !isParamName(param.name)) {
    throw new AppError("internal", "A query parameter needs a position from 1 and a plain name");
  }
  const marker = bareMarker(dialect.parameters, position, param.name);
  if (options.typed === false) return marker;
  const key = parameterTypeKey(param.type, param.value);
  const sourceType = key === undefined ? undefined : dialect.parameterTypes?.[key];
  if (sourceType === undefined) return marker;
  // El esquema del manifiesto ya lo revisó. Un dialecto armado a mano no pasó por ahí.
  if (!SOURCE_TYPE_NAME.test(sourceType)) {
    throw new AppError("internal", "The dialect declares a parameter type that is not a type name");
  }
  return `CAST(${marker} AS ${sourceType})`;
}
