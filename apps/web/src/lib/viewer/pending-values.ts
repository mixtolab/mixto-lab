/**
 * What the person already chose and the server has not drawn yet (review of ADR 0195). Each
 * variable change is a navigation: while the server builds the page, the one in view still has the
 * previous values. A second change in that time (another control, another indicator) has to be
 * built on top of the first; if it were built on the page in view, the new address would bring the
 * old value of the first variable and the first change would be lost without notice.
 *
 * It does not depend on how long the server takes: what is pending is released when the page of the
 * last navigation arrives (its address is the one that was asked), or when the person goes back or
 * forward. A page of an earlier navigation that arrives before does not release it. The browser
 * uses it: it imports nothing at runtime.
 */
import type { PageVariableValue } from "@mixto/core";
import type { UrlVariable } from "./variables-url";

/** Two address queries are the same, with whatever encoding. */
const sameSearch = (a: string, b: string): boolean =>
  new URLSearchParams(a).toString() === new URLSearchParams(b).toString();

export interface PendingValues {
  /** The variables with the values of the last navigation that has not arrived yet. */
  over<V extends UrlVariable>(variables: readonly V[]): readonly V[];
  /** Navigated to `search` with these variable values. */
  navigated(search: string, values: ReadonlyMap<string, PageVariableValue>): void;
  /** A page from the server arrived; `search` is the query of the address in view. */
  rendered(search: string): void;
  /** The person went back or forward: the history entry rules, not what is pending. */
  forget(): void;
}

export function createPendingValues(): PendingValues {
  let pending: {
    readonly search: string;
    readonly values: ReadonlyMap<string, PageVariableValue>;
  } | null = null;
  return {
    over(variables) {
      const values = pending?.values;
      if (!values) return variables;
      return variables.map((v) => {
        const value = values.get(v.name);
        return value === undefined ? v : { ...v, value };
      });
    },
    navigated(search, values) {
      pending = { search, values: new Map(values) };
    },
    rendered(search) {
      if (pending && sameSearch(pending.search, search)) pending = null;
    },
    forget() {
      pending = null;
    },
  };
}
