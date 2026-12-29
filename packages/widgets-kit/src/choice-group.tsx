import { Icon, segmentClass, segmentedClass, useSlidingMark } from "@mixto/ui";
import { type KeyboardEvent, type ReactNode, useId } from "react";

/** An option of a group, already written for the person. */
export interface ChoiceItem {
  /** Distinct in the group: it says which one was chosen. */
  readonly key: string;
  readonly label: string;
  readonly checked: boolean;
}

export interface ChoiceGroupProps {
  /** The name of the group for whoever reads it: the variable's label. */
  readonly legend: string;
  /** Whether it is shown above; if not, it stays only for the screen reader. */
  readonly showLegend: boolean;
  /** Several at once (checkboxes) or only one (radio buttons). */
  readonly multiple: boolean;
  /**
   * `segments`: together in one piece, as in the approved sample (ADR 0292). `list`: one per line,
   * as inside a filter's box. In `list` with only one, each option is a button: the arrows walk
   * without choosing, and Enter, Space or a click choose. That way whoever uses the keyboard does
   * not choose (or close the box, or ask for data) at each step.
   */
  readonly look: "segments" | "list";
  readonly items: readonly ChoiceItem[];
  readonly onPick: (key: string) => void;
  /** What goes between the label and the options (a picker's search). */
  readonly lead?: ReactNode;
  /** What goes below the options (a notice). */
  readonly after?: ReactNode;
}

/** Walks the buttons of a list with the arrows, Home and End, without choosing. */
function moveFocus(event: KeyboardEvent<HTMLButtonElement>) {
  const buttons = [
    ...(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
      "button[data-choice]",
    ) ?? []),
  ];
  const at = buttons.indexOf(event.currentTarget);
  let next: number;
  switch (event.key) {
    case "ArrowDown":
      next = Math.min(at + 1, buttons.length - 1);
      break;
    case "ArrowUp":
      next = Math.max(at - 1, 0);
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = buttons.length - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  buttons[next]?.focus();
}

/**
 * A row of a single-option menu: the chosen one, in gray and with its check mark, like the floating
 * piece of the sample (ADR 0292). Without circles: it is not a form, it is a list to choose from.
 */
const PICK_ROW =
  "flex min-h-control w-full cursor-pointer items-center gap-2 rounded-theme px-2 text-left text-body text-foreground hover:bg-accent hover:text-accent-foreground aria-pressed:bg-accent aria-pressed:font-emphasis aria-pressed:text-accent-foreground max-md:min-h-touch";

const ROW =
  "relative flex min-h-control cursor-pointer items-center gap-2 rounded-theme px-2 text-body text-foreground hover:bg-accent hover:text-accent-foreground has-checked:font-emphasis max-md:min-h-touch";

/**
 * A group of options with the browser controls: radio buttons or checkboxes, with their usual keys
 * (arrows, space) and their name for the screen reader. The control sits over the label,
 * transparent: that way the theme's focus outline draws around the whole option and there is no
 * need to write one of our own.
 *
 * In `segments` the group name goes on the left, on the same line, so that the control fits in a
 * filter row.
 */
export function ChoiceGroup({
  legend,
  showLegend,
  multiple,
  look,
  items,
  onPick,
  lead,
  after,
}: ChoiceGroupProps) {
  const name = useId();
  const segments = look === "segments";
  const pickOne = look === "list" && !multiple;
  // A single Tab stop for the list: the chosen one, or the first if there is none. That way, on
  // opening, focus reaches the chosen one, and Tab leaves the list instead of going through each
  // option.
  const stop = items.find((item) => item.checked)?.key ?? items[0]?.key;
  // With several at once there is no single mark to follow.
  const rail = useSlidingMark<HTMLDivElement>(
    segments && !multiple ? items.find((item) => item.checked)?.key : null,
  );
  const button = (item: ChoiceItem) => (
    <button
      key={item.key}
      type="button"
      data-choice=""
      tabIndex={item.key === stop ? 0 : -1}
      aria-pressed={item.checked}
      onClick={() => onPick(item.key)}
      onKeyDown={moveFocus}
      className={PICK_ROW}
    >
      <span className="min-w-0 flex-1 break-words">{item.label}</span>
      <span aria-hidden="true" className="inline-flex size-4 shrink-0 items-center justify-center">
        {item.checked ? <Icon name="check" /> : null}
      </span>
    </button>
  );
  const option = (item: ChoiceItem) => (
    <label
      key={item.key}
      data-chosen={segments && item.checked ? "true" : undefined}
      className={
        segments ? `relative cursor-pointer ${segmentClass(item.checked, "default")}` : ROW
      }
    >
      {segments ? null : (
        <span
          aria-hidden="true"
          className={`inline-flex size-4 shrink-0 border-(length:--mx-border-thin) ${multiple ? "rounded-theme-small" : "rounded-pill"} ${item.checked ? "border-primary bg-primary" : "border-input-border bg-background"}`}
        />
      )}
      <span className="min-w-0 break-words">{item.label}</span>
      <input
        type={multiple ? "checkbox" : "radio"}
        name={name}
        checked={item.checked}
        onChange={() => onPick(item.key)}
        className="absolute inset-0 m-0 cursor-pointer appearance-none rounded-theme-small bg-transparent"
      />
    </label>
  );
  if (segments) {
    // The legend floats to the left: that way it stays on the same line as the options and is still
    // the group name for the screen reader.
    return (
      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend
          className={
            showLegend
              ? "float-left mr-2 flex h-control items-center p-0 text-support text-muted-foreground"
              : "sr-only"
          }
        >
          {legend}
        </legend>
        <div ref={rail} className={segmentedClass("default")}>
          {items.map(option)}
        </div>
        {after ? <div className="clear-left pt-1">{after}</div> : null}
      </fieldset>
    );
  }
  return (
    <fieldset className="m-0 flex min-h-0 min-w-0 flex-1 flex-col gap-2 border-0 p-0">
      <legend className={showLegend ? "p-0 text-caption text-muted-foreground" : "sr-only"}>
        {legend}
      </legend>
      {lead}
      {pickOne ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
          {items.map(button)}
        </div>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
          {items.map(option)}
        </div>
      )}
      {after}
    </fieldset>
  );
}
