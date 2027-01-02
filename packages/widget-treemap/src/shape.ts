/**
 * What arrives, put as the parts of something (ADR 0442). With one field each row is a part; with
 * two, the first one is the part and the second one is what is inside it.
 */
import type { WidgetData, WidgetResult } from "@mixto/widgets";
import { toNumber } from "@mixto/widgets-kit/numbers";
import { cell, slotColumn } from "@mixto/widgets-kit/parts";
import { type Amount, addUp } from "@mixto/widgets-kit/parts/reading";

function asParts(result: WidgetResult): WidgetResult {
  const [part, within] = result.slots.category ?? [];
  const { category: _fields, ...others } = result.slots;
  return {
    ...result,
    slots: {
      ...others,
      ...(part === undefined ? {} : { category: [part] }),
      ...(within === undefined ? {} : { within: [within] }),
    },
  };
}

export function shapeOf(data: WidgetData): WidgetData {
  const { whole, groups } = data.wholes ?? {};
  const wholes = {
    ...(whole === undefined ? {} : { whole }),
    ...(groups === undefined ? {} : { parts: groups && asParts(groups) }),
  };
  return {
    main: asParts(data.main),
    extra: {},
    ...(Object.keys(wholes).length === 0 ? {} : { wholes }),
  };
}

export interface Undrawn {
  readonly count: number;
  /** What they add up to, without their sign. */
  readonly amount: Amount;
}

/** What is below zero has no area, and it is in the whole. */
export function belowZero(main: WidgetResult): Undrawn {
  const at = slotColumn(main, "value");
  const values = main.rows
    .map((row) => toNumber(cell(row, at)))
    .filter((value) => value !== null && value < 0);
  return {
    count: values.length,
    amount: addUp(values.map((value) => ({ raw: -(value ?? 0), value: -(value ?? 0) }))),
  };
}
