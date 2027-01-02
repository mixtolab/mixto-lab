/** What follows from looking at some parts, whatever they are drawn as. */
import type { WidgetInteractions } from "@mixto/widgets";
import { useTranslations } from "next-intl";
import { describe, expect, it } from "vitest";
import { factsOf } from "./facts";
import { readPartsOptions } from "./options";
import { arrange } from "./reading";
import { type Drawn, type Given, markup, propsOf } from "./testing";
import { type HeldParts, isEmpty, isHeld, type Source, seeParts, useParts } from "./view";

const GIVEN: Given = {
  compared: true,
  rows: [
    ["Central", 60, 50],
    ["Harbor", 30, 35],
    ["North", 6, 5],
    ["South", 4, 4],
  ],
};

type Asked = Omit<Parameters<typeof useParts>[0], "words">;
function Look({ hear, ...asked }: Asked & { hear: (held: HeldParts) => void }) {
  const t = useTranslations("widgets.parts");
  const figures = useTranslations("widgets.figures");
  const shared = useTranslations("widgets.shared");
  const held = useParts({ ...asked, words: { t, figures, shared } });
  if (isHeld(held)) hear(held);
  return null;
}

/** What a widget holds, without drawing anything. */
function heldOf(given: Given, drawn: Drawn = {}, sourceOf?: (row: number) => Source): HeldParts {
  const { data, format, interactions } = propsOf(given, {}, drawn);
  const found: HeldParts[] = [];
  markup(
    <Look
      hear={(held) => found.push(held)}
      data={data}
      main={data?.main}
      format={format}
      interactions={interactions}
      chosen={readPartsOptions({})}
      sourceOf={sourceOf}
    />,
  );
  const [held] = found;
  if (!held) throw new Error("nothing was held");
  return held;
}

/** With two of them on their own and the others gathered. */
const seenOf = (held: HeldParts) => {
  const { shown, hidden } = arrange(held.reading, {
    limit: 3,
    order: "largest",
    nameOf: held.say.name,
  });
  const facts = factsOf(held.reading, held.say, readPartsOptions({}), "change");
  return seeParts(held, { shown, hidden, facts });
};

/** A page that keeps the library that was touched, with what it keeps now. */
const listening = (value: unknown, emitted: unknown[] = []): WidgetInteractions =>
  ({
    events: { select: { writes: ["which"], fields: { which: "library" } } },
    variables: { which: { name: "which", type: "text", value } },
    emit: (event: string, given: unknown) => emitted.push([event, given]),
  }) as unknown as WidgetInteractions;

describe("what is known of some parts once they are laid out", () => {
  it("one that was gathered is in the rest, and keeps its own name", () => {
    const held = heldOf(GIVEN);
    const seen = seenOf(held);
    const [central] = held.reading.parts;
    const south = held.reading.parts.at(-1);
    expect(seen.shownAs(central?.key ?? "")).toBe(central?.key);
    expect(seen.partOf("rest")?.count).toBe(2);
    expect(seen.shownAs(south?.key ?? "")).toBe("rest");
    expect(seen.partOf(south?.key)?.name).toBe("South");
  });

  it("touching a part says its row and its field, and what is not one of them says nothing", () => {
    const emitted: unknown[] = [];
    const held = heldOf(GIVEN, { interactions: listening(null, emitted) });
    const { pick, partOf } = seenOf(held);
    const [central, harbor] = held.reading.parts;
    if (!central || !harbor) throw new Error("no parts");
    pick(harbor);
    const rest = partOf("rest");
    if (rest) pick(rest);
    pick({ ...central, key: "gone", kind: "gone" });
    expect(emitted).toEqual([["select", { row: 1, value: "loans" }]]);
  });

  it("what is read apart from its result says where each part is in it", () => {
    const emitted: unknown[] = [];
    const held = heldOf(GIVEN, { interactions: listening(null, emitted) }, (row) => ({
      row: 7,
      field: `measure${row}`,
    }));
    const [central] = held.reading.parts;
    if (central) seenOf(held).pick(central);
    expect(emitted).toEqual([["select", { row: 7, value: "measure0" }]]);
  });

  it("the one the page keeps is the chosen one; of several, none is before it is touched", () => {
    const named = (value: unknown) =>
      heldOf(GIVEN, { interactions: listening(value) }).now?.name ?? null;
    expect(named("Harbor")).toBe("Harbor");
    expect(named("Nowhere")).toBeNull();
    const all = heldOf(GIVEN, { interactions: listening("Harbor") }, () => ({
      row: 1,
      field: undefined,
    }));
    expect(all.now).toBeNull();
  });

  it("whoever draws it knows whether the page keeps what is chosen, and which row it is", () => {
    const held = heldOf(GIVEN, { interactions: listening("Harbor") });
    expect(held.kept).toBe(true);
    expect([0, 1, 2, 3].map(held.isOnPage)).toEqual([false, true, false, false]);
    const alone = heldOf(GIVEN);
    expect(alone.kept).toBe(false);
    expect(alone.isOnPage(1)).toBe(false);
  });
});

it("there is nothing to draw without a part above zero", () => {
  const nothing = heldOf({ rows: [["Central", 0]] });
  expect(isEmpty(nothing.reading)).toBe(true);
  expect(isEmpty(heldOf(GIVEN).reading)).toBe(false);
});
