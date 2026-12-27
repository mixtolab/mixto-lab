/**
 * Lo que la persona ya eligió y el servidor todavía no dibujó (revisión del ADR 0195). Cada cambio
 * de variable es una navegación: mientras el servidor arma la página, la que se ve sigue con los
 * valores de antes. Un segundo cambio en ese rato (otro control, otro indicador) tiene que armarse
 * sobre el primero; si se armara sobre la página que se ve, la dirección nueva traería el valor
 * viejo de la primera variable y el primer cambio se perdería sin aviso.
 *
 * No depende de cuánto tarde el servidor: lo pendiente se suelta cuando llega la página de la
 * última navegación (su dirección es la que se pidió), o cuando la persona va atrás o adelante.
 * Una página de una navegación anterior que llegue antes no lo suelta. Lo usa el navegador: no
 * importa nada en ejecución.
 */
import type { PageVariableValue } from "@mixto/core";
import type { UrlVariable } from "./variables-url";

/** Dos consultas de la dirección son la misma, con la codificación que sea. */
const sameSearch = (a: string, b: string): boolean =>
  new URLSearchParams(a).toString() === new URLSearchParams(b).toString();

export interface PendingValues {
  /** Las variables con los valores de la última navegación que todavía no llegó. */
  over<V extends UrlVariable>(variables: readonly V[]): readonly V[];
  /** Se navegó a `search` con estos valores de variable. */
  navigated(search: string, values: ReadonlyMap<string, PageVariableValue>): void;
  /** Llegó una página del servidor; `search` es la consulta de la dirección que se ve. */
  rendered(search: string): void;
  /** La persona fue atrás o adelante: manda la entrada del historial, no lo pendiente. */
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
