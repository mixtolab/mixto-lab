/**
 * Data access contract (ADR 0032): which rows and which columns of a dataset each person receives.
 * Every surface that reads data uses it the same way, because the query engine applies it and not
 * each one of them.
 *
 * Three pieces:
 * - User attribute: a named piece of data (a region, a list of branches) given to a person or to a
 *   group. What applies to a person is their own plus that of their groups.
 * - Row policy: on a dataset, "this column of the result must be among the values of this
 *   attribute". Several add up: the row has to meet all of them.
 * - Column class: normal, sensitive or hidden. The sensitive one arrives empty to whoever lacks the
 *   permission to see sensitive data. The hidden one reaches nobody who reads the dataset.
 *
 * Rules that do not change:
 * - Closed by default: whoever has no value in an attribute that a policy uses receives no rows.
 *   Seeing everything requires the "all" wildcard, given on purpose.
 * - Without a policy, a dataset behaves as before this contract: `decideAccess` returns `null` and
 *   the engine changes nothing.
 * - A null value, or one of a type the policy cannot compare, never passes.
 * - The policy names columns of the result. If the result does not bring a column that the policy
 *   names, the engine hands over nothing (see `@mixto/query`): a renamed column is not silently
 *   left unprotected.
 *
 * This file does not read the database or know SQL: it receives the facts and decides.
 */
import { isPositionalColumnName } from "./dataset-schema";
import { withoutEndingZeros } from "./format";

// ── User attributes ────────────────────────────────────────────────────────────────────

/** Types of an attribute. With `text`, texts are compared; with `number`, exact numbers. */
export const USER_ATTRIBUTE_TYPES = ["text", "number"] as const;
export type UserAttributeType = (typeof USER_ATTRIBUTE_TYPES)[number];

export function isUserAttributeType(value: unknown): value is UserAttributeType {
  return typeof value === "string" && (USER_ATTRIBUTE_TYPES as readonly string[]).includes(value);
}

const USER_ATTRIBUTE_KEY = /^[a-z][a-z0-9_]{0,39}$/;

/** The key of an attribute: lowercase letters, digits and underscore, like a parameter name. */
export function isUserAttributeKey(value: unknown): value is string {
  return typeof value === "string" && USER_ATTRIBUTE_KEY.test(value);
}

export const USER_ATTRIBUTE_VALUE_MAX_LENGTH = 200;
/** How many values of an attribute a person or a group can have. */
export const USER_ATTRIBUTE_MAX_VALUES = 500;
/** Digits of an attribute number. More than that is not an identifier or a quantity. */
const NUMBER_MAX_DIGITS = 60;

const PLAIN_NUMBER = /^(-?)(\d+)(?:\.(\d+))?$/;

/**
 * A number in its single form: no plus sign, no leading zeros nor trailing zeros after the point,
 * no point if there are no decimals and no negative zero. So `12`, `12.0` and `012.00` are the same
 * value. Returns `null` if the text is not a number written with digits (it does not accept
 * scientific notation) or is too long.
 */
export function canonicalNumber(text: string): string | null {
  const match = PLAIN_NUMBER.exec(text);
  if (!match) return null;
  const [, sign = "", whole = "", fraction = ""] = match;
  if (whole.length + fraction.length > NUMBER_MAX_DIGITS) return null;
  const integerPart = whole.replace(/^0+(?=\d)/, "");
  const fractionPart = withoutEndingZeros(fraction);
  const digits = fractionPart === "" ? integerPart : `${integerPart}.${fractionPart}`;
  return sign === "-" && /[1-9]/.test(digits) ? `-${digits}` : digits;
}

/** Control characters, the null included, and lone halves of a Unicode pair. */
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
 * Leaves an attribute value in the single form of its type, or `null` if it is not valid. A text is
 * stored as is (it is compared exactly, with its capitals and spaces); a number, in its single
 * form.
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
 * What someone has in an attribute: everything (the wildcard), or a list of values already in their
 * single form. An empty list is the same as having nothing.
 */
export type AttributeGrant =
  | { readonly all: true }
  | { readonly all: false; readonly values: readonly string[] };

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Puts together what a person has on their own and through each of their groups: the union of the
 * values, and the wildcard if any of them brings it. The values come out without repeats and in
 * order.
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
 * Whoever asks, as seen by the contract. The server builds it on each query, never the request:
 * - `grants`: by attribute key, what the person has (already joined with that of their groups). An
 *   attribute that is not there is an attribute without a value.
 * - `seesSensitive`: whether they have the permission to see sensitive data.
 */
export interface AccessSubject {
  readonly grants: ReadonlyMap<string, AttributeGrant>;
  readonly seesSensitive: boolean;
}

// ── Policy of a dataset ────────────────────────────────────────────────────────────────

/** How the column is compared with the attribute. Today only one way: being among its values. */
export const ROW_POLICY_OPERATORS = ["in"] as const;
export type RowPolicyOperator = (typeof ROW_POLICY_OPERATORS)[number];

export function isRowPolicyOperator(value: unknown): value is RowPolicyOperator {
  return typeof value === "string" && (ROW_POLICY_OPERATORS as readonly string[]).includes(value);
}

export const COLUMN_CLASSES = ["normal", "sensitive", "hidden"] as const;
export type ColumnClass = (typeof COLUMN_CLASSES)[number];
/** The classes that are stored. `normal` is having no class. */
export const PROTECTED_COLUMN_CLASSES = ["sensitive", "hidden"] as const;
export type ProtectedColumnClass = (typeof PROTECTED_COLUMN_CLASSES)[number];

export function isProtectedColumnClass(value: unknown): value is ProtectedColumnClass {
  return (
    typeof value === "string" && (PROTECTED_COLUMN_CLASSES as readonly string[]).includes(value)
  );
}

/** Maximum length of a column name, the same as in a dataset's schema. */
export const ACCESS_COLUMN_NAME_MAX_LENGTH = 300;
export const DATASET_MAX_ROW_POLICIES = 20;
export const DATASET_MAX_COLUMN_CLASSES = 1000;

/**
 * For a rule on a name that says a place (`isPositionalColumnName`): the columns of the result, in
 * order, among which someone confirmed that it is that one. `null` or absent: nobody has confirmed
 * it for what is published today, and nothing is delivered until someone does (ADR 0349).
 */
export type ConfirmedColumns = readonly string[] | null;

/** A row policy: the result column and the attribute it is compared with. */
export interface RowPolicy {
  /** Name of the column in the result, as the source gives it. */
  readonly column: string;
  /** Key of the user attribute. */
  readonly attribute: string;
  readonly attributeType: UserAttributeType;
  readonly operator: RowPolicyOperator;
  readonly confirmedAmong?: ConfirmedColumns;
}

/** The class of a result column that is not normal. */
export interface ColumnClassRule {
  readonly column: string;
  readonly class: ProtectedColumnClass;
  readonly confirmedAmong?: ConfirmedColumns;
}

/** Everything a dataset declares about who sees what. */
export interface DataAccessPolicy {
  readonly rows: readonly RowPolicy[];
  readonly columns: readonly ColumnClassRule[];
}

export interface DataAccessProblem {
  /** Where: `rows[1].column`, `columns[0].class`, ... */
  readonly path: string;
  /** What is wrong, in a short key. */
  readonly problem: string;
}

/** A column name that can be stored: with something in it and without control characters. */
export function isAccessColumnName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= ACCESS_COLUMN_NAME_MAX_LENGTH &&
    isCleanText(value)
  );
}

/**
 * Checks a policy before saving it: valid column names, without repeating the same rule or giving
 * two classes to a column, and within the caps. Returns all the problems.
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

// ── The decision ───────────────────────────────────────────────────────────────────────

/** A filter already resolved for a person: the column and the values they can see in it. */
export interface RowFilter {
  readonly column: string;
  readonly type: UserAttributeType;
  /** In their single form, without repeats and in order. Never empty. */
  readonly values: readonly string[];
}

/**
 * Which rows a person receives:
 * - `all`: all of them. No row policy limits them (or they have the wildcard in each one).
 * - `none`: none. They lack a value in some attribute that a policy uses.
 * - `filtered`: those that meet all the filters.
 */
export type RowAccess =
  | { readonly kind: "all" }
  | { readonly kind: "none" }
  | { readonly kind: "filtered"; readonly filters: readonly RowFilter[] };

/** What the engine has to do with a dataset's result for a person. */
export interface AccessDecision {
  readonly rows: RowAccess;
  /** Columns that arrive with all their values empty. In order. */
  readonly masked: readonly string[];
  /** Columns that do not arrive. In order. */
  readonly hidden: readonly string[];
  /**
   * Which of those two kinds are calculated columns, closed by what they come from and not by the policy
   * (`accessOverCalculated`). They may be missing from the result: without what they are calculated with,
   * there is no column to close.
   */
  readonly derived?: readonly string[];
  /**
   * Columns that the result has to bring: all those the policy names. If one is missing, the engine
   * hands over nothing.
   */
  readonly required: readonly string[];
  /**
   * The columns of all the row policies, with the type of the attribute they are compared with. It
   * does not depend on who asks: a policy that cannot be compared also fails for whoever has the
   * wildcard.
   */
  readonly compared: readonly { readonly column: string; readonly type: UserAttributeType }[];
  /**
   * The columns the policy names by their place, each with the result it was confirmed for. Absent
   * if there are none. It does not depend on who asks.
   */
  readonly positional?: readonly {
    readonly column: string;
    readonly among: ConfirmedColumns;
  }[];
}

const filterOrder = (a: RowFilter, b: RowFilter) =>
  byText(a.column, b.column) ||
  byText(a.type, b.type) ||
  byText(JSON.stringify(a.values), JSON.stringify(b.values));

/**
 * Decides what a person receives from a dataset with this policy. Returns `null` if the policy says
 * nothing: that dataset behaves as before this contract.
 *
 * There are no exceptions by role: a person who administers the workspace also needs the wildcard
 * to see all the rows.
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
  // A hidden column does not arrive: there is no need to empty it as well.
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

  // Two rules may name the same place: it is confirmed only if it is for both.
  const places = new Map<string, ConfirmedColumns>();
  for (const { column, confirmedAmong = null } of [...policy.rows, ...policy.columns]) {
    if (!isPositionalColumnName(column)) continue;
    places.set(column, places.get(column) === null ? null : confirmedAmong);
  }
  const positional = [...places]
    .map(([column, among]) => ({ column, among }))
    .sort((a, b) => byText(a.column, b.column));

  return {
    ...(positional.length === 0 ? {} : { positional }),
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

/** The stable form of a decision, ready to go into a fingerprint. */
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
  /** What the policy demands of the result: its columns and the types they are compared with. */
  readonly required: readonly string[];
  readonly compared: readonly { readonly column: string; readonly type: UserAttributeType }[];
  /** Only if the policy names a column by its place: the other keys stay as they were. */
  readonly positional?: AccessDecision["positional"];
};

/**
 * The part of the cache key that depends on who is looking. Two people share a stored result only
 * if this key is the same for both, that is, if the engine would hand them exactly the same thing.
 * It is by scope and not by person: two people with the same values share; one with the wildcard
 * and another with the full list do not.
 *
 * It carries the whole decision, also what the policy demands of the result (`required` and
 * `compared`), which is the same for everyone who reads the dataset. Without that, whoever has the
 * wildcard would give the same key before and after the policy starts naming a column that the
 * result does not bring, and a stored result would keep being served when the real query no longer
 * hands over anything.
 *
 * `null` is "without a policy", and it is different from any decision: a result without a policy is
 * never shared with one that has it.
 *
 * The cache (F1 task 10) has to include this key always, and store only results that already went
 * through the engine with this same decision.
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
    ...(decision.positional === undefined ? {} : { positional: decision.positional }),
  };
}

/**
 * Builds the check of a filter over a result value, already in its common form. A null, or a value
 * that is not of the filter's type, does not pass.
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

// ── Full access to a connection ────────────────────────────────────────────────────────

/**
 * What the policies of a connection's datasets protect, all together: the attributes that their row
 * policies use and whether any of them has sensitive or hidden columns.
 */
export interface ConnectionGovernance {
  readonly attributes: readonly string[];
  readonly protectedColumns: boolean;
}

/**
 * Does this person see everything there is in the connection? Writing SQL against a connection is
 * reading whatever its credential lets one read, and the engine cannot filter a text it does not
 * know. That is why free SQL (a one-off query, a draft) and publishing, moving or deleting a
 * dataset require full access: the wildcard in each attribute that the connection's policies use
 * and, if some column is protected, the permission to see sensitive data.
 *
 * A connection without policies restricts nobody: it is the behavior from before.
 */
export function hasFullAccess(governance: ConnectionGovernance, subject: AccessSubject): boolean {
  if (governance.protectedColumns && !subject.seesSensitive) return false;
  return governance.attributes.every((key) => subject.grants.get(key)?.all === true);
}
