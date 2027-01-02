/** Those nothing happened to, in a line: who they are is known, and none asks to be looked at. */

import { QUIET } from "./layout";
import type { Series } from "./news";
import type { Sayer } from "./say";

/** As many names as fit, and how many more there are. */
export function namesIn(
  names: readonly string[],
  room: number,
  widthOf: (text: string) => number,
  more: (names: string, count: number) => string,
): string {
  const all = names.join(", ");
  if (widthOf(all) <= room) return all;
  let said = "";
  for (let count = names.length - 1; count > 0 && said === ""; count -= 1) {
    const some = more(names.slice(0, count).join(", "), names.length - count);
    if (widthOf(some) <= room) said = some;
  }
  return said;
}

/** Between how many there are and their names. */
const BETWEEN = 12;

export function Quiet({
  quiet,
  isOpen,
  say,
  across,
  inset,
  widthOf,
  onOpen,
}: {
  quiet: readonly Series[];
  isOpen: boolean;
  say: Sayer;
  /** How wide the piece is. */
  across: number;
  inset: number;
  widthOf: (text: string) => number;
  onOpen: () => void;
}) {
  const { t } = say;
  const head = t(isOpen ? "hideQuiet" : "quiet", { count: quiet.length });
  const names = isOpen
    ? ""
    : namesIn(
        quiet.map(say.name),
        across - inset * 2 - widthOf(head) - BETWEEN,
        widthOf,
        (some, count) => t("andMore", { names: some, count }),
      );
  return (
    <button
      type="button"
      data-findings-quiet=""
      aria-expanded={isOpen}
      onClick={onOpen}
      className={`flex w-full shrink-0 cursor-pointer items-center gap-3 border-x-0 border-t-(length:--mx-border-thin) border-b-0 bg-transparent px-card py-1 text-left text-caption text-muted-foreground hover:bg-muted ${QUIET.row}`}
    >
      <span className="shrink-0 font-emphasis text-foreground">{head}</span>
      <span className="min-w-0 truncate">{names}</span>
    </button>
  );
}
