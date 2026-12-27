/**
 * Contrato de acceso a datos (ADR 0032): qué filas y qué columnas de un dataset recibe cada
 * persona. Lo usan igual todas las superficies que leen datos, porque lo aplica el motor de
 * consultas y no cada una de ellas.
 *
 * Tres piezas:
 * - Atributo de usuario: un dato con nombre (una región, una lista de sucursales) que se le da a
 *   una persona o a un grupo. Lo que vale para una persona es lo suyo más lo de sus grupos.
 * - Política de fila: sobre un dataset, "esta columna del resultado debe estar entre los valores
 *   de este atributo". Varias se suman: la fila tiene que cumplirlas todas.
 * - Clase de columna: normal, sensible u oculta. La sensible llega vacía a quien no tiene el
 *   permiso de ver datos sensibles. La oculta no llega a nadie que lea el dataset.
 *
 * Reglas que no cambian:
 * - Cerrado por defecto: quien no tiene valor en un atributo que una política usa no recibe
 *   ninguna fila. Ver todo pide el comodín "todos", dado a propósito.
 * - Sin política, un dataset se comporta como antes de este contrato: `decideAccess` devuelve
 *   `null` y el motor no cambia nada.
 * - Un valor nulo, o de un tipo que la política no sabe comparar, no pasa nunca.
 * - La política nombra columnas del resultado. Si el resultado no trae una columna que la
 *   política nombra, el motor no entrega nada (ver `@mixto/query`): una columna renombrada no
 *   queda sin proteger en silencio.
 *
 * Este archivo no lee la base ni conoce SQL: recibe los hechos y decide.
 */

// ── Atributos de usuario ───────────────────────────────────────────────────────────────

/** Tipos de un atributo. Con `text` se comparan textos; con `number`, números exactos. */
export const USER_ATTRIBUTE_TYPES = ["text", "number"] as const;
export type UserAttributeType = (typeof USER_ATTRIBUTE_TYPES)[number];

export function isUserAttributeType(value: unknown): value is UserAttributeType {
  return typeof value === "string" && (USER_ATTRIBUTE_TYPES as readonly string[]).includes(value);
}

const USER_ATTRIBUTE_KEY = /^[a-z][a-z0-9_]{0,39}$/;

/** La clave de un atributo: minúsculas, dígitos y guion bajo, como el nombre de un parámetro. */
export function isUserAttributeKey(value: unknown): value is string {
  return typeof value === "string" && USER_ATTRIBUTE_KEY.test(value);
}

export const USER_ATTRIBUTE_VALUE_MAX_LENGTH = 200;
/** Cuántos valores de un atributo puede tener una persona o un grupo. */
export const USER_ATTRIBUTE_MAX_VALUES = 500;
/** Dígitos de un número de atributo. Más que eso no es un identificador ni una cantidad. */
const NUMBER_MAX_DIGITS = 60;

const PLAIN_NUMBER = /^(-?)(\d+)(?:\.(\d+))?$/;

/**
 * Un número en su forma única: sin signo de más, sin ceros a la izquierda ni a la derecha del
 * punto, sin punto si no hay decimales y sin cero negativo. Así `12`, `12.0` y `012.00` son el
 * mismo valor. Devuelve `null` si el texto no es un número escrito con dígitos (no acepta
 * notación científica) o es demasiado largo.
 */
export function canonicalNumber(text: string): string | null {
  const match = PLAIN_NUMBER.exec(text);
  if (!match) return null;
  const [, sign = "", whole = "", fraction = ""] = match;
  if (whole.length + fraction.length > NUMBER_MAX_DIGITS) return null;
  const integerPart = whole.replace(/^0+(?=\d)/, "");
  const fractionPart = fraction.replace(/0+$/, "");
  const digits = fractionPart === "" ? integerPart : `${integerPart}.${fractionPart}`;
  return sign === "-" && /[1-9]/.test(digits) ? `-${digits}` : digits;
}

/** Caracteres de control, el nulo incluido, y mitades sueltas de un par Unicode. */
function isCleanText(text: string): boolean {
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return false;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(at + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      at += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/**
 * Deja el valor de un atributo en la forma única de su tipo, o `null` si no vale. Un texto se
 * guarda tal cual (se compara exacto, con sus mayúsculas y espacios); un número, en su forma
 * única.
 */
export function normalizeAttributeValue(type: UserAttributeType, raw: unknown): string | null {
  if (type === "number") {
    if (typeof raw === "number") {
      return Number.isSafeInteger(raw) ? canonicalNumber(String(raw)) : null;
    }
    return typeof raw === "string" ? canonicalNumber(raw) : null;
  }
  if (typeof raw !== "string") return null;
  if (raw.length === 0 || raw.length > USER_ATTRIBUTE_VALUE_MAX_LENGTH) return null;
  return isCleanText(raw) ? raw : null;
}

/**
 * Lo que alguien tiene en un atributo: todo (el comodín), o una lista de valores ya en su forma
 * única. Una lista vacía es lo mismo que no tener nada.
 */
export type AttributeGrant =
  | { readonly all: true }
  | { readonly all: false; readonly values: readonly string[] };

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Junta lo que una persona tiene por sí misma y por cada uno de sus grupos: la unión de los
 * valores, y el comodín si alguno lo trae. Los valores salen sin repetir y en orden.
 */
export function mergeGrants(grants: readonly AttributeGrant[]): AttributeGrant {
  const values = new Set<string>();
  for (const grant of grants) {
    if (grant.all) return { all: true };
    for (const value of grant.values) values.add(value);
  }
  return { all: false, values: [...values].sort(byText) };
}

/**
 * Quien pide, visto por el contrato. Lo arma el servidor en cada consulta, nunca la petición:
 * - `grants`: por clave de atributo, lo que la persona tiene (ya junto con lo de sus grupos).
 *   Un atributo que no está es un atributo sin valor.
 * - `seesSensitive`: si tiene el permiso de ver datos sensibles.
 */
export interface AccessSubject {
  readonly grants: ReadonlyMap<string, AttributeGrant>;
  readonly seesSensitive: boolean;
}

// ── Política de un dataset ─────────────────────────────────────────────────────────────

/** Cómo se compara la columna con el atributo. Hoy una sola forma: estar entre sus valores. */
export const ROW_POLICY_OPERATORS = ["in"] as const;
export type RowPolicyOperator = (typeof ROW_POLICY_OPERATORS)[number];

export function isRowPolicyOperator(value: unknown): value is RowPolicyOperator {
  return typeof value === "string" && (ROW_POLICY_OPERATORS as readonly string[]).includes(value);
}

export const COLUMN_CLASSES = ["normal", "sensitive", "hidden"] as const;
export type ColumnClass = (typeof COLUMN_CLASSES)[number];
/** Las clases que se guardan. `normal` es no tener clase. */
export const PROTECTED_COLUMN_CLASSES = ["sensitive", "hidden"] as const;
export type ProtectedColumnClass = (typeof PROTECTED_COLUMN_CLASSES)[number];

export function isProtectedColumnClass(value: unknown): value is ProtectedColumnClass {
  return (
    typeof value === "string" && (PROTECTED_COLUMN_CLASSES as readonly string[]).includes(value)
  );
}

/** Largo máximo del nombre de una columna, el mismo que en el esquema de un dataset. */
export const ACCESS_COLUMN_NAME_MAX_LENGTH = 300;
export const DATASET_MAX_ROW_POLICIES = 20;
export const DATASET_MAX_COLUMN_CLASSES = 1000;

/** Una política de fila: la columna del resultado y el atributo con que se compara. */
export interface RowPolicy {
  /** Nombre de la columna en el resultado, tal como lo da la fuente. */
  readonly column: string;
  /** Clave del atributo de usuario. */
  readonly attribute: string;
  readonly attributeType: UserAttributeType;
  readonly operator: RowPolicyOperator;
}

/** La clase de una columna del resultado que no es normal. */
export interface ColumnClassRule {
  readonly column: string;
  readonly class: ProtectedColumnClass;
}

/** Todo lo que un dataset declara sobre quién ve qué. */
export interface DataAccessPolicy {
  readonly rows: readonly RowPolicy[];
  readonly columns: readonly ColumnClassRule[];
}

export interface DataAccessProblem {
  /** Dónde: `rows[1].column`, `columns[0].class`, ... */
  readonly path: string;
  /** Qué pasa, en una clave corta. */
  readonly problem: string;
}

/** Un nombre de columna que se puede guardar: con algo adentro y sin caracteres de control. */
export function isAccessColumnName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= ACCESS_COLUMN_NAME_MAX_LENGTH &&
    isCleanText(value)
  );
}

/**
 * Revisa una política antes de guardarla: nombres de columna válidos, sin repetir la misma
 * regla ni dar dos clases a una columna, y dentro de los topes. Devuelve todos los problemas.
 */
export function checkDataAccessPolicy(policy: DataAccessPolicy): DataAccessProblem[] {
  const out: DataAccessProblem[] = [];
  if (policy.rows.length > DATASET_MAX_ROW_POLICIES) {
    out.push({ path: "rows", problem: "too_many" });
  }
  if (policy.columns.length > DATASET_MAX_COLUMN_CLASSES) {
    out.push({ path: "columns", problem: "too_many" });
  }
  const rules = new Set<string>();
  policy.rows.forEach((rule, index) => {
    const at = `rows[${index}]`;
    if (!isAccessColumnName(rule.column)) out.push({ path: `${at}.column`, problem: "invalid" });
    if (!isUserAttributeKey(rule.attribute)) {
      out.push({ path: `${at}.attribute`, problem: "invalid" });
    }
    if (!isUserAttributeType(rule.attributeType)) {
      out.push({ path: `${at}.attributeType`, problem: "invalid" });
    }
    if (!isRowPolicyOperator(rule.operator)) {
      out.push({ path: `${at}.operator`, problem: "invalid" });
    }
    const key = JSON.stringify([rule.column, rule.attribute]);
    if (rules.has(key)) out.push({ path: at, problem: "duplicate" });
    rules.add(key);
  });
  const classed = new Set<string>();
  policy.columns.forEach((rule, index) => {
    const at = `columns[${index}]`;
    if (!isAccessColumnName(rule.column)) out.push({ path: `${at}.column`, problem: "invalid" });
    if (!isProtectedColumnClass(rule.class)) out.push({ path: `${at}.class`, problem: "invalid" });
    if (classed.has(rule.column)) out.push({ path: `${at}.column`, problem: "duplicate" });
    classed.add(rule.column);
  });
  return out;
}

// ── La decisión ────────────────────────────────────────────────────────────────────────

/** Un filtro ya resuelto para una persona: la columna y los valores que puede ver en ella. */
export interface RowFilter {
  readonly column: string;
  readonly type: UserAttributeType;
  /** En su forma única, sin repetir y en orden. Nunca vacío. */
  readonly values: readonly string[];
}

/**
 * Qué filas recibe una persona:
 * - `all`: todas. Ninguna política de fila la limita (o tiene el comodín en cada una).
 * - `none`: ninguna. Le falta valor en algún atributo que una política usa.
 * - `filtered`: las que cumplen todos los filtros.
 */
export type RowAccess =
  | { readonly kind: "all" }
  | { readonly kind: "none" }
  | { readonly kind: "filtered"; readonly filters: readonly RowFilter[] };

/** Lo que el motor tiene que hacer con el resultado de un dataset para una persona. */
export interface AccessDecision {
  readonly rows: RowAccess;
  /** Columnas que llegan con todos sus valores vacíos. En orden. */
  readonly masked: readonly string[];
  /** Columnas que no llegan. En orden. */
  readonly hidden: readonly string[];
  /**
   * Columnas que el resultado tiene que traer: todas las que la política nombra. Si falta una,
   * el motor no entrega nada.
   */
  readonly required: readonly string[];
  /**
   * Las columnas de todas las políticas de fila, con el tipo del atributo con que se comparan.
   * No depende de quién pide: una política que no se puede comparar falla también para quien
   * tiene el comodín.
   */
  readonly compared: readonly { readonly column: string; readonly type: UserAttributeType }[];
}

const filterOrder = (a: RowFilter, b: RowFilter) =>
  byText(a.column, b.column) ||
  byText(a.type, b.type) ||
  byText(JSON.stringify(a.values), JSON.stringify(b.values));

/**
 * Decide qué recibe una persona de un dataset con esta política. Devuelve `null` si la política
 * no dice nada: ese dataset se comporta como antes de este contrato.
 *
 * No hay excepciones por rol: una persona que administra el espacio también necesita el comodín
 * para ver todas las filas.
 */
export function decideAccess(
  policy: DataAccessPolicy,
  subject: AccessSubject,
): AccessDecision | null {
  if (policy.rows.length === 0 && policy.columns.length === 0) return null;

  const filters: RowFilter[] = [];
  let none = false;
  for (const rule of policy.rows) {
    const grant = subject.grants.get(rule.attribute);
    if (grant?.all === true) continue;
    const values = new Set<string>();
    for (const raw of grant?.values ?? []) {
      const value = normalizeAttributeValue(rule.attributeType, raw);
      if (value !== null) values.add(value);
    }
    if (values.size === 0) none = true;
    else {
      filters.push({
        column: rule.column,
        type: rule.attributeType,
        values: [...values].sort(byText),
      });
    }
  }
  const rows: RowAccess = none
    ? { kind: "none" }
    : filters.length === 0
      ? { kind: "all" }
      : { kind: "filtered", filters: dedupe(filters.sort(filterOrder)) };

  const hidden = new Set<string>();
  const masked = new Set<string>();
  for (const rule of policy.columns) {
    if (rule.class === "hidden") hidden.add(rule.column);
    else if (!subject.seesSensitive) masked.add(rule.column);
  }
  // Una columna oculta no llega: no hace falta además vaciarla.
  for (const column of hidden) masked.delete(column);

  const required = new Set<string>();
  for (const rule of policy.rows) required.add(rule.column);
  for (const rule of policy.columns) required.add(rule.column);
  const compared = new Map<string, { column: string; type: UserAttributeType }>();
  for (const rule of policy.rows) {
    compared.set(JSON.stringify([rule.column, rule.attributeType]), {
      column: rule.column,
      type: rule.attributeType,
    });
  }

  return {
    rows,
    masked: [...masked].sort(byText),
    hidden: [...hidden].sort(byText),
    required: [...required].sort(byText),
    compared: [...compared.values()].sort(
      (a, b) => byText(a.column, b.column) || byText(a.type, b.type),
    ),
  };
}

function dedupe(sorted: readonly RowFilter[]): RowFilter[] {
  const out: RowFilter[] = [];
  for (const filter of sorted) {
    const last = out.at(-1);
    if (last === undefined || filterOrder(last, filter) !== 0) out.push(filter);
  }
  return out;
}

/** La forma estable de una decisión, lista para entrar a una huella. */
export type AccessKey = {
  readonly rows:
    | "all"
    | "none"
    | readonly {
        readonly column: string;
        readonly type: UserAttributeType;
        readonly values: readonly string[];
      }[];
  readonly masked: readonly string[];
  readonly hidden: readonly string[];
  /** Lo que la política le exige al resultado: sus columnas y los tipos con que se comparan. */
  readonly required: readonly string[];
  readonly compared: readonly { readonly column: string; readonly type: UserAttributeType }[];
};

/**
 * La parte de la llave de caché que depende de quién mira. Dos personas comparten un resultado
 * guardado solo si esta llave es igual para las dos, es decir, si el motor les entregaría
 * exactamente lo mismo. Es por alcance y no por persona: dos personas con los mismos valores
 * comparten; una con el comodín y otra con la lista completa, no.
 *
 * Lleva la decisión entera, también lo que la política le exige al resultado (`required` y
 * `compared`), que es igual para todos los que leen el dataset. Sin eso, quien tiene el comodín
 * daría la misma llave antes y después de que la política pase a nombrar una columna que el
 * resultado no trae, y un resultado guardado seguiría sirviendo cuando la consulta de verdad ya
 * no entrega nada.
 *
 * `null` es "sin política", y es distinto de cualquier decisión: un resultado sin política no
 * se comparte nunca con uno que la tiene.
 *
 * La caché (tarea 10 de F1) tiene que incluir esta llave siempre, y guardar solo resultados que
 * ya pasaron por el motor con esta misma decisión.
 */
export function accessKey(decision: AccessDecision | null): AccessKey | null {
  if (decision === null) return null;
  const compared = new Map<string, { column: string; type: UserAttributeType }>();
  for (const { column, type } of decision.compared) {
    compared.set(JSON.stringify([column, type]), { column, type });
  }
  const rows =
    decision.rows.kind === "filtered"
      ? dedupe(
          decision.rows.filters
            .map((filter) => ({
              column: filter.column,
              type: filter.type,
              values: [...new Set(filter.values)].sort(byText),
            }))
            .sort(filterOrder),
        )
      : decision.rows.kind;
  return {
    rows,
    masked: [...new Set(decision.masked)].sort(byText),
    hidden: [...new Set(decision.hidden)].sort(byText),
    required: [...new Set(decision.required)].sort(byText),
    compared: [...compared.values()].sort(
      (a, b) => byText(a.column, b.column) || byText(a.type, b.type),
    ),
  };
}

/**
 * Arma la comprobación de un filtro sobre un valor del resultado, ya en su forma común. Un
 * nulo, o un valor que no es del tipo del filtro, no pasa.
 */
export function rowFilterTest(filter: RowFilter): (value: unknown) => boolean {
  const allowed = new Set(filter.values);
  if (filter.type === "text") {
    return (value) => typeof value === "string" && allowed.has(value);
  }
  return (value) => {
    const text =
      typeof value === "string"
        ? value
        : typeof value === "number" && Number.isSafeInteger(value)
          ? String(value)
          : null;
    if (text === null) return false;
    const number = canonicalNumber(text);
    return number !== null && allowed.has(number);
  };
}

// ── Acceso completo a una conexión ─────────────────────────────────────────────────────

/**
 * Lo que las políticas de los datasets de una conexión protegen, todo junto: los atributos que
 * usan sus políticas de fila y si alguno tiene columnas sensibles u ocultas.
 */
export interface ConnectionGovernance {
  readonly attributes: readonly string[];
  readonly protectedColumns: boolean;
}

/**
 * ¿Ve esta persona todo lo que hay en la conexión? Escribir SQL contra una conexión es leer lo
 * que su credencial deja leer, y el motor no puede filtrar un texto que no conoce. Por eso el
 * SQL libre (una consulta suelta, un borrador) y publicar, mover o borrar un dataset piden
 * acceso completo: el comodín en cada atributo que usan las políticas de la conexión y, si
 * alguna columna está protegida, el permiso de ver datos sensibles.
 *
 * Una conexión sin políticas no restringe a nadie: es el comportamiento de antes.
 */
export function hasFullAccess(governance: ConnectionGovernance, subject: AccessSubject): boolean {
  if (governance.protectedColumns && !subject.seesSensitive) return false;
  return governance.attributes.every((key) => subject.grants.get(key)?.all === true);
}
