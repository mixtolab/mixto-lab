import type { MapEnd } from "./graph";

/** A page that draws something of a model, and the measures it asks for. */
export interface ModelPage {
  /** Empty, like the name, if whoever looks cannot see it. */
  readonly id: string;
  readonly name: string;
  readonly measures: readonly string[];
  /** What it asks of the tables on its own: what it separates by, and columns that are not measured. */
  readonly reads?: readonly MapEnd[];
}
