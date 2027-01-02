/** What both drawings of the way are made with: one lies down and the other one stands. */
import type { ChartTheme } from "@mixto/core";
import type { BridgeOptions } from "./options";
import type { Paints, Way } from "./paint";
import type { Path, Step } from "./path";
import type { BridgeSayer, Line } from "./say";

export interface Drawn {
  readonly say: BridgeSayer;
  /** Both ends, and everything that adds and takes. */
  readonly path: Path;
  readonly chosen: BridgeOptions;
  readonly theme: ChartTheme;
  readonly paints: Paints;
  /** The color of what it all came to. */
  readonly net: string;
  /** Only what goes this way is looked at; `null`, all of it. */
  readonly side: Way | null;
  readonly label: string;
  /** It is the one that is pointed at, also with a finger. */
  readonly isTold: (line: Line) => boolean;
  readonly isChosen: (line: Line) => boolean;
  /** There is something to see in it. */
  readonly canOpen: (step: Step) => boolean;
  readonly onPick: (line: Line) => void;
  /** It is opened, or closed if it was. */
  readonly onOpen: (step: Step) => void;
  readonly onFewer: () => void;
}

export const PICK = "[data-pick]";
/** What can be gone through with the keyboard, in its order. */
export const picks = (box: Element | null): readonly (HTMLElement | SVGElement)[] => [
  ...(box?.querySelectorAll<HTMLElement | SVGElement>(PICK) ?? []),
];
