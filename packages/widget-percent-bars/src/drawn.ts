/** What the two ways of drawing several bars share: what is known of them and what is done with them. */
import type { Sayer } from "@mixto/widgets-kit/parts/say";
import type { ReactNode } from "react";
import type { Bands } from "./bands";
import type { BandLook } from "./bands-view";
import type { Bar, Cell } from "./crossing";
import type { SeveralLayout } from "./layout-several";
import type { PercentBarsOptions } from "./options";

export interface Drawn {
  readonly layout: SeveralLayout;
  readonly chosen: PercentBarsOptions;
  readonly say: Sayer;
  readonly label: string;
  readonly look: Omit<BandLook, "onPick">;
  readonly bandsIn: (bar: Bar, long: number) => Bands;
  /** The names of the parts, to put them first. */
  readonly names: ReactNode;
  /** The bars that are told apart. */
  readonly lit: ReadonlySet<string>;
  readonly isChosen: (cell: Cell) => boolean;
  /** Something happens when it is touched. */
  readonly touches: (bar: Bar, cell: Cell | undefined) => boolean;
  readonly pick: (bar: Bar, cell: Cell | undefined) => void;
  /** What a bar says for whoever does not see it. */
  readonly spoken: (bar: Bar) => string;
}
